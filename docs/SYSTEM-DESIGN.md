# SYSTEM-DESIGN — Kiến trúc hệ thống `ai-video-batch-studio`

## 1. Tóm tắt kiến trúc

`ai-video-batch-studio` là ứng dụng **Client-Side Modular, Contract-Driven & Local-First** cho phép người dùng nạp **01 video suộc gốc**, định cấu hình lô sản xuất, biên tập kịch bản cho từng video đầu ra và chạy hàng đợi render hàng loạt ngay trong trình duyệt.

| Thuộc tính      | Quyết định kiến trúc                                                           | Lý do                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime         | 100% Trình duyệt (React 19 + Vite 8)                                           | Zero backend, không tốn băng thông upload video nặng, bảo vệ dữ liệu gốc tại máy người dùng                                                   |
| Ngôn ngữ        | TypeScript (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`)      | Ngăn lỗi runtime với mảng kịch bản, thời gian cắt và trạng thái hàng đợi                                                                      |
| UI Kit          | Ant Design 6                                                                   | Bộ component doanh nghiệp đầy đủ (Steps, Form, Table, Progress, Drawer/Modal)                                                                 |
| Kiểm định       | Pure TypeScript validators (`src/domain/validators.ts`)                        | Không phụ thuộc thư viện ngoài nặng, chạy được trong Node/Vitest và trình duyệt, ép `ValidatedBatchManifest` bằng `WeakSet` + `Object.freeze` |
| Lưu trữ cục bộ  | `localStorage` (bản nháp JSON) + `IndexedDB` (lịch sử & video Blob thành phẩm) | Sống sót qua reload trang mà không vi phạm giới hạn 5 MB của `localStorage`                                                                   |
| Render Pipeline | Giao diện trừu tượng `VideoRenderAdapter`                                      | Giai đoạn 1: Canvas + MediaRecorder local; Giai đoạn 2: cắm thêm API AI Video / TTS không đụng UI hay Contract                                |

---

## 2. Phân lớp & Ranh giới phụ thuộc

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  Lớp 4: Presentation (src/app/, src/features/*/pages/, components/)     │
│  - Ant Design 6 UI thuần túy                                            │
│  - Chỉ đọc state qua store hook và gọi action                           │
│  - CẤM import services/, adapters/, domain/validators.ts                │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  Lớp 3: Feature State / Orchestrator (src/features/*/state/)            │
│  - Điều phối luồng bước, gọi validator, nạp queue, đồng bộ storage      │
│  - Cầu nối duy nhất giữa React và tầng nghiệp vụ                        │
└───────────────┬───────────────────┬───────────────────┬─────────────────┘
                ▼                   ▼                   ▼
┌───────────────────────┐ ┌───────────────────┐ ┌─────────────────────────┐
│ Lớp 2a: Services      │ │ Lớp 2b: Adapters  │ │ Lớp 2c: Shared Utils    │
│ - mediaInspector      │ │ - VideoRender     │ │ - formatters            │
│ - batchQueueEngine    │ │   Adapter (port)  │ │                         │
│ - storageService      │ │ - BrowserCanvas   │ │                         │
│                       │ │   Adapter (v1)    │ │                         │
└───────────┬───────────┘ └─────────┬─────────┘ └────────────┬────────────┘
            └───────────────────────┼────────────────────────┘
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  Lớp 1: Domain Core (src/domain/) — KHÔNG phụ thuộc bất kỳ lớp nào      │
│  - contracts.ts   : 4 hợp đồng lõi + BatchManifestContract              │
│  - validators.ts  : Cổng kiểm định DATA-CONTRACT + Branded runtime lock │
│  - fixtures.ts    : Bộ dữ liệu mẫu chuẩn chạy thử ngay sau cài đặt      │
└─────────────────────────────────────────────────────────────────────────┘
```

Ranh giới này được cưỡng chế tự động tại bước `npm run lint` bằng luật `no-restricted-imports` trong `eslint.config.js`.

---

## 3. Luồng dữ liệu đầu cuối (End-to-End Pipeline)

```text
[1. Chọn video suộc gốc / Dùng dữ liệu mẫu]
        │
        ▼  mediaInspector (đọc metadata cục bộ bằng <video>)
  SourceAssetContract (thô) ──► validateSourceAssetContract()
        │
        ▼
[2. Cấu hình Batch + Biên tập kịch bản]
  BatchConfigContract + VideoScriptItem[]
        │  tự động lưu nháp JSON vào localStorage
        ▼
[3. Cổng kiểm định DATA-CONTRACT (BẮT BUỘC)]
  validateBatchManifest()
   ├── Thất bại ─► Chặn đưa vào hàng đợi, hiển thị lỗi chi tiết theo từng đường dẫn
   └── Đạt      ─► Trả về ValidatedBatchManifest (deep-frozen + đăng ký WeakSet)
        │
        ▼
[4. Hàng đợi sản xuất (BatchQueueEngine)]
  assertValidatedManifest() ──► Lập lịch TimeSegment ──► Khởi tạo RenderJobContract[]
        │
        ▼  Chạy từng job qua VideoRenderAdapter (retry, progress, AbortSignal)
  Video thành phẩm (Blob .webm/.mp4)
        │
        ▼
[5. Lưu trữ & Tải xuống cục bộ]
  IndexedDB (ExportHistoryEntry + Output Blob) ──► Tải từng file / Tải tất cả
```

---

## 4. Pipeline Render Giai đoạn 1 vs Mở rộng Giai đoạn 2

### Giai đoạn 1 — `BrowserCanvasAdapter` (100% trên trình duyệt)

1. Nạp `source: Blob` vào `<video>` ẩn thông qua `URL.createObjectURL`.
2. Seek chính xác tới `segment.startSec` của từng `RenderJobContract`.
3. Mỗi khung hình (`requestVideoFrameCallback` / `requestAnimationFrame`):
   - Vẽ khung hình video nguồn lên `<canvas>` đúng độ phân giải mục tiêu (`9:16` → `720×1280`, `16:9` → `1280×720`, `1:1` → `1080×1080`).
   - Phủ lớp overlay theo mốc thời gian (`hook` ở đầu clip, phụ đề `body` chia theo câu, `caption` xuyên suốt) tuân thủ `OverlayStyle`.
4. Trích luồng hình ảnh từ `canvas.captureStream(fps)` và ghép âm thanh gốc qua `AudioContext` (không phát ra loa người dùng).
5. Ghi bằng `MediaRecorder` ra `.webm` (hoặc `.mp4` nếu trình duyệt hỗ trợ codec), báo cáo tiến độ liên tục và lắng nghe `AbortSignal` để huỷ tức thì.
6. Dọn sạch Object URL, media tracks và AudioContext trong khối `finally`.

**Giới hạn vật lý của trình duyệt cần lưu ý**:

- Ghi bằng `MediaRecorder` diễn ra theo thời gian thực (clip 6 giây tốn khoảng 6 giây).
- Nên giữ tab ở trạng thái hiển thị khi chạy batch vì trình duyệt bóp tốc độ vòng lặp khung hình ở tab nền.
- `maxConcurrency = 1` cho adapter trình duyệt để giữ nhịp khung hình ổn định và tránh tràn RAM.

### Giai đoạn 2 — Mở rộng AI Video / TTS API

- Thêm lớp mới trong `src/adapters/` (ví dụ `remoteAiVideoAdapter.ts`) hiện thực đúng giao diện `VideoRenderAdapter`.
- Đăng ký adapter mới vào `AdapterRegistry` với `capabilities.kind = 'remote'`, `supportsTts = true`, `maxConcurrency > 1`.
- API key do người dùng nhập ở runtime (chỉ giữ trong RAM / `sessionStorage`, tuyệt đối không hardcode).
- **Không phải sửa** `src/domain/contracts.ts`, `validators.ts`, `BatchQueueEngine` hay bất kỳ trang UI nào.
