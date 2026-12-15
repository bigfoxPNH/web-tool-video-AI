# AI Video Batch Studio

Web Tool sản xuất video ngắn hàng loạt từ **01 video suộc gốc**, chạy **100% cục bộ trên trình duyệt** (Zero Backend, Local-First) theo kiến trúc **Client-Side Modular & Contract-Driven**.

## Công nghệ cốt lõi

- **React 19** + **TypeScript (`strict`)**
- **Ant Design 6** (giao diện tiếng Việt)
- **Vite 8** + **Vitest** + **ESLint 10** + **Prettier**
- Trình quản lý gói: **chỉ dùng `npm`** (`package-lock.json`), chuẩn xuống dòng **`LF`**

## Cài đặt & Chạy thử ngay

```bash
cd ai-video-batch-studio
npm install
npm run dev
```

Mở trình duyệt tại URL Vite hiển thị, bấm **Dùng dữ liệu mẫu** ở Bước 1 để trình duyệt tự sinh video suộc mẫu + nạp 3 kịch bản chuẩn, kiểm định `DATA-CONTRACT` và chạy thử toàn bộ hàng đợi mà không cần chuẩn bị file video trước.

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
├── domain/          # 4 hợp đồng DATA-CONTRACT, bộ kiểm định thuần TS & fixtures chuẩn
├── adapters/        # Cổng VideoRenderAdapter & BrowserCanvasAdapter (Canvas + MediaRecorder)
├── services/        # mediaInspector, batchQueueEngine, storageService (localStorage + IndexedDB)
├── features/
│   └── video-batch/
│       ├── state/       # Cầu nối duy nhất giữa React UI và tầng nghiệp vụ
│       ├── pages/       # 4 màn hình: SourceSetup, ScriptEditor, BatchRunner, ExportHistory
│       └── components/  # SourcePreviewCard, ScriptSlotForm, JobProgressTable
├── app/             # App.tsx, StudioShell.tsx
└── shared/          # Formatters thuần
```

Xem chi tiết tại [AGENTS.md](./AGENTS.md), [docs/SYSTEM-DESIGN.md](./docs/SYSTEM-DESIGN.md), [docs/DATA-CONTRACT.md](./docs/DATA-CONTRACT.md), [docs/SECURITY.md](./docs/SECURITY.md) và [docs/WORKFLOW.md](./docs/WORKFLOW.md).
