# Edit hết Ê-đít — phòng dựng video chạy trên máy bạn

AI video editing tool by thsky — cắt ghép, thêm chữ, phụ đề, nhạc và xuất video ngay trên máy tính, giao diện tiếng Việt, tông tối giống CapCut, mở bằng trình duyệt.

> Prompt thiết kế bởi Tuan Vo @ Nghe Cong So. Chia sẻ miễn phí, không được phép bán lại.

## Chạy nhanh

| Máy | Cách mở |
|---|---|
| Windows | Bấm đúp `start.bat` |
| macOS | Bấm đúp `start.command` (hoặc `bash start.sh`) |
| Linux | `./start.sh` |

Lần đầu, script tự cài những gì còn thiếu: Python 3.12 (qua winget / Homebrew / apt), môi trường riêng `.venv`, thư viện `numpy`, `pillow`, ffmpeg (qua `imageio-ffmpeg`) và Whisper (`faster-whisper`). Xong sẽ tự mở `http://127.0.0.1:8686`.

Trong app Claude desktop: gõ `/timeline-edit` (hoặc `/timeline-edit ten-video.mp4` để nạp sẵn video). Skill nằm ở `.claude/skills/timeline-edit/SKILL.md`.

## Bố cục

- **Trên cùng:** tên dự án, nút Dự án (mới/mở), Hoàn tác, Làm lại, Lưu, Xuất video.
- **Trái — thư viện:** Nhập file (video, ảnh, nhạc; kéo thả được; liệt kê sẵn file trong thư mục), Chữ (10 mẫu), Phụ đề (tạo tự động + sửa chữ trực tiếp + xuất .srt), Nhạc (6 bản tự tổng hợp, không vướng bản quyền), Âm thanh (12 hiệu ứng), Chuyển cảnh (12 kiểu), Bộ lọc màu (11 kiểu).
- **Giữa — xem trước:** phát/dừng, lùi/tới từng khung, thời gian, tỉ lệ 9:16 / 16:9 / 1:1. Kéo trực tiếp trên khung để di chuyển, kéo góc để phóng to, kéo chấm xanh để xoay, bấm đúp vào chữ để sửa.
- **Phải — thuộc tính** của đoạn đang chọn: vị trí, kích thước, xoay, độ mờ, tốc độ, âm lượng, mờ dần vào/ra, font, cỡ, màu, viền, nền chữ, bóng đổ, bộ lọc, hiệu ứng vào và ra, chuyển cảnh. Không chọn gì thì hiện cài đặt dự án (tỉ lệ, nền đen/mờ, FPS, tự hạ nhạc).
- **Dưới — timeline:** các track Video chính, Lớp phủ, Chữ, Phụ đề, Nhạc, Hiệu ứng âm thanh; thước thời gian, kim phát kéo được, phóng to/thu nhỏ, hình thu nhỏ trên đoạn video, sóng âm trên đoạn âm thanh. Kéo thả đoạn, kéo hai mép để cắt, hút dính vào mép đoạn khác, bấm ô nhỏ giữa 2 đoạn để thêm chuyển cảnh.

## Phím tắt

| Phím | Việc |
|---|---|
| Phím cách | Phát / dừng |
| S | Tách tại kim phát |
| Delete / Backspace | Xóa và tự dồn khoảng trống (riêng Phụ đề giữ nguyên vị trí) |
| Ctrl+D | Nhân bản |
| Ctrl+Z / Ctrl+Y | Hoàn tác / Làm lại |
| Ctrl+S | Lưu |
| ← → (Shift: 1 giây) | Lùi / tới 1 khung |
| + / − , Ctrl+cuộn | Phóng to / thu nhỏ timeline |

## Tự động

