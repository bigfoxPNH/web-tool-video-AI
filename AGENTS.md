# AGENTS.md — Quy ước làm việc cho AI Agent & Developer

Tài liệu này là hiến pháp kỹ thuật của dự án **`ai-video-batch-studio`**. Mọi thay đổi mã nguồn từ con người hoặc AI agent đều phải tuân thủ nghiêm ngặt các nguyên tắc bên dưới.

## 1. Bối cảnh & Mục tiêu dự án

- **Sản phẩm**: Web Tool sản xuất hàng loạt video ngắn từ **01 video suộc gốc**, chạy **100% cục bộ trên trình duyệt** (Zero Backend, Local-First).
- **Stack bắt buộc**: React 19, TypeScript (`strict`), Ant Design 6, Vite 8, Vitest.
- **Trình quản lý gói**: **Chỉ dùng `npm`** (đã khoá qua script `preinstall`; cấm `pnpm`, `yarn`, `bun`).
- **Chuẩn xuống dòng**: Bắt buộc **`LF`** (đã khoá qua `.gitattributes` và `.prettierrc`).

## 2. Nguyên tắc kiến trúc bất biến

### 2.1. Tách biệt hoàn toàn UI khỏi Business Logic

Luồng phụ thuộc một chiều, được cưỡng chế tự động bởi `eslint.config.js` (`no-restricted-imports`):

```text
app/ & features/*/pages/ & features/*/components/   (chỉ hiển thị Ant Design & nhận sự kiện)
                        │
                        ▼
             features/*/state/                      (store điều phối duy nhất)
                        │
          ┌─────────────┼─────────────┐
          ▼             ▼             ▼
      services/     adapters/      domain/          (100% TypeScript thuần, KHÔNG React/antd)
```

- `pages/` và `components/`:
  - **ĐƯỢC PHÉP**: dùng Ant Design 6, gọi store hook (`state/`), đọc kiểu dữ liệu từ `domain/contracts.ts`, dùng formatter trong `shared/`.
  - **CẤM TUYỆT ĐỐI**: gọi trực tiếp `services/`, `adapters/`, `domain/validators.ts`, `MediaRecorder`, `CanvasRenderingContext2D`, `IndexedDB` hoặc viết logic kiểm định schema / hàng đợi trong component.
- `domain/`:
  - Lớp trong cùng, **thuần TypeScript**, không phụ thuộc bất kỳ thư viện UI, DOM hay lớp ngoài nào.
- `services/` và `adapters/`:
  - Không import `react`, `react-dom`, `antd`, `@ant-design/*`, `features/`, `app/`.
  - Mọi công nghệ render đi qua giao diện `VideoRenderAdapter` để giai đoạn 1 render local trên trình duyệt và giai đoạn 2 cắm thêm AI Video / TTS API mà **không sửa UI hay DATA-CONTRACT**.

### 2.2. Xử lý video 100% cục bộ trên trình duyệt (Local-First)

- Không dựng server backend, không dùng cơ sở dữ liệu ngoài.
- Video suộc gốc và video thành phẩm lưu/xử lý trực tiếp trên trình duyệt (Object URL + Canvas/MediaRecorder + `IndexedDB`).
- Cấu hình phiên nháp (JSON nhẹ, không chứa Blob) lưu ở `localStorage`.
- Luôn giải phóng tài nguyên media (`URL.revokeObjectURL`, `track.stop()`, `audioCtx.close()`) sau mỗi job để tránh rò rỉ RAM trình duyệt.

### 2.3. Bắt buộc kiểm định DATA-CONTRACT trước khi chạy Batch

Theo nguyên tắc **"Dữ liệu chuẩn đầu gốc → Làm tay nền tảng → Chạy Batch tự động"**:

1. Mọi dữ liệu đầu vào phải khớp 4 hợp đồng lõi trong `src/domain/contracts.ts`:
   - `SourceAssetContract`
   - `BatchConfigContract`
   - `VideoScriptItem`
   - `RenderJobContract`
2. Không một job nào được phép nạp vào hàng đợi nếu `BatchManifestContract` chưa đi qua `validateBatchManifest()` và trả về `ValidatedBatchManifest` (đã `deepFreeze` và đăng ký trong `WeakSet` runtime).
3. Hàng đợi (`BatchQueueEngine`) bắt buộc gọi `assertValidatedManifest()` ngay cửa vào — không thể lách bằng ép kiểu TypeScript (`as unknown as ValidatedBatchManifest`).

## 3. Bảo mật & Git Hygiene

- **Tuyệt đối không hardcode API key** ở bất kỳ file nào (code, test, docs, `.env`).
- Chỉ dùng tiền tố `VITE_PUBLIC_` cho cấu hình công khai không nhạy cảm (đã cấu hình `envPrefix` trong `vite.config.ts`).
- Không bao giờ commit file media nặng (`*.mp4`, `*.mov`, `*.avi`, `*.mkv`, `*.webm`), `.env*`, `dist/`, `coverage/`.
- Luôn dùng dữ liệu mẫu từ `src/domain/fixtures.ts` (và video tổng hợp tại trình duyệt ở giai đoạn render) để chạy thử mà không đưa file media vào Git.

## 4. Cổng kiểm tra bắt buộc trước khi kết thúc tác vụ

Mọi thay đổi phải vượt qua đầy đủ 5 lệnh sau với **0 lỗi và 0 cảnh báo**:

```bash
npm run format:check
npm run lint
npm run typecheck
npm run test
npm run build
```

## 5. Bản đồ tài liệu chi tiết

- [docs/SYSTEM-DESIGN.md](./docs/SYSTEM-DESIGN.md) — Kiến trúc phân lớp, luồng dữ liệu, pipeline render local và mở rộng giai đoạn 2.
- [docs/DATA-CONTRACT.md](./docs/DATA-CONTRACT.md) — Đặc tả chi tiết 4 hợp đồng dữ liệu, ràng buộc kiểm định và quy tắc nâng phiên bản.
- [docs/SECURITY.md](./docs/SECURITY.md) — Mô hình mối đe doạ local-first, quản lý bí mật giai đoạn 2 và vệ sinh Git/CI.
- [docs/WORKFLOW.md](./docs/WORKFLOW.md) — Quy trình vận hành "Dữ liệu chuẩn đầu gốc → Làm tay nền tảng → Chạy Batch tự động" và quy trình phát triển.
