"""tl.py — sửa dự án .timeline.json bằng dòng lệnh (dùng cho các lần chỉnh sửa bằng prompt).

Mọi lệnh đọc/ghi file trong thư mục projects/, mở lại trong phòng dựng là thấy ngay.

Ví dụ:
  python app/tl.py new "Video giới thiệu" --aspect 9:16 --video samples/video-thu-nghiem.mp4
  python app/tl.py info "Video giới thiệu"
  python app/tl.py cut "Video giới thiệu" --from 3 --to 6
  python app/tl.py add-text "Video giới thiệu" "Xin chào!" --at 0.5 --dur 3 --template vang-noi --anim-in pop
  python app/tl.py add-audio "Video giới thiệu" music:chill-lofi --volume 0.4 --fade-out 2
  python app/tl.py silence-cut "Video giới thiệu" --fillers
  python app/tl.py subtitles "Video giới thiệu"
  python app/tl.py duck "Video giới thiệu" --level 0.25
  python app/tl.py export "Video giới thiệu" --res 1080p --range 0-20
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from core import analysis, render  # noqa: E402
from core import ffmpeg as ff  # noqa: E402
from core import project as P  # noqa: E402

WS = os.path.abspath(os.environ.get("EDIT_WORKSPACE") or os.path.dirname(HERE))
ASSETS = os.path.join(HERE, "assets")

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass


def rel_or_abs(path: str) -> str:
    ap = os.path.abspath(path)
    try:
        rel = os.path.relpath(ap, WS)
        if not rel.startswith(".."):
            return rel.replace("\\", "/")
    except ValueError:
        pass
    return ap.replace("\\", "/")


def proj_path(name: str) -> str:
    if os.path.isfile(name):
        return os.path.abspath(name)
    cand = os.path.join(WS, name)
    if name.endswith(".timeline.json") and os.path.isfile(cand):
        return cand
    fn = name if name.endswith(".timeline.json") else P.safe_name(name) + ".timeline.json"
    return os.path.join(WS, "projects", fn)


def load(name: str) -> tuple[dict, str]:
    fp = proj_path(name)
    if not os.path.isfile(fp):
        sys.exit(f"Không thấy dự án: {fp}")
    return P.load_project(fp), fp


def save(p: dict, fp: str) -> None:
    P.save_project(p, fp)
    print(f"Đã lưu: {fp}")


def media(p: dict, path: str) -> str:
    if path.startswith(("music:", "sfx:")):
        group, aid = path.split(":", 1)
        with open(os.path.join(ASSETS, "index.json"), encoding="utf-8") as f:
            idx = json.load(f)
        it = next((x for x in idx[group] if x["id"] == aid), None)
        if not it:
            sys.exit(f"Không có {group} '{aid}'. Có: {', '.join(x['id'] for x in idx[group])}")
        path = os.path.join(ASSETS, it["file"])
    ap = path if os.path.isabs(path) else os.path.join(WS, path)
    if not os.path.isfile(ap):
        ap = os.path.abspath(path)
    if not os.path.isfile(ap):
        sys.exit(f"Không thấy file: {path}")
    info = ff.probe(ap)
    info["name"] = os.path.basename(ap)
    info["size"] = os.path.getsize(ap)
    return P.add_media(p, info, rel_or_abs(ap))


def find_clip(p: dict, key: str) -> dict:
    for c in p["clips"]:
        if c["id"] == key:
            return c
    if key.isdigit():
        clips = sorted(p["clips"], key=lambda c: (P.TRACK_TYPES.index(P.track_type(p, c["track"])), c["start"]))
        i = int(key)
        if 0 <= i < len(clips):
            return clips[i]
    sys.exit(f"Không thấy đoạn: {key}")


def cmd_new(a):
    p = P.new_project(a.name, a.aspect)
    for v in a.video or []:
        P.add_media_clip(p, media(p, v), "video")
    fp = proj_path(a.name)
    if os.path.exists(fp) and not a.force:
        sys.exit(f"Đã có dự án {fp}. Thêm --force để ghi đè.")
    save(p, fp)


def cmd_info(a):
    p, fp = load(a.project)
    print(f"Dự án: {p['name']}  |  tỉ lệ {p['aspect']}  |  {p['fps']} fps  |  dài {P.timeline_end(p):.2f}s  |  {fp}")
    clips = sorted(p["clips"], key=lambda c: (P.TRACK_TYPES.index(P.track_type(p, c["track"])), c["start"]))
    for i, c in enumerate(clips):
        tt = P.track_type(p, c["track"])
        what = c.get("text") if c["type"] in ("text", "subtitle") else (p["media"].get(c.get("media"), {}).get("name"))
        extra = []
        if "in" in c:
            extra.append(f"nguồn {c['in']:.2f}s")
        if c.get("speed", 1) != 1:
            extra.append(f"{c['speed']}x")
        if (c.get("transition") or {}).get("type", "none") != "none":
            extra.append("chuyển cảnh " + c["transition"]["type"])
        print(f"[{i:3d}] {c['id']}  {P.TRACK_NAMES[tt]:<18} {c['start']:7.2f} → {P.clip_end(c):7.2f}  "
              f"{(what or '')[:50]}  {' · '.join(extra)}")
    if p["duck"].get("enabled"):
        print(f"Tự hạ nhạc: bật, mức {p['duck']['level']}, {len(p['duck']['regions'])} vùng nói")


def cmd_add_video(a, kind="video"):
    p, fp = load(a.project)
    mid = media(p, a.path)
    c = P.add_media_clip(p, mid, a.track, a.at, a.dur, a.src_in or 0.0)
    print("Thêm đoạn", c["id"])
    save(p, fp)


def cmd_add_audio(a):
    p, fp = load(a.project)
    mid = media(p, a.path)
    c = P.add_media_clip(p, mid, a.track, a.at if a.at is not None else 0.0, a.dur, a.src_in or 0.0)
    c["volume"] = a.volume
    c["fadeIn"] = a.fade_in
    c["fadeOut"] = a.fade_out
    print("Thêm âm thanh", c["id"])
    save(p, fp)


def cmd_add_text(a):
    p, fp = load(a.project)
    c = P.add_text_clip(p, a.text, a.at, a.dur, a.template, "subtitle" if a.subtitle else "text")
    if a.y is not None:
        c["transform"]["y"] = a.y
    if a.x is not None:
        c["transform"]["x"] = a.x
    if a.anim_in:
        c["animIn"] = {"type": a.anim_in, "duration": 0.5}
    if a.anim_out:
        c["animOut"] = {"type": a.anim_out, "duration": 0.5}
    print("Thêm chữ", c["id"])
    save(p, fp)


def cmd_split(a):
    p, fp = load(a.project)
    n = 0
    targets = [find_clip(p, a.clip)] if a.clip else [c for c in p["clips"] if P.track_type(p, c["track"]) == "video"]
    for c in list(targets):
        if P.split_clip(p, c["id"], a.at):
            n += 1
    P.pack_main(p)
    print(f"Đã tách {n} đoạn tại {a.at}s")
    save(p, fp)


def cmd_cut(a):
    p, fp = load(a.project)
    n = P.remove_ranges(p, [[a.start, a.end]], min_piece=0.04)
    print(f"Đã bỏ {a.end - a.start:.2f}s ({n} đoạn bị ảnh hưởng), các đoạn sau dồn lại.")
    save(p, fp)


def cmd_delete(a):
    p, fp = load(a.project)
    ids = [find_clip(p, k)["id"] for k in a.clips]
    P.delete_clips(p, ids, ripple=not a.no_ripple)
    print("Đã xóa", ", ".join(ids))
    save(p, fp)


def parse_val(v: str):
    try:
        return json.loads(v)
    except json.JSONDecodeError:
        return v


def cmd_set(a):
    p, fp = load(a.project)
    c = find_clip(p, a.clip)
    for kv in a.pairs:
        k, v = kv.split("=", 1)
        val = parse_val(v)
        if k == "speed":
            src = c["duration"] * c.get("speed", 1.0)
            c["speed"] = float(val)
            c["duration"] = src / float(val)
            continue
        cur = c
        parts = k.split(".")
        for part in parts[:-1]:
            cur = cur.setdefault(part, {})
        cur[parts[-1]] = val
    P.pack_main(p)
    print("Đã sửa", c["id"])
    save(p, fp)


def cmd_project(a):
    p, fp = load(a.project)
    for kv in a.pairs:
        k, v = kv.split("=", 1)
        cur = p
        parts = k.split(".")
        for part in parts[:-1]:
            cur = cur.setdefault(part, {})
        cur[parts[-1]] = parse_val(v)
    save(p, fp)


def cmd_transition(a):
    p, fp = load(a.project)
    mains = P.clips_on(p, P.main_track(p)["id"])
    idxs = range(1, len(mains)) if a.all else [a.index]
    for i in idxs:
        if 1 <= i < len(mains):
            mains[i]["transition"] = {"type": a.type, "duration": a.dur}
    print(f"Chuyển cảnh {a.type} cho {len(list(idxs))} mối nối")
    save(p, fp)


def progress(x, msg=""):
    print(f"\r  {int(x * 100):3d}% {msg[:70]:<70}", end="", flush=True)


def with_tmp(fn):
    tmp = tempfile.mkdtemp(prefix="tl_", dir=os.path.join(WS, ".cache") if os.path.isdir(os.path.join(WS, ".cache")) else None)
    try:
        return fn(tmp)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        print()


def cmd_silence(a):
    p, fp = load(a.project)
    p2, st = with_tmp(lambda tmp: analysis.silence_cut(p, WS, tmp, a.db, a.min, a.pad, a.fillers, a.model, on_progress=progress))
    print("Kết quả:", st)
    save(p2, fp)


def cmd_subtitles(a):
    p, fp = load(a.project)
    p2, st = with_tmp(lambda tmp: analysis.auto_subtitles(p, WS, tmp, a.model, a.lang, True, None, on_progress=progress))
    print("Kết quả:", st)
    save(p2, fp)


def cmd_duck(a):
    p, fp = load(a.project)
    p2, st = with_tmp(lambda tmp: analysis.auto_duck(p, WS, tmp, a.level, on_progress=progress))
    print("Kết quả:", st)
    save(p2, fp)


def cmd_export(a):
    p, fp = load(a.project)
    rng = None
    if a.range:
        s, e = a.range.split("-")
        rng = [float(s), float(e)]
    out = a.out or os.path.join(WS, "exports", f"{P.safe_name(p['name'])}_{a.res}_{time.strftime('%Y%m%d-%H%M%S')}.mp4")
    settings = {"resolution": a.res, "fps": a.fps or p.get("fps", 30), "quality": a.quality, "range": rng}
    res = with_tmp(lambda tmp: render.export(p, WS, out, settings, {}, os.path.join(tmp, "r"),
                                             lambda stage, x: progress(x, stage)))
    print("Đã xuất:", res["path"], f"({res['width']}x{res['height']}, {res['duration']:.2f}s)")


def cmd_srt(a):
    p, fp = load(a.project)
    out = a.out or fp.replace(".timeline.json", ".srt")
    with open(out, "w", encoding="utf-8") as f:
        f.write(analysis.to_srt(p))
    print("Đã ghi", out)


def main():
    ap = argparse.ArgumentParser(description="Sửa dự án Edit hết Ê-đít (.timeline.json) bằng dòng lệnh")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("new", help="Tạo dự án mới")
    s.add_argument("name")
    s.add_argument("--aspect", default="9:16", choices=list(P.PRESETS["aspects"]))
    s.add_argument("--video", nargs="*")
    s.add_argument("--force", action="store_true")
    s.set_defaults(fn=cmd_new)

    s = sub.add_parser("info", help="Xem các đoạn trong dự án")
    s.add_argument("project")
    s.set_defaults(fn=cmd_info)

    for name, kind in (("add-video", "video"), ("add-image", "image")):
        s = sub.add_parser(name, help=f"Thêm {kind}")
        s.add_argument("project")
        s.add_argument("path")
        s.add_argument("--track", default="video", choices=["video", "overlay"])
        s.add_argument("--at", type=float)
        s.add_argument("--dur", type=float)
        s.add_argument("--in", dest="src_in", type=float)
        s.set_defaults(fn=cmd_add_video)

    s = sub.add_parser("add-audio", help="Thêm nhạc/âm thanh (đường dẫn hoặc music:<id> / sfx:<id>)")
    s.add_argument("project")
    s.add_argument("path")
    s.add_argument("--track", default="music", choices=["music", "sfx"])
    s.add_argument("--at", type=float)
    s.add_argument("--dur", type=float)
    s.add_argument("--in", dest="src_in", type=float)
    s.add_argument("--volume", type=float, default=1.0)
    s.add_argument("--fade-in", type=float, default=0.0)
    s.add_argument("--fade-out", type=float, default=0.0)
    s.set_defaults(fn=cmd_add_audio)

    s = sub.add_parser("add-text", help="Thêm chữ hoặc phụ đề")
    s.add_argument("project")
    s.add_argument("text")
    s.add_argument("--at", type=float, default=0.0)
    s.add_argument("--dur", type=float, default=3.0)
    s.add_argument("--template", choices=[t["id"] for t in P.PRESETS["textTemplates"]])
    s.add_argument("--subtitle", action="store_true")
    s.add_argument("--x", type=float)
    s.add_argument("--y", type=float)
    s.add_argument("--anim-in", choices=[x["id"] for x in P.PRESETS["anims"]])
    s.add_argument("--anim-out", choices=[x["id"] for x in P.PRESETS["anims"]])
    s.set_defaults(fn=cmd_add_text)

    s = sub.add_parser("split", help="Tách tại thời điểm")
    s.add_argument("project")
    s.add_argument("--at", type=float, required=True)
    s.add_argument("--clip")
    s.set_defaults(fn=cmd_split)

    s = sub.add_parser("cut", help="Bỏ một khoảng thời gian khỏi Video chính và dồn lại")
    s.add_argument("project")
    s.add_argument("--from", dest="start", type=float, required=True)
    s.add_argument("--to", dest="end", type=float, required=True)
    s.set_defaults(fn=cmd_cut)

    s = sub.add_parser("delete", help="Xóa đoạn (id hoặc số thứ tự trong lệnh info)")
    s.add_argument("project")
    s.add_argument("clips", nargs="+")
    s.add_argument("--no-ripple", action="store_true")
    s.set_defaults(fn=cmd_delete)

    s = sub.add_parser("set", help="Sửa thuộc tính đoạn: key=value (vd speed=1.5 volume=0.5 transform.scale=0.8)")
    s.add_argument("project")
    s.add_argument("clip")
    s.add_argument("pairs", nargs="+")
    s.set_defaults(fn=cmd_set)

    s = sub.add_parser("project", help="Sửa thuộc tính dự án: key=value (vd aspect=\"9:16\" background.type=blur)")
    s.add_argument("project")
    s.add_argument("pairs", nargs="+")
    s.set_defaults(fn=cmd_project)

    s = sub.add_parser("transition", help="Đặt chuyển cảnh trên track Video chính")
    s.add_argument("project")
    s.add_argument("--type", default="fade", choices=[t["id"] for t in P.PRESETS["transitions"]])
    s.add_argument("--dur", type=float, default=0.6)
    g = s.add_mutually_exclusive_group(required=True)
    g.add_argument("--index", type=int)
    g.add_argument("--all", action="store_true")
    s.set_defaults(fn=cmd_transition)

    s = sub.add_parser("silence-cut", help="Cắt khoảng lặng (và ừm ờ)")
    s.add_argument("project")
    s.add_argument("--db", type=float, default=-35)
    s.add_argument("--min", type=float, default=0.5)
    s.add_argument("--pad", type=float, default=0.12)
    s.add_argument("--fillers", action="store_true")
    s.add_argument("--model", default="small")
    s.set_defaults(fn=cmd_silence)

    s = sub.add_parser("subtitles", help="Tạo phụ đề bằng Whisper")
    s.add_argument("project")
    s.add_argument("--model", default="small")
    s.add_argument("--lang", default="vi")
    s.set_defaults(fn=cmd_subtitles)

    s = sub.add_parser("duck", help="Tự hạ nhạc khi nói")
    s.add_argument("project")
    s.add_argument("--level", type=float, default=0.25)
    s.set_defaults(fn=cmd_duck)

    s = sub.add_parser("export", help="Xuất MP4")
    s.add_argument("project")
    s.add_argument("--res", default="1080p", choices=["720p", "1080p", "4k"])
    s.add_argument("--fps", type=int)
    s.add_argument("--quality", default="standard", choices=["fast", "standard", "high"])
    s.add_argument("--range", help="vd 0-20")
    s.add_argument("--out")
    s.set_defaults(fn=cmd_export)

    s = sub.add_parser("srt", help="Xuất phụ đề .srt")
    s.add_argument("project")
    s.add_argument("--out")
    s.set_defaults(fn=cmd_srt)

    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