- **Cắt khoảng lặng:** bỏ các đoạn im lặng trên Video chính, tùy chọn bỏ cả "ừm", "ờ" (nhận dạng bằng Whisper). Chữ, phụ đề, hiệu ứng âm thanh dịch theo.
- **Tạo phụ đề:** Whisper chép lời tiếng Việt ngay trên máy, mỗi câu thành một đoạn trên track Phụ đề, sửa chữ trực tiếp trong tab Phụ đề. Lần đầu tải mô hình (`small` khoảng 480 MB). Muốn chính xác hơn chọn `medium` hoặc `large-v3-turbo`.
- **Tự hạ nhạc khi nói:** tìm đoạn có giọng nói rồi giảm nhạc nền ở đó (lên xuống mượt), áp dụng cả khi xem trước lẫn khi xuất.

## Lưu và xuất

- Dự án lưu thành `projects/<tên>.timeline.json`, tự lưu mỗi 30 giây, mở lại đúng như lúc lưu (cả vị trí kim phát, mức zoom).
- Nếu file `.timeline.json` bị sửa từ bên ngoài (ví dụ Claude sửa theo prompt), phòng dựng tự tải bản mới; nếu bên trong còn thay đổi chưa lưu thì hỏi giữ bản nào.
- Xuất MP4 (H.264 + AAC) bằng ffmpeg: 720p, 1080p, 4K; chọn FPS, chất lượng, toàn bộ hoặc một đoạn; có thanh tiến độ và nút hủy. File nằm trong `exports/`.
- Chữ và phụ đề khi xuất được vẽ bằng chính bộ vẽ của khung xem trước, nên xem thế nào xuất ra đúng thế ấy. Timeline dài được dựng theo từng khúc để không tốn RAM.

## Sửa bằng dòng lệnh / bằng prompt

`app/tl.py` đọc và ghi trực tiếp file `.timeline.json`:

```bash
.venv/bin/python app/tl.py new "Video giới thiệu" --aspect 9:16 --video samples/video-thu-nghiem.mp4
```

```bash
.venv/bin/python app/tl.py cut "Video giới thiệu" --from 3 --to 6
```

```bash
.venv/bin/python app/tl.py add-text "Video giới thiệu" "Xin chào!" --at 0.5 --dur 3 --template vang-noi --anim-in pop
```

```bash
.venv/bin/python app/tl.py export "Video giới thiệu" --res 1080p --range 0-20
```

Trên Windows thay `.venv/bin/python` bằng `.venv\Scripts\python.exe`. Xem đủ lệnh: `python app/tl.py -h`.

## Cấu trúc thư mục

```
start.bat / start.sh / start.command   khởi động + tự cài
app/server.py                          máy chủ localhost (thư viện chuẩn Python)
app/tl.py                              công cụ dòng lệnh sửa .timeline.json
app/setup_env.py                       kiểm tra và cài công cụ còn thiếu
app/core/                              ffmpeg, mô hình dự án, xuất video, Whisper, nhạc tự tổng hợp
app/web/                               giao diện (HTML/CSS/JS thuần, font Be Vietnam Pro + 9 font có dấu tiếng Việt)
app/assets/                            nhạc nền và hiệu ứng âm thanh (do app tự tổng hợp)
samples/video-thu-nghiem.mp4           video mẫu 40 giây có giọng đọc tiếng Việt
projects/  exports/  media/            dự án, video xuất, file đã nhập (tự tạo)
```

## Ghi chú

- Font: Be Vietnam Pro, Montserrat, Roboto, Oswald, Playfair Display, Dancing Script, Pacifico, Lobster, Bangers, Patrick Hand — đều giấy phép SIL OFL (`app/web/fonts/OFL-LICENSE.txt`).
- Nhạc và hiệu ứng âm thanh do `app/core/assets_gen.py` tự tổng hợp bằng thuật toán, không lấy từ nguồn ngoài.
- Video có codec trình duyệt không phát được (HEVC, ProRes…) sẽ tự tạo bản xem trước nhẹ; khi xuất vẫn dùng file gốc.
