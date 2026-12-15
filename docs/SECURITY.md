# SECURITY — Chính sách Bảo mật & Vệ sinh Mã nguồn

## 1. Mô hình bảo mật Local-First (Giai đoạn 1)

- **Không truyền dữ liệu ra ngoài (Zero Upload)**: Video suộc gốc, kịch bản, bản nháp và video thành phẩm chỉ tồn tại trong bộ nhớ trình duyệt, `localStorage` và `IndexedDB` trên máy người dùng.
- **Không có máy chủ trung gian**: Không tồn tại backend API, không lưu log tập trung, không thu thập telemetry.
- **Bảo vệ rò rỉ tài nguyên cục bộ**:
  - Mọi `Blob` / `File` nạp qua `URL.createObjectURL` phải được gọi `URL.revokeObjectURL` khi thay file hoặc sau khi render xong.
  - Mọi `MediaStreamTrack` và `AudioContext` phải được đóng trong khối `finally`.
- **Chính sách Referrer & Tải xuống**:
  - `index.html` đặt `<meta name="referrer" content="no-referrer" />`.
  - Liên kết tải file thành phẩm dùng `rel="noopener"` và thu hồi Object URL sau khi kích hoạt tải xuống.

---

## 2. Quản lý bí mật & API Key (Tuyệt đối không hardcode)

1. **Cấm hardcode**: Tuyệt đối không đặt API key, token, webhook URL chứa secret trong mã nguồn (`src/`), bài test (`tests/`), tài liệu (`docs/`), hay file `.env` commit lên Git.
2. **Khoá tiền tố biến môi trường Vite**: `vite.config.ts` cấu hình `envPrefix: 'VITE_PUBLIC_'`. Chỉ các giá trị công khai không nhạy cảm mới được phép đi vào bundle tĩnh.
3. **Quy chuẩn cho Giai đoạn 2 (AI Script BYOK & AI Video / TTS API)**:
   - API key của nhà cung cấp bên thứ ba phải do người dùng nhập trực tiếp trên giao diện tại thời điểm sử dụng (BYOK — Bring Your Own Key).
   - Cấu hình AI BYOK (`baseUrl`, `model`, `apiKey`) chỉ lưu tạm trong **`sessionStorage`** (`ai-video-batch-studio:ai-byok:session`, tự xóa khi đóng tab) kèm nút **"Xóa Key khỏi phiên"** trên giao diện; **không bao giờ** ghi vào `localStorage`, `DRAFT_STORAGE_KEY`, `ExportHistoryEntry`, hay file JSON/CSV xuất.
   - Không ghi API key ra `console.log` / `console.error`, không đưa vào URL query string và không lặp lại trong thông báo lỗi HTTP (`401`/`403`/`500`) hay `RenderJobContract.error`.

---

## 3. Kiểm soát dữ liệu đầu vào (Input Hygiene)

- **Không dùng `dangerouslySetInnerHTML` / `eval` / `new Function`**: Toàn bộ văn bản từ kịch bản (`title`, `hook`, `body`, `caption`) chỉ được render qua React JSX (tự escape) hoặc vẽ bằng `CanvasRenderingContext2D.fillText`.
- **Nhập JSON kịch bản**: Mọi JSON người dùng dán/tải lên bắt buộc đi qua `parseScriptsImport()` và kiểm định giới hạn độ dài, kiểu dữ liệu, số lượng slot trước khi đưa vào state.
- **Tên file xuất**: Tự động chuẩn hoá bỏ dấu tiếng Việt và ký tự đặc biệt (`[^a-z0-9]`) trước khi tạo tên file tải xuống để tránh lỗi hệ điều hành hoặc path traversal.

---

## 4. Git Hygiene & Cổng CI

- `.gitignore` chặn tuyệt đối:
  - Media nặng: `*.mp4`, `*.mov`, `*.avi`, `*.mkv`, `*.webm` (cả chữ hoa/thường), `*.m4v`, `*.wav`, `*.mp3`.
  - Bí mật môi trường: `.env`, `.env.*`, `*.local`.
  - Thư mục sinh tự động: `node_modules/`, `dist/`, `coverage/`.
  - Lockfile của trình quản lý gói khác: `pnpm-lock.yaml`, `yarn.lock`.
- `.github/workflows/ci.yml` chạy bước kiểm tra `git ls-files` để **đánh trượt CI ngay lập tức** nếu phát hiện file media hoặc `.env` vô tình được theo dõi trong Git.
- Chỉ dùng `npm` (`package-lock.json`) và chạy `npm ci` trên CI để đảm bảo cây phụ thuộc tất định.
