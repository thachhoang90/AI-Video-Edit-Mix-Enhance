---
name: timeline-edit
description: Mở phòng dựng video "Edit hết Ê-đít" (giao diện giống CapCut, tiếng Việt, chạy trên localhost) và sửa dự án .timeline.json bằng prompt. Dùng khi người dùng gõ /timeline-edit (có thể kèm tên file video hoặc tên dự án), hoặc yêu cầu cắt/ghép/thêm chữ/phụ đề/nhạc cho một video hay dự án .timeline.json của phòng dựng này.
---

# /timeline-edit — Phòng dựng "Edit hết Ê-đít"

> Prompt thiết kế bởi Tuan Vo @ Nghe Cong So. Chia sẻ miễn phí, không được phép bán lại.

Phòng dựng video chạy trên máy người dùng: server Python (`app/server.py`) + giao diện web tại `http://127.0.0.1:8686`.
Mọi dự án là file `projects/<tên>.timeline.json`; mở lại trong phòng dựng là sửa tiếp được.

## Cách gọi

| Lệnh | Việc cần làm |
|---|---|
| `/timeline-edit` | Mở phòng dựng (tự mở dự án gần nhất). |
| `/timeline-edit <file video>` | Tạo dự án mới, nạp sẵn video đó lên track Video chính. |
| `/timeline-edit <tên dự án hoặc file .timeline.json>` | Mở đúng dự án đó. |
| `/timeline-edit <file/dự án> <yêu cầu sửa>` | Mở + sửa theo yêu cầu bằng `app/tl.py`, lưu vào `.timeline.json`. |

## Bước 1 — Tìm thư mục ứng dụng

1. Thư mục hiện tại có `app/server.py` → dùng luôn (gọi là `ROOT`).
2. Nếu không: tìm thư mục `AI-Video-Edit-Mix-Enhance` quanh thư mục người dùng. Không có thì clone:
   `git clone https://github.com/thachhoang90/AI-Video-Edit-Mix-Enhance` (nếu nhánh `main` chưa có `app/server.py`, checkout nhánh `claude/elegant-curie-6l6dut`).
3. File video người dùng nêu tên: tìm trong thư mục hiện tại, `ROOT`, `ROOT/media`, `ROOT/samples`. Không thấy thì hỏi lại đường dẫn.

## Bước 2 — Khởi động (tự cài Python, ffmpeg, Whisper nếu thiếu)

Chạy NỀN (run_in_background), không chờ kết thúc vì server chạy mãi:

- Windows: `cmd /c start.bat --no-open [--video "<đường dẫn video>"] [--project "<tên dự án>"]`
- macOS/Linux: `bash start.sh --no-open [--video "<đường dẫn video>"] [--project "<tên dự án>"]`

Lần đầu script tự: cài Python 3.12 (winget/brew/apt) nếu máy chưa có, tạo `.venv`, cài `numpy pillow imageio-ffmpeg faster-whisper` (ffmpeg đi kèm imageio-ffmpeg). Có thể mất vài phút.
Sau đó gọi `http://127.0.0.1:8686/api/info` mỗi 2 giây (tối đa ~5 phút) tới khi trả JSON có `"app": "Edit hết Ê-đít"`.
Nếu cổng 8686 đã có phòng dựng chạy sẵn thì script chỉ in URL rồi thoát — vẫn dùng được.

## Bước 3 — Mở trong trình duyệt của app Claude

URL:
- có video: `http://127.0.0.1:8686/?video=<đường dẫn tương đối với ROOT hoặc tuyệt đối, đã URL-encode>`
- có dự án: `http://127.0.0.1:8686/?project=<tên file .timeline.json, URL-encode>`
- không có gì: `http://127.0.0.1:8686/`

Mở bằng trình duyệt tích hợp của app Claude desktop: nạp công cụ bằng ToolSearch với query `mcp__Claude_Browser__` (max_results 64) rồi gọi `preview_start` với `url` ở trên (đọc skill built-in-browser nếu cần).
Không có công cụ đó (hoặc phiên Claude không chạy trên máy người dùng) → mở trình duyệt mặc định (`start "" <url>` trên Windows, `open <url>` trên macOS) hoặc đưa URL cho người dùng tự mở.

## Bước 4 — Sửa bằng prompt (luôn lưu vào .timeline.json)

Dùng Python trong `.venv` (`.venv\Scripts\python.exe` trên Windows, `.venv/bin/python` trên macOS/Linux), chạy tại `ROOT`:

