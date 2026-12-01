"""Edit hết Ê-đít — máy chủ web chạy trên localhost.

Chạy:  python app/server.py [--port 8686] [--workspace THƯ_MỤC] [--video FILE] [--project FILE] [--open]
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.parse
import urllib.request
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from core import analysis, mediacache  # noqa: E402
from core import ffmpeg as ff  # noqa: E402
from core import project as P  # noqa: E402
from core import render  # noqa: E402

WEB = os.path.join(HERE, "web")
ASSETS = os.path.join(HERE, "assets")
WS = os.path.dirname(HERE)
DEFAULT_PORT = 8686
COPYRIGHT = "Prompt thiết kế bởi Tuan Vo @ Nghe Cong So. Chia sẻ miễn phí, không được phép bán lại."

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("font/ttf", ".ttf")
mimetypes.add_type("audio/mp4", ".m4a")
mimetypes.add_type("video/mp4", ".mp4")
mimetypes.add_type("image/webp", ".webp")


def ws_dir(*parts: str) -> str:
    d = os.path.join(WS, *parts)
    os.makedirs(d, exist_ok=True)
    return d


def rel_or_abs(path: str) -> str:
    ap = os.path.abspath(path)
    try:
        rel = os.path.relpath(ap, WS)
        if not rel.startswith(".."):
            return rel.replace("\\", "/")
    except ValueError:
        pass
    return ap.replace("\\", "/")


def abs_path(p: str) -> str:
    return os.path.normpath(p if os.path.isabs(p) else os.path.join(WS, p))


# ---------------------------------------------------------------- jobs
class Job:
    def __init__(self, kind: str):
        self.id = uuid.uuid4().hex[:12]
        self.kind = kind
        self.status = "running"
        self.progress = 0.0
        self.message = "Đang bắt đầu..."
        self.result = None
        self.error = None
        self.cancel = threading.Event()
        self.procs: list = []
        self.started = time.time()

    def to_dict(self) -> dict:
        return {"id": self.id, "kind": self.kind, "status": self.status, "progress": round(self.progress, 4),
                "message": self.message, "result": self.result, "error": self.error,
                "elapsed": round(time.time() - self.started, 1)}


JOBS: dict[str, Job] = {}


def start_job(kind: str, fn) -> Job:
    job = Job(kind)
    JOBS[job.id] = job

    def runner():
        try:
            job.result = fn(job)
            job.progress = 1.0
            job.status = "done"
            job.message = "Hoàn tất"
        except InterruptedError:
            job.status = "cancelled"
            job.message = "Đã hủy"
        except Exception as e:  # pragma: no cover
            traceback.print_exc()
            job.status = "error"
            job.error = str(e)[-2000:]
            job.message = "Lỗi"

    threading.Thread(target=runner, daemon=True).start()
    return job


# ---------------------------------------------------------------- media helpers
def list_workspace_media() -> list[dict]:
    out = []
    seen = set()
    for d in (WS, os.path.join(WS, "media"), os.path.join(WS, "samples")):
        if not os.path.isdir(d):
            continue
        for name in sorted(os.listdir(d)):
            fp = os.path.join(d, name)
            if not os.path.isfile(fp) or name.startswith("."):
                continue
            kind = ff.media_kind(fp)
            if not kind:
                continue
            rp = rel_or_abs(fp)
            if rp in seen:
                continue
            seen.add(rp)
            st = os.stat(fp)
            out.append({"path": rp, "name": name, "type": kind, "size": st.st_size, "mtime": int(st.st_mtime)})
    return out


def media_info(path: str) -> dict:
    ap = abs_path(path)
    if not os.path.isfile(ap):
        raise FileNotFoundError(f"Không thấy file: {path}")
    info = mediacache.probe_cached(ap)
    info["path"] = rel_or_abs(ap)
    info["name"] = os.path.basename(ap)
    info["size"] = os.path.getsize(ap)
    info["prep"] = mediacache.prepare(WS, ap)
    return info


def list_projects() -> list[dict]:
    d = ws_dir("projects")
    out = []
    for name in os.listdir(d):
        if name.endswith(".timeline.json"):
            fp = os.path.join(d, name)
            try:
                with open(fp, encoding="utf-8") as f:
                    data = json.load(f)
                title = data.get("name") or name
                dur = P.timeline_end(P.normalize(data))
            except Exception:
                title, dur = name, 0
            out.append({"file": name, "name": title, "mtime": int(os.path.getmtime(fp)), "duration": round(dur, 2)})
    out.sort(key=lambda x: -x["mtime"])
    return out


def project_path(name_or_path: str) -> str:
    if name_or_path.endswith(".timeline.json") and (os.path.isabs(name_or_path) or os.sep in name_or_path
                                                    or "/" in name_or_path):
        return abs_path(name_or_path)
    fn = name_or_path if name_or_path.endswith(".timeline.json") else P.safe_name(name_or_path) + ".timeline.json"
    return os.path.join(ws_dir("projects"), fn)


def file_stamp(fp: str) -> int:
    """Dấu thời gian sửa file (micro giây) để phát hiện file bị sửa từ bên ngoài."""
    return int(os.stat(fp).st_mtime_ns // 1000)


def open_in_explorer(path: str) -> None:
    if sys.platform == "win32":
        os.startfile(path)  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", path])
    else:
        subprocess.Popen(["xdg-open", path])


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    server_version = "EditHetEdit/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # yên lặng, chỉ in lỗi
        if args and isinstance(args[1], str) and args[1].startswith(("4", "5")) and args[1] != "404":
            sys.stderr.write("[http] " + (fmt % args) + "\n")

    # -- helpers
    def send_json(self, obj, code: int = 200) -> None:
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_text(self, text: str, ctype: str = "text/plain; charset=utf-8", code: int = 200,
                  filename: str | None = None) -> None:
        data = text.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if filename:
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(filename))
        self.end_headers()
        self.wfile.write(data)

    def error(self, msg: str, code: int = 400) -> None:
        self.send_json({"error": msg}, code)

    def read_body(self) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def read_json(self) -> dict:
        b = self.read_body()
        return json.loads(b.decode("utf-8")) if b else {}

    def send_file(self, fp: str, cache: str = "no-cache", download: str | None = None) -> None:
        if not os.path.isfile(fp):
            self.error("Không tìm thấy", 404)
            return
        size = os.path.getsize(fp)
        ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        code = 200
        if rng and rng.startswith("bytes="):
            try:
                a, b = rng[6:].split(",")[0].split("-")
                if a == "":
                    start = max(0, size - int(b))
                else:
                    start = int(a)
                    if b:
                        end = min(size - 1, int(b))
                if start > end or start >= size:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                code = 206
            except ValueError:
                pass
        length = end - start + 1
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", cache)
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if download:
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(download))
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            with open(fp, "rb") as f:
                f.seek(start)
                left = length
                while left > 0:
                    chunk = f.read(min(262144, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    # -- routing
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            self.route_get()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except FileNotFoundError as e:
            self.error(str(e), 404)
        except Exception as e:  # pragma: no cover
            traceback.print_exc()
            self.error(str(e), 500)

    def do_POST(self):
        try:
            self.route_post()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except FileNotFoundError as e:
            self.error(str(e), 404)
        except Exception as e:  # pragma: no cover
            traceback.print_exc()
            self.error(str(e), 500)

    def route_get(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        path = urllib.parse.unquote(u.path)
        if path in ("/", "/index.html"):
            return self.send_file(os.path.join(WEB, "index.html"))
        for prefix, base in (("/css/", WEB), ("/js/", WEB), ("/fonts/", WEB), ("/data/", WEB), ("/img/", WEB)):
            if path.startswith(prefix):
                fp = os.path.normpath(os.path.join(base, path.lstrip("/")))
                if not fp.startswith(os.path.normpath(base)):
                    return self.error("Sai đường dẫn", 403)
                cache = "max-age=86400" if prefix == "/fonts/" else "no-cache"
                return self.send_file(fp, cache)
        if path.startswith("/assets/"):
            fp = os.path.normpath(os.path.join(ASSETS, path[len("/assets/"):]))
            if not fp.startswith(os.path.normpath(ASSETS)):
                return self.error("Sai đường dẫn", 403)
            return self.send_file(fp, "max-age=3600")
        if path.startswith("/cache/"):
            fp = os.path.normpath(os.path.join(WS, ".cache", os.path.basename(path)))
            return self.send_file(fp, "max-age=3600")
        if path.startswith("/exports/"):
            fp = os.path.join(WS, "exports", os.path.basename(path))
            return self.send_file(fp, download=os.path.basename(fp) if q.get("dl") else None)
        if path == "/media":
            fp = abs_path(q.get("path", ""))
            if not ff.media_kind(fp):
                return self.error("Không phải file media", 403)
            return self.send_file(fp, "no-cache")
        if path == "/api/info":
            ok, wv = analysis.whisper_available()
            return self.send_json({"app": P.APP_NAME, "copyright": COPYRIGHT, "workspace": WS,
                                   "ffmpeg": ff.ffmpeg_exe(), "ffmpegVersion": ff.version(), "whisper": ok,
                                   "whisperInfo": wv, "platform": sys.platform, "python": sys.version.split()[0]})
        if path == "/api/files":
            return self.send_json({"files": list_workspace_media()})
        if path == "/api/media":
            return self.send_json(media_info(q["path"]))
        if path == "/api/media/status":
            ap = abs_path(q["path"])
            return self.send_json(mediacache.prepare(WS, ap))
        if path == "/api/assets":
            with open(os.path.join(ASSETS, "index.json"), encoding="utf-8") as f:
                idx = json.load(f)
            for group in ("music", "sfx"):
                for it in idx.get(group, []):
                    fp = os.path.join(ASSETS, it["file"])
                    it.update({"path": rel_or_abs(fp), "type": "audio", "hasAudio": True,
                               "url": "/assets/" + it["file"], "size": os.path.getsize(fp) if os.path.exists(fp) else 0})
            return self.send_json(idx)
        if path == "/api/projects":
            return self.send_json({"projects": list_projects()})
        if path == "/api/project":
            fp = project_path(q.get("name", ""))
            if not os.path.isfile(fp):
                return self.error("Không tìm thấy dự án", 404)
            p = P.load_project(fp)
            return self.send_json({"project": p, "file": os.path.basename(fp), "stamp": file_stamp(fp)})
        if path == "/api/project/stat":
            fp = project_path(q.get("name", ""))
            return self.send_json({"exists": os.path.isfile(fp), "stamp": file_stamp(fp) if os.path.isfile(fp) else None})
        if path == "/api/job":
            job = JOBS.get(q.get("id", ""))
            if not job:
                return self.error("Không có tác vụ", 404)
            return self.send_json(job.to_dict())
        if path == "/api/exports":
            d = ws_dir("exports")
            files = sorted([f for f in os.listdir(d) if f.endswith(".mp4")],
                           key=lambda f: -os.path.getmtime(os.path.join(d, f)))
            return self.send_json({"files": [{"name": f, "url": "/exports/" + urllib.parse.quote(f),
                                              "size": os.path.getsize(os.path.join(d, f))} for f in files]})
        return self.error("Không tìm thấy", 404)

    def route_post(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        path = u.path
        if path == "/api/upload":
            name = os.path.basename(q.get("name") or "file.bin")
            if not ff.media_kind(name):
                return self.error("Định dạng không hỗ trợ: " + name)
            n = int(self.headers.get("Content-Length") or 0)
            d = ws_dir("media")
            base, ext = os.path.splitext(name)
            fp = os.path.join(d, name)
            i = 1
            while os.path.exists(fp) and os.path.getsize(fp) != n:
                fp = os.path.join(d, f"{base} ({i}){ext}")
                i += 1
            if os.path.exists(fp) and os.path.getsize(fp) == n:
                self.rfile.read(n)  # file trùng: bỏ qua phần thân
            else:
                tmp = fp + ".part"
                with open(tmp, "wb") as f:
                    left = n
                    while left > 0:
                        chunk = self.rfile.read(min(1 << 20, left))
                        if not chunk:
                            break
                        f.write(chunk)
                        left -= len(chunk)
                os.replace(tmp, fp)
            return self.send_json(media_info(fp))
        if path == "/api/project/save":
            body = self.read_json()
            p = body["project"]
            fname = body.get("file") or (P.safe_name(p.get("name") or "Du an") + ".timeline.json")
            fp = project_path(fname)
            base = body.get("base")
            if not body.get("file"):
                # dự án mới: không ghi đè dự án cũ trùng tên
                stem = fp[: -len(".timeline.json")]
                i = 2
                while os.path.exists(fp):
                    fp = f"{stem} ({i}).timeline.json"
                    i += 1
            elif os.path.isfile(fp) and not body.get("force") and base is not None and file_stamp(fp) != base:
                return self.send_json({"conflict": True, "file": os.path.basename(fp), "stamp": file_stamp(fp)}, 409)
            P.save_project(p, fp)
            return self.send_json({"ok": True, "file": os.path.basename(fp), "path": fp, "savedAt": p["updatedAt"],
                                   "stamp": file_stamp(fp)})
        if path == "/api/job/cancel":
            job = JOBS.get(q.get("id", ""))
            if job:
                job.cancel.set()
                for pr in list(job.procs):
                    try:
                        pr.kill()
                    except Exception:
                        pass
            return self.send_json({"ok": True})
        if path == "/api/export":
            body = self.read_json()
            return self.send_json(self.start_export(body).to_dict())
        if path == "/api/auto/silence":
            body = self.read_json()
            opt = body.get("options", {})

            def fn(job):
                tmp = tempfile.mkdtemp(prefix="silence_", dir=ws_dir(".cache"))
                try:
                    p, stats = analysis.silence_cut(
                        body["project"], WS, tmp, float(opt.get("noiseDb", -35)), float(opt.get("minSilence", 0.5)),
                        float(opt.get("padding", 0.12)), bool(opt.get("fillers")), opt.get("model", "small"),
                        on_progress=lambda x, m: (setattr(job, "progress", x), setattr(job, "message", m)),
                        cancel=job.cancel, procs=job.procs)
                    return {"project": p, "stats": stats}
                finally:
                    shutil.rmtree(tmp, ignore_errors=True)

            return self.send_json(start_job("silence", fn).to_dict())
        if path == "/api/auto/subtitles":
            body = self.read_json()
            opt = body.get("options", {})

            def fn(job):
                tmp = tempfile.mkdtemp(prefix="subs_", dir=ws_dir(".cache"))
                try:
                    p, stats = analysis.auto_subtitles(
                        body["project"], WS, tmp, opt.get("model", "small"), opt.get("language", "vi"),
                        bool(opt.get("replace", True)), opt.get("style"),
                        on_progress=lambda x, m: (setattr(job, "progress", x), setattr(job, "message", m)),
                        cancel=job.cancel, procs=job.procs)
                    return {"project": p, "stats": stats}
                finally:
                    shutil.rmtree(tmp, ignore_errors=True)

            return self.send_json(start_job("subtitles", fn).to_dict())
        if path == "/api/auto/duck":
            body = self.read_json()
            opt = body.get("options", {})

            def fn(job):
                tmp = tempfile.mkdtemp(prefix="duck_", dir=ws_dir(".cache"))
                try:
                    p, stats = analysis.auto_duck(
                        body["project"], WS, tmp, float(opt.get("level", 0.25)),
                        on_progress=lambda x, m: (setattr(job, "progress", x), setattr(job, "message", m)),
                        cancel=job.cancel, procs=job.procs)
                    return {"project": p, "stats": stats}
                finally:
                    shutil.rmtree(tmp, ignore_errors=True)

            return self.send_json(start_job("duck", fn).to_dict())
        if path == "/api/srt":
            body = self.read_json()
            p = P.normalize(body["project"])
            return self.send_text(analysis.to_srt(p), "application/x-subrip; charset=utf-8",
                                  filename=P.safe_name(p.get("name", "phu-de")) + ".srt")
        if path == "/api/open-folder":
            body = self.read_json()
            which = body.get("which", "exports")
            target = ws_dir(which if which in ("exports", "projects", "media") else "exports")
            try:
                open_in_explorer(target)
                return self.send_json({"ok": True, "path": target})
            except Exception as e:
                return self.send_json({"ok": False, "path": target, "error": str(e)})
        return self.error("Không tìm thấy", 404)

    def start_export(self, body: dict) -> Job:
        project = body["project"]
        settings = body.get("settings", {})
        texts = body.get("texts", {})

        def fn(job: Job):
            tmp = tempfile.mkdtemp(prefix="export_", dir=ws_dir(".cache"))
            try:
                pngs = {}
                for cid, t in texts.items():
                    data = t.get("png", "")
                    if "," in data:
                        data = data.split(",", 1)[1]
                    fn_ = os.path.join(tmp, f"t_{P.safe_name(cid)}.png")
                    with open(fn_, "wb") as f:
                        f.write(base64.b64decode(data))
                    pngs[cid] = {"file": fn_, "cx": float(t["cx"]), "cy": float(t["cy"])}
                stamp = time.strftime("%Y%m%d-%H%M%S")
                base = P.safe_name(settings.get("filename") or project.get("name") or "video")
                out = os.path.join(ws_dir("exports"), f"{base}_{settings.get('resolution', '1080p')}_{stamp}.mp4")

                def prog(stage, x):
                    job.progress = x
                    job.message = stage

                res = render.export(project, WS, out, settings, pngs, os.path.join(tmp, "r"), prog, job.cancel,
                                    job.procs)
                res["url"] = "/exports/" + urllib.parse.quote(os.path.basename(out))
                res["name"] = os.path.basename(out)
                res["size"] = os.path.getsize(out)
                return res
            finally:
                shutil.rmtree(tmp, ignore_errors=True)

        return start_job("export", fn)


def port_is_ours(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/info", timeout=1.5) as r:
            return json.loads(r.read().decode("utf-8")).get("app") == P.APP_NAME
    except Exception:
        return False


def port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def main() -> None:
    global WS
    ap = argparse.ArgumentParser(description=P.APP_NAME)
    ap.add_argument("--port", type=int, default=int(os.environ.get("EDIT_PORT", DEFAULT_PORT)))
    ap.add_argument("--workspace", default=os.environ.get("EDIT_WORKSPACE") or WS)
    ap.add_argument("--video", help="Nạp sẵn video này vào dự án mới")
    ap.add_argument("--project", help="Mở dự án .timeline.json")
    ap.add_argument("--open", action="store_true", help="Mở trình duyệt mặc định")
    ap.add_argument("--no-open", action="store_true", help="Không tự mở trình duyệt (vd khi mở trong app Claude)")
    args = ap.parse_args()
    if args.no_open:
        args.open = False
    WS = os.path.abspath(args.workspace)
    for d in ("media", "projects", "exports", ".cache"):
        ws_dir(d)
    params = {}
    if args.video:
        vp = args.video if os.path.isabs(args.video) else os.path.join(os.getcwd(), args.video)
        if not os.path.exists(vp):
            vp = abs_path(args.video)
        if not os.path.exists(vp):
            print(f"[!] Không thấy video: {args.video}")
        else:
            params["video"] = rel_or_abs(vp)
    if args.project:
        params["project"] = args.project
    port = args.port
    url_q = ("?" + urllib.parse.urlencode(params)) if params else ""
    if port_is_ours(port):
        url = f"http://127.0.0.1:{port}/{url_q}"
        print(f"{P.APP_NAME} đang chạy sẵn: {url}")
        if args.open:
            webbrowser.open(url)
        return
    while not port_free(port):
        port += 1
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    httpd.daemon_threads = True
    url = f"http://127.0.0.1:{port}/{url_q}"
    print("=" * 60)
    print(f"  {P.APP_NAME}  —  phòng dựng video chạy trên máy bạn")
    print(f"  Mở trình duyệt tại: {url}")
    print(f"  Thư mục làm việc: {WS}")
    print(f"  ffmpeg: {ff.ffmpeg_exe()}")
    print("  Nhấn Ctrl+C để tắt.")
    print(f"  {COPYRIGHT}")
    print("=" * 60, flush=True)
    if args.open:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("Tạm biệt!")


if __name__ == "__main__":
    main()
