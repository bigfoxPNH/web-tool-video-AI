# `web-tool-video-AI` — AI Video Batch Studio (`v4.4.0`)

Web Tool sản xuất video ngắn hàng loạt chuyên nghiệp từ **01 hoặc nhiều video suộc gốc `.mp4` (tối đa 20 file)**, chạy **100% cục bộ trên trình duyệt** (Zero Backend, Local-First) theo kiến trúc **Client-Side Modular & Contract-Driven**.

- **Live Demo (GitHub Pages)**: https://bigfoxpnh.github.io/web-tool-video-AI/

## Deploy tự động lên GitHub Pages

Workflow [.github/workflows/deploy-pages.yml](./.github/workflows/deploy-pages.yml) tự động build (`npm ci` → `npm run build`) và phát hành thư mục `dist/` mỗi khi push vào nhánh `main` (hoặc chạy tay qua **Actions → Deploy to GitHub Pages → Run workflow**).

Để kích hoạt lần đầu trên GitHub:

1. Mở **Settings → Pages** của repository `web-tool-video-AI`.
2. Ở mục **Build and deployment → Source**, chọn **GitHub Actions**.
3. Push lên nhánh `main` (hoặc kích hoạt `workflow_dispatch`) — ứng dụng sẽ có mặt tại https://bigfoxpnh.github.io/web-tool-video-AI/.

## Tính năng nổi bật (v4.4.0 — Hoàn tất 25/25 Task)

- **Broadcast A/B Deck Render Engine & Anti-Black-Screen Verification (`TASK-025`)**: Kiến trúc dựng **2-Deck A/B** tái sử dụng đúng 2 thẻ `<video>` gắn DOM Host ẩn (tối đa 1 video chạy tại mọi mili-giây, pre-seek nền tức thì, chuyển cảnh tĩnh `outgoingFrameCanvas` + Canvas2D 60fps không dùng `ctx.filter`), ưu tiên codec `vp8,opus` chống treo frame ở `25fps` / `3.5 Mbps`, bỏ qua `createMediaElementSource()` khi tắt tiếng gốc, chống bão seek bằng `StallDetector` (`> 800ms`, cooldown `1500ms`), giải phóng 100% tài nguyên qua `teardownRenderResources()`, nghỉ xả GPU `300ms` giữa các video và tự kiểm định chống màn hình đen (`verifyRenderedVideoBlob`) kèm tự retry Safe Mode.

- **Repo-Embedded Cloud TTS Server v2.1, Silent Auto-Connect & Minimalist UI (`TASK-024`)**: Đóng gói sẵn `tts-server/` (FastAPI v2.1, `Dockerfile`, `render.yaml` deploy 1 chạm lên Render.com / Hugging Face Spaces, `asyncio.Lock()` + 4 lần retry chống Edge-TTS `1006`, 6 giọng Việt & `PRONUNCIATION_MAP`), tự kết nối ngầm qua `VITE_PUBLIC_TTS_BASE_URL` / `autoConnectAndWakeTtsServer()` có failover giữa Cloud HTTPS và Local, cùng giao diện Mục 3 siêu gọn cho người dùng phổ thông (ẩn chi tiết kỹ thuật trong mục thu gọn `Cài đặt máy chủ / API riêng ▾`).

- **Zero-Freeze Render Recovery, Resilient TTS Retry & Real-Time Subtitle Sync (`TASK-023`)**: Tự động phục hồi đứng hình (`Stall Recovery` gọi lại `play()` và kéo `currentTime` khi drift > `0.45s`), cấp kênh `<video>` A/B độc lập cho mọi nguồn lặp lại, giữ mật độ cảnh mượt 6–8 cảnh/30s đồng bộ chuẩn `effectiveDurationSec` giữa `%` và `cảnh k/N`, tự retry TTS tối đa 2 lần khi gặp lỗi tạm thời `500/429`/mạng, ánh xạ phụ đề theo từng câu + chuẩn hóa `AudioBuffer.duration`, cụm Karaoke **3–5 từ** bám đúng đồng hồ `ttsElapsedSec` và sinh câu trọn nghĩa không bao giờ cắt cụt tên sản phẩm/USP.