```
python app/tl.py info "<dự án>"                                  # xem danh sách đoạn (số thứ tự, id, thời gian)
python app/tl.py new "<dự án>" --aspect 9:16 --video <file>      # tạo dự án mới
python app/tl.py cut "<dự án>" --from 3 --to 6                   # bỏ 3s-6s trên Video chính, dồn khoảng trống
python app/tl.py split "<dự án>" --at 12                         # tách tại 12s
python app/tl.py delete "<dự án>" <id|số>                        # xóa đoạn (tự dồn)
python app/tl.py add-video|add-image "<dự án>" <file> [--track overlay] [--at T] [--dur D]
python app/tl.py add-text "<dự án>" "Nội dung" --at 1 --dur 3 --template vang-noi --anim-in pop
python app/tl.py add-text "<dự án>" "Câu phụ đề" --at 1 --dur 2 --subtitle
python app/tl.py add-audio "<dự án>" music:chill-lofi --volume 0.4 --fade-out 2
python app/tl.py add-audio "<dự án>" sfx:ting --track sfx --at 2.5
python app/tl.py set "<dự án>" <id|số> speed=1.5 volume=0.6 transform.scale=0.8 filter.id=vivid
python app/tl.py project "<dự án>" aspect=9:16 background.type=blur
python app/tl.py transition "<dự án>" --all --type fade --dur 0.6
python app/tl.py silence-cut "<dự án>" [--fillers]                # cắt khoảng lặng (+ ừm, ờ bằng Whisper)
python app/tl.py subtitles "<dự án>" [--model small|medium|large-v3-turbo]
python app/tl.py duck "<dự án>" --level 0.25                     # tự hạ nhạc khi nói
python app/tl.py export "<dự án>" --res 720p|1080p|4k [--range 0-20]
python app/tl.py srt "<dự án>"
```

Mẫu chữ: `co-ban, vien-den, vang-noi, hop-do, hop-den, neon, dien-anh, viet-tay, gradient, hoat-hinh`.
Nhạc: `chill-lofi, vui-tuoi, truyen-cam-hung, soi-dong, nhe-nhang, ke-chuyen`.
Hiệu ứng âm thanh: `vut, ting, bup, tach, bum, tada, chup-anh, thong-bao, vo-tay, sai, dung, go-phim`.
Chuyển cảnh: `fade, fadeblack, fadewhite, wipeleft, wiperight, slideleft, slideright, slideup, circleopen, radial, zoomin, pixelize`.
Bộ lọc: `vivid, bright, warm, cool, cinema, film, sepia, bw, pink, moody, green`.
Hiệu ứng vào/ra: `fade, slide_left, slide_right, slide_up, slide_down, zoom_in, zoom_out, pop`.

Nếu phòng dựng đang mở đúng dự án đó, nó tự tải lại bản mới trong ~3 giây (nếu bên trong còn thay đổi chưa lưu thì hiện hộp thoại hỏi giữ bản nào). Sau khi sửa, báo người dùng đã thay đổi gì và tên file `.timeline.json`.

Có thể sửa thẳng JSON khi `tl.py` chưa có lệnh phù hợp — theo cấu trúc dưới đây, giữ nguyên các trường khác.

## Cấu trúc .timeline.json (rút gọn)

```json
{
  "app": "Edit hết Ê-đít", "version": 1, "name": "Tên dự án", "aspect": "9:16 | 16:9 | 1:1", "fps": 30,
  "background": {"type": "color|blur", "color": "#000000"},
  "media": {"m_xxx": {"path": "samples/a.mp4 (tương đối với ROOT hoặc tuyệt đối)", "type": "video|audio|image",
             "duration": 40.0, "width": 1280, "height": 720, "hasAudio": true}},
  "tracks": [{"id": "t_xxx", "type": "video|overlay|text|subtitle|music|sfx", "name": "...", "muted": false, "hidden": false}],
  "clips": [
    {"id": "c_xxx", "track": "t_xxx", "type": "video|image|audio|text|subtitle",
     "start": 0.0, "duration": 3.0,
     "media": "m_xxx", "in": 0.0, "speed": 1.0, "volume": 1.0, "fadeIn": 0, "fadeOut": 0,
     "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0, "opacity": 1},
     "filter": {"id": "none", "intensity": 1},
     "transition": {"type": "none", "duration": 0.5},
     "animIn": {"type": "none", "duration": 0.5}, "animOut": {"type": "none", "duration": 0.5},
     "text": "chỉ cho chữ/phụ đề",
     "style": {"font": "Be Vietnam Pro", "size": 72, "weight": 700, "color": "#FFFFFF",
               "stroke": {"color": "#000", "width": 0}, "bg": {"color": "#000", "opacity": 0},
               "shadow": {"color": "#000", "opacity": 0.5, "blur": 8, "x": 0, "y": 3}}}
  ],
  "duck": {"enabled": false, "level": 0.25, "regions": [[0, 2.5]]}
}
```

Quy tắc: track `video` (Video chính) luôn liền mạch từ 0 (nam châm); `transition` nằm ở đoạn phía sau mối nối;
`x, y` là độ lệch tâm theo tỉ lệ khung (−1…1); `size` chữ tính theo cạnh ngắn 1080 px; thời gian tính bằng giây.

## Khi gặp lỗi

- "Tạo phụ đề" báo lỗi lần đầu: thường do đang tải mô hình Whisper (~480 MB với `small`) — cần mạng tới huggingface.co.
- Thiếu ffmpeg: chạy lại `start.bat` / `start.sh` (tự cài qua imageio-ffmpeg).
- Cổng 8686 bận bởi ứng dụng khác: server tự chuyển sang 8687, 8688…; đọc URL trong log.
