# WORKFLOW — Quy trình Sản xuất & Quy trình Phát triển

## 1. Nguyên tắc vận hành cốt lõi

> **Dữ liệu chuẩn đầu gốc → Làm tay nền tảng → Chạy Batch tự động**

Ứng dụng được thiết kế thành 4 bước tuần tự nhằm tránh lãng phí thời gian render khi dữ liệu đầu vào chưa chuẩn:

### Bước 1 — Dữ liệu chuẩn đầu gốc (`SourceSetup`)

- Nạp **01 video suộc gốc** từ máy (hoặc bấm **Dùng dữ liệu mẫu** để sinh video tổng hợp + nạp bộ `fixtures.ts` ngay tại trình duyệt).
- Hệ thống đọc metadata cục bộ (`mediaInspector`) và kiểm định ngay qua `validateSourceAssetContract()`.
- Thiết lập thông số lô (`BatchConfigContract`): số lượng video cần xuất, thời lượng mỗi video, tỉ lệ khung hình, định dạng, FPS và chiến lược cắt đoạn (`sequential` / `evenly-spaced` / `random-seeded`).
- Kiểm định chéo qua `validateBatchConfigContract(config, source)` — chặn ngay nếu thời lượng mỗi clip dài hơn video gốc.

### Bước 2 — Làm tay nền tảng (`ScriptEditor`)

- Biên tập từng `VideoScriptItem` (`title`, `hook`, `body`, `caption`, tuỳ chọn `startOffsetSec` và `overlay`).
- Hỗ trợ nhập/xuất kịch bản hàng loạt bằng JSON qua `parseScriptsImport()` để tái sử dụng hoặc sinh bằng công cụ AI ngoài.
- Hệ thống tự động lưu nháp JSON vào `localStorage` và báo lỗi/cảnh báo tức thì theo từng slot (ví dụ: thiếu nội dung, mật độ chữ vượt tốc độ nói khuyến nghị, đoạn cắt vượt thời lượng nguồn).

### Bước 3 — Cổng DATA-CONTRACT & Chạy Batch tự động (`BatchRunner`)

- Trước khi bấm chạy, toàn bộ dữ liệu đi qua `validateBatchManifest()`.
- Chỉ khi trả về `ValidatedBatchManifest` hợp lệ (0 lỗi), hàng đợi `BatchQueueEngine` mới được phép tạo danh sách `RenderJobContract` và thực thi qua `VideoRenderAdapter`.
- Người dùng theo dõi tiến độ theo thời gian thực, huỷ an toàn (`AbortSignal`), chạy lại riêng các job lỗi/huỷ, và tải từng video hoặc tải toàn bộ lô.

### Bước 4 — Lưu trữ & Kiểm tra lịch sử (`ExportHistory`)

- Sau khi lô kết thúc, metadata lịch sử (`ExportHistoryEntry`) cùng các video `Blob` thành phẩm được lưu cục bộ trong `IndexedDB`.
- Người dùng có thể tải lại file cũ, theo dõi dung lượng trình duyệt đã dùng và chủ động dọn bộ nhớ.

---

## 2. Quy trình phát triển (Developer Workflow)

### 2.1. Khởi tạo môi trường (chỉ dùng `npm`)

```bash
cd ai-video-batch-studio
npm install
npm run dev
```

### 2.2. Danh sách lệnh chuẩn trong `package.json`

| Lệnh                   | Mục đích                                                      |
| ---------------------- | ------------------------------------------------------------- |
| `npm run dev`          | Chạy Vite dev server cục bộ                                   |
| `npm run typecheck`    | Kiểm tra kiểu TypeScript ở chế độ `strict` (`tsc --noEmit`)   |
| `npm run lint`         | Kiểm tra ESLint và ranh giới kiến trúc với `--max-warnings=0` |
| `npm run format:check` | Kiểm tra định dạng Prettier và chuẩn xuống dòng `LF`          |
| `npm run test`         | Chạy unit test Vitest cho tầng `domain/` và `services/`       |
| `npm run build`        | Kiểm tra kiểu và đóng gói bản production qua Vite 8           |

### 2.3. Cổng kiểm tra trước khi tạo Pull Request / Commit

```bash
npm run format:check
npm run lint
npm run typecheck
npm run test
npm run build
```

1. Không chỉnh sửa thủ công ngoài chuẩn `LF` (nếu cần định dạng lại, chạy `npm run format`).
2. Mọi thay đổi ở `src/domain/contracts.ts` phải đồng bộ với `src/domain/validators.ts`, `src/domain/fixtures.ts`, `docs/DATA-CONTRACT.md` và `tests/domain/validators.test.ts`.
3. Không bao giờ commit file video thử nghiệm (`.mp4`, `.mov`, `.avi`, `.mkv`, `.webm`) hay `.env*`.