- **1-Click Product-to-Batch Factory & Per-Video Voice Rotation (`TASK-022`)**: Chỉ cần nhập 1 bộ thông tin sản phẩm (tên sản phẩm, khách hàng mục tiêu, 3 USP, ưu đãi/CTA — hoặc bấm **"Điền mẫu Flyco"**), sinh hàng loạt kịch bản xoay vòng **6 góc bán hàng** (`Nỗi đau`, `Review thực tế`, `So sánh`, `Quà tặng`, `Flash Sale`, `Soi tính năng`) với **0% trùng câu Hook**, khớp 5 nhịp `scriptBeatAnalyzer`, tự cân độ dài chuẩn `15s` / `30s` / `45s`, tự xoay vòng 6 giọng Nam/Nữ (`voiceOverride`) không trùng giữa các video liền kề và bấm **1-Click** để dựng thẳng toàn bộ lô 100% cục bộ không cần API Key.
- **Precision TTS Word-Timing Sync & Broadcast Subtitle Polish (`TASK-021`)**: Đồng bộ phụ đề Karaoke từng từ theo mốc thời gian thật từ Local TTS Server v2 (`/v1/audio/speech-with-timings` kèm fallback `404`), ánh xạ giữ chữ gốc đẹp (`Flyco`, `3D`, `IPX7`), mặc định tắt tiếng gốc video suộc (`sourceAudioVolume = 0`) tránh lẫn nhạc nền và thuật toán cân 2 dòng phụ đề chống rớt từ lẻ trong vùng an toàn TikTok/Reels.

- **Content-Aware Cinema Engine (`TASK-020`)**: Phân tích sâu độ nét, phơi sáng, độ ổn định và chữ ký thị giác 12 chiều cho từng Moment Window (`2.5s–4.5s`); tự tách kịch bản tiếng Việt thành các nhịp nội dung (`Hook`, `Cận cảnh SP`, `Hành động`, `Lợi ích`, `CTA`), chọn cảnh khớp ý định với khóa **chống lặp tuyệt đối** (khoảng cách ≥ 1.5s, chống trùng chữ ký thị giác & chống lặp chéo batch) và dựng siêu mượt nhờ **Pre-Seek Lookahead** đệm kép, **Frame-Safety Guard**, đồng bộ clock `AudioContext` và tối ưu GPU 1/4-scale cho hiệu ứng blur.
- **Seamless Local Vietnamese TTS & Guaranteed Audio Muxing (`TASK-018`, `TASK-019`)**: Hỗ trợ server TTS tiếng Việt cục bộ miễn phí (`http://127.0.0.1:5050/v1`, 6 giọng Hoài My / Nam Minh) kèm kiểm tra kết nối realtime và cấu hình trực tiếp tại Mục 3 không cần BYOK key; đảm bảo `MediaRecorder` luôn nhận đủ track video + audio (`vp9,opus`/`vp8,opus`) khi trộn giọng đọc AI + nhạc nền BGM + tiếng gốc.

- **Multi-Source MP4 Pool & Cross-Video Smart Montage (`TASK-017`)**: Kéo thả cùng lúc tối đa 20 video `.mp4` (lưu cục bộ trên IndexedDB, phân tích tuần tự chống tràn RAM), hỗ trợ 3 chiến lược trộn nguồn (`Trộn chéo tất cả video`, `Xoay vòng cân bằng`, `Tập trung từng video`), tự cắt ghép xuyên suốt giữa nhiều file `.mp4` với chuyển cảnh mượt và cô lập âm thanh không chồng tiếng.

