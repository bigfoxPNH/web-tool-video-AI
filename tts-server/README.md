# Vietnamese Edge-TTS Server v2.1 (Deploy 1 chạm miễn phí)

Server TTS tiếng Việt miễn phí (6 giọng Hoài My / Nam Minh, hỗ trợ `POST /v1/audio/speech` và `POST /v1/audio/speech-with-timings` kèm chống rớt kết nối Edge-TTS 1006).

## Cách 1: Deploy 1 chạm lên Render.com (miễn phí — 2 phút)

1. Vào [https://dashboard.render.com](https://dashboard.render.com) → chọn **New + → Blueprint**.
2. Kết nối repository GitHub này — Render tự đọc file `render.yaml` ở thư mục gốc.
3. Bấm **Apply** và chờ khoảng 1–2 phút để nhận URL HTTPS (ví dụ: `https://ai-video-batch-tts-server.onrender.com`).

## Cách 2: Deploy lên Hugging Face Spaces (Docker)

1. Tạo một Space mới chọn SDK **Docker** (blank).
2. Upload 3 file trong thư mục `tts-server/`: `Dockerfile`, `requirements.txt`, `tts_server.py`.
3. Chờ build xong và lấy URL dạng `https://<username>-<space-name>.hf.space`.

## Kết nối tự động vào GitHub Pages (không cần nhập tay)

Chọn **1 trong 2 cách**:

- **Cách A (Khuyến nghị — GitHub Actions Variable):**
  1. Vào **Settings → Secrets and variables → Actions → Variables** trên repo GitHub.
  2. Tạo biến mới tên `VITE_PUBLIC_TTS_BASE_URL` với giá trị `https://<domain-cua-ban>/v1`.
  3. Chạy lại workflow **Deploy to GitHub Pages** — mọi người dùng mở web đều tự kết nối ngầm, không cần cấu hình hay API Key.
- **Cách B (Sửa 1 dòng trong code):**
  Mở `src/domain/ttsConfig.ts` và dán URL vào `HARDCODED_PUBLIC_TTS_BASE_URL`.

## Chạy nhanh trên máy cá nhân (Local)

```bash
cd tts-server
pip install -r requirements.txt
PORT=5050 uvicorn tts_server:app --host 127.0.0.1 --port 5050
```