- **Deep Source Video Analyzer (`TASK-011`)**: Quét offscreen `96×54` phát hiện chuyển cảnh thật, chấm điểm độ sáng/độ nét/chuyển động, tự động lọc cảnh tối/mờ (`low-quality`) và nhận diện đỉnh âm thanh cắt đúng nhịp.
- **Smart Auto-Edit Planner (`TASK-010`, `TASK-013`, `TASK-015`)**: Tự lập tổ hợp cảnh độc bản không trùng lặp cho `N` video, hỗ trợ **Cinema Color Grading** (`Clean Bright`, `Warm Luxury`, `Viral Contrast`, `Film Matte`, `Auto-Rotate`), **Speed Ramp tự động** (`0.85x` cận cảnh, `1.2x`–`1.25x` B-roll, `1.0x` hành động), **Visual Shot Timeline** và nút **Đổi tổ hợp cảnh** 1 chạm cho từng video.
- **Bottom-Locked CapCut Subtitle Engine (`TASK-012`)**: Khóa phụ đề dưới cùng (`bottomMarginPct` `4%–28%`, preset _Sát đáy 8%_ / _Né Safe-Zone 22%_), tối đa 2 dòng ngắn, hiệu ứng **Karaoke highlight từng từ** kèm pop-in sắc nét.
- **Cinema FX, Brand Kit & CTA End-Card (`TASK-013`, `TASK-015`)**: 3 chuyển cảnh pro trên Canvas (`whip-pan`, `zoom-blur`, `light-leak`), đóng dấu **Watermark Logo** PNG/WebP tự né Safe-Zone 9:16 (lưu cục bộ trên IndexedDB) và cảnh kết **CTA End-Card**.
- **BGM & Auto-Ducking Audio Mastering (`TASK-014`)**: Trộn nhạc nền `.mp3`/`.wav` cục bộ, lặp mượt theo thời lượng video, nén âm chống vỡ tiếng (`DynamicsCompressorNode`), tự hạ âm mượt `0.25s` khi có giọng đọc AI TTS / tiếng gốc cao và fade-out cuối video.
- **AI BYOK & Voiceover (`TASK-008`, `TASK-009`)**: Sinh biến thể kịch bản/hook & giọng đọc AI TTS chuẩn OpenAI-compatible (API Key chỉ lưu tạm trong `sessionStorage`).
- **Production Turbo (`TASK-016`)**: Đóng gói tải 1 chạm **Batch `.ZIP`** chuẩn PKZIP thuần TypeScript (Store mode + CRC32 kèm `batch-manifest.json`), chống ngủ màn hình (**Screen Wake Lock**) + cảnh báo rời tab khi render, và **WebCodecs Turbo Renderer (Experimental)** tự động fallback liền mạch.

## Công nghệ cốt lõi

- **React 19** + **TypeScript (`strict`)**
- **Ant Design 6** (giao diện tiếng Việt thống nhất)
- **Vite 8** + **Vitest** + **ESLint 10** + **Prettier**
- Trình quản lý gói: **chỉ dùng `npm`** (`package-lock.json`), chuẩn xuống dòng **`LF`**

## Cài đặt & Chạy thử ngay

```bash
cd ai-video-batch-studio
npm install
npm run dev
```

Mở trình duyệt tại URL Vite hiển thị, kéo thả file `.mp4` gốc hoặc bấm **Dùng video MP4 mẫu** để kiểm thử toàn bộ luồng phân tích suộc gốc, lập Visual Shot Timeline, dựng video đa cảnh và tải gói `.ZIP`.

## 5 lệnh kiểm tra chuẩn

```bash
npm run format:check
npm run lint
npm run typecheck
npm run test
npm run build
```

## Kiến trúc phân lớp

```text
src/
├── domain/          # Hợp đồng DATA-CONTRACT (Source, Config, Script, ProductBrief, Job, Analysis, BrandKit), ttsConfig, validators, formatters & fixtures
├── adapters/        # VideoRenderAdapter, ProEditorCanvasAdapter, WebCodecsTurboAdapter, BrowserCanvasAdapter, AiVoiceCanvasAdapter, TTS & AI Script
├── services/        # productBatchFactoryService, sourceVideoAnalyzer, scriptBeatAnalyzer, smartEditPlanner, audioMasteringService, zipExportService, wakeLockService, batchQueueEngine, mediaInspector, storageService
├── features/
│   └── video-batch/
│       ├── state/       # Cầu nối duy nhất giữa React UI và tầng nghiệp vụ
│       ├── pages/       # UnifiedStudioPage, ExportHistoryPage & các màn hình nâng cao
│       └── components/  # SourcePreviewCard (Safe-Zone 9:16), ScriptSlotForm, JobProgressTable
├── app/             # App.tsx, StudioShell.tsx
└── shared/          # Formatters thuần
```

Xem chi tiết tại [AGENTS.md](./AGENTS.md), [docs/TASKS.md](./docs/TASKS.md), [docs/SYSTEM-DESIGN.md](./docs/SYSTEM-DESIGN.md), [docs/DATA-CONTRACT.md](./docs/DATA-CONTRACT.md), [docs/SECURITY.md](./docs/SECURITY.md) và [docs/WORKFLOW.md](./docs/WORKFLOW.md).
