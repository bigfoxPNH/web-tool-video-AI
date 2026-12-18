# TASKS — Lộ trình phát triển `ai-video-batch-studio`

Lộ trình dự án được tổ chức theo cấu trúc **7 Core MVP + 2 Nâng cao + Core v2.0 + 6 hạng mục Phase v2.1 → v3.0 + Phase v3.1 → v3.1.2 + Phase v4.0 → v4.4** (tổng cộng **25/25 task `[DONE]` — Hoàn tất mốc `v4.4.0`**), tuân thủ nghiêm ngặt kiến trúc **Client-Side Modular, Contract-Driven & Local-First** trong [AGENTS.md](../AGENTS.md) và [DATA-CONTRACT.md](./DATA-CONTRACT.md).

## Tổng quan trạng thái

| Mã Task  | Nhóm         | Tên hạng mục                                                                                                                                   | Trạng thái |
| -------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| TASK-001 | Core MVP     | Khởi tạo nền tảng dự án, CI & Git Hygiene                                                                                                      | `[DONE]`   |
| TASK-002 | Core MVP     | Thiết kế 4 hợp đồng `DATA-CONTRACT`, Validators & Fixtures chuẩn                                                                               | `[DONE]`   |
| TASK-003 | Core MVP     | Inspection video nguồn cục bộ & màn hình `SourceSetupPage`                                                                                     | `[DONE]`   |
| TASK-004 | Core MVP     | Import kịch bản hàng loạt từ CSV/Excel + tải file CSV mẫu                                                                                      | `[DONE]`   |
| TASK-005 | Core MVP     | Bật/tắt lưới Safe-Zone 9:16 (TikTok/Shopee) & kiểu nền chữ overlay                                                                             | `[DONE]`   |
| TASK-006 | Core MVP     | Hàng đợi `BatchQueueEngine` & `BrowserCanvasAdapter` cục bộ                                                                                    | `[DONE]`   |
| TASK-007 | Core MVP     | Lưu trữ cục bộ (`localStorage` + `IndexedDB`) & `ExportHistoryPage`                                                                            | `[DONE]`   |
| TASK-008 | Nâng cao     | AI sinh biến thể kịch bản / hook hàng loạt (BYOK)                                                                                              | `[DONE]`   |
| TASK-009 | Nâng cao     | Adapter giọng đọc AI TTS & khớp phụ đề theo mốc thời gian                                                                                      | `[DONE]`   |
| TASK-010 | Core v2.0    | Core Pro Auto-Editor: planner độc bản, dựng đa cảnh & studio thống nhất                                                                        | `[DONE]`   |
| TASK-011 | Phase v2.1–3 | Deep Source Video Analyzer (quét chuyển cảnh, độ nét, năng lượng chuyển động & đỉnh âm thanh từ suộc MP4)                                      | `[DONE]`   |
| TASK-012 | Phase v2.1–3 | Bottom-Locked CapCut Subtitle Engine (khóa phụ đề dưới cùng, tối đa 2 dòng, karaoke highlight & cách đáy)                                      | `[DONE]`   |
| TASK-013 | Phase v2.1–3 | Cinema Color Grading, Speed Ramp & Whip FX                                                                                                     | `[DONE]`   |
| TASK-014 | Phase v2.1–3 | Nhạc nền (BGM) & Auto-Ducking Audio Mastering                                                                                                  | `[DONE]`   |
| TASK-015 | Phase v2.1–3 | Brand Kit Watermark, CTA End-Card & Visual Shot Timeline                                                                                       | `[DONE]`   |
| TASK-016 | Phase v2.1–3 | Production Turbo (Batch ZIP Export, Screen Wake Lock & WebCodecs)                                                                              | `[DONE]`   |
| TASK-017 | Phase v3.1   | Multi-Source MP4 Pool & Cross-Video Smart Montage (kho tối đa 20 MP4, trộn chéo đa nguồn không chồng tiếng)                                    | `[DONE]`   |
| TASK-018 | Phase v3.1.2 | Seamless Local Vietnamese TTS & Inline Voice Control (Server Local miễn phí không cần BYOK, health check & chọn 6 giọng Việt trực tiếp)        | `[DONE]`   |
| TASK-019 | Phase v3.1.3 | Fix Audio Track Muxing & Opus Codec Guarantee (gắn combinedStream video+audio vào MediaRecorder, resume AudioContext & start TTS sau recorder) | `[DONE]`   |
| TASK-020 | Phase v4.0   | Content-Aware Cinema Engine: Deep Scene Quality, Script-Matched Zero-Repeat Montage & Zero-Stutter Render Pipeline                             | `[DONE]`   |
| TASK-021 | Phase v4.1   | Precision TTS Word-Timing Sync, Clean Audio Mix & Broadcast Hook/Subtitle Polish                                                               | `[DONE]`   |
| TASK-022 | Phase v4.2   | 1-Click Product-to-Batch Factory: Multi-Angle Script Generator & Per-Video Voice Rotation                                                      | `[DONE]`   |
| TASK-023 | Phase v4.3   | Zero-Freeze Render Recovery, Resilient TTS Retry, Real-Time Subtitle Sync & Clean Sentence Factory                                             | `[DONE]`   |
| TASK-024 | Phase v4.3   | Repo-Embedded Cloud TTS Server v2.1, Silent Auto-Connect & Minimalist User UI                                                                  | `[DONE]`   |
| TASK-025 | Phase v4.4   | Broadcast A/B Deck Render Engine, Zero-Stutter Cutting, Clean Resource Teardown & Anti-Black-Screen Verification                               | `[DONE]`   |

---

## Phần A — 7 Core MVP

### `[DONE]` TASK-001 — Khởi tạo nền tảng dự án, CI & Git Hygiene

- **Đầu vào**: Yêu cầu stack React 19, TypeScript (`strict`), Ant Design 6, Vite 8, Vitest, chỉ dùng `npm`, chuẩn xuống dòng `LF` và bảo mật local-first.
- **Đầu ra**: Bộ cấu hình dự án hoàn chỉnh, khóa ranh giới phân lớp tự động qua ESLint, workflow CI chặn file media/`.env` và bộ tài liệu chuẩn (`AGENTS.md`, `docs/`).
- **File tác động**:
  - `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `eslint.config.js`
  - `.prettierrc`, `.gitattributes`, `.gitignore`, `.github/workflows/ci.yml`
  - `AGENTS.md`, `README.md`, `docs/SYSTEM-DESIGN.md`, `docs/DATA-CONTRACT.md`, `docs/SECURITY.md`, `docs/WORKFLOW.md`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Đủ 5 lệnh `format:check`, `lint` (`--max-warnings=0`), `typecheck`, `test`, `build` đều pass.
  - `preinstall` chặn `pnpm`/`yarn`/`bun`; `.gitignore` và CI chặn `*.mp4`, `*.mov`, `*.avi`, `*.mkv`, `*.webm`, `.env*`, `dist/`, `coverage/`.
  - Luật `no-restricted-imports` trong `eslint.config.js` chặn UI gọi trực tiếp `services/`, `adapters/`, `domain/validators.ts`.
- **Tối ưu bổ sung có thể làm sau**: Bổ sung pre-commit hook (`husky` + `lint-staged`) khi có nhiều thành viên cùng đóng góp.

---

### `[DONE]` TASK-002 — Thiết kế 4 hợp đồng `DATA-CONTRACT`, Validators & Fixtures chuẩn

- **Đầu vào**: Quy tắc "Dữ liệu chuẩn đầu gốc → Làm tay nền tảng → Chạy Batch tự động" và yêu cầu 4 hợp đồng `SourceAssetContract`, `BatchConfigContract`, `VideoScriptItem`, `RenderJobContract`.
- **Đầu ra**: Hệ thống kiểu TypeScript thuần, bộ hàm kiểm định runtime, khóa `ValidatedBatchManifest` (`deepFreeze` + `WeakSet`) và dữ liệu mẫu `fixtures.ts` chạy thử ngay sau cài đặt.
- **File tác động**:
  - `src/domain/contracts.ts`
  - `src/domain/validators.ts`
  - `src/domain/fixtures.ts`
  - `tests/domain/validators.test.ts`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Toàn bộ 4 hợp đồng được kiểm định rõ ràng cả lỗi chặn (`error`) và cảnh báo (`warning`).
  - Manifest ép kiểu giả (`as unknown as ValidatedBatchManifest`) bị `assertValidatedManifest()` ném `ContractViolationError`.
  - Độ phủ unit test tầng `domain/` đạt ≥ 80% lines/functions.
- **Tối ưu bổ sung có thể làm sau**: Hỗ trợ migration tự động khi nâng `CONTRACT_VERSION` lên phiên bản `2.0.0`.

---

### `[DONE]` TASK-003 — Inspection video nguồn cục bộ & màn hình `SourceSetupPage`

- **Đầu vào**: File video suộc gốc người dùng chọn trên máy hoặc nút "Dùng dữ liệu mẫu".
- **Đầu ra**: Bộ đọc metadata (`durationSec`, `width`, `height`, thumbnail JPEG) qua thẻ `<video>` ẩn không upload, kết hợp giao diện Ant Design 6 cho phép cấu hình số lượng, thời lượng, tỉ lệ khung hình, FPS và chiến lược cắt đoạn.
- **File tác động**:
  - `src/services/mediaInspector.ts`
  - `src/features/video-batch/state/useBatchStudioStore.ts`
  - `src/features/video-batch/components/SourcePreviewCard.tsx`
  - `src/features/video-batch/pages/SourceSetupPage.tsx`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Đọc chính xác `duration`, `videoWidth`, `videoHeight` kể cả file WebM từ `MediaRecorder` có `duration === Infinity`.
  - Giải phóng `URL.createObjectURL` trong `finally`, không rò rỉ bộ nhớ khi đổi file.
  - Chặn nút chuyển sang Bước 2 nếu `SourceAssetContract` hoặc `BatchConfigContract` còn lỗi.
- **Tối ưu bổ sung có thể làm sau**: Hiển thị waveform âm thanh đơn giản và chọn trực quan dải thời gian cắt ngay trên thanh seek.

---

### `[DONE]` TASK-004 — Import kịch bản hàng loạt từ CSV/Excel + tải file CSV mẫu

- **Đầu vào**: File `.csv` chuẩn UTF-8 (xuất từ Excel/Google Sheets, hỗ trợ dấu phẩy `,` hoặc chấm phẩy `;`, ký tự trích dẫn RFC-4180 và UTF-8 BOM) chứa danh sách kịch bản video.
- **Đầu ra**:
  - Bộ parser CSV thuần trong `src/domain/csvScriptParser.ts` (không phụ thuộc thư viện nặng) chuyển đổi dữ liệu CSV thành `VideoScriptItem[]` và bắt buộc kiểm định qua `validateVideoScriptList()`.
  - Nút **"Tải file CSV mẫu"** (kèm BOM UTF-8 mở chuẩn tiếng Việt trên Excel) và **"Import CSV kịch bản"** ngay trên `ScriptEditorPage.tsx`.
- **File tác động**:
  - `src/domain/csvScriptParser.ts`
  - `src/features/video-batch/state/useBatchStudioStore.ts`
  - `src/features/video-batch/pages/ScriptEditorPage.tsx`
  - `eslint.config.js` (chặn UI import trực tiếp `csvScriptParser`)
  - `tests/domain/csvScriptParser.test.ts`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Parse đúng tiếng Việt UTF-8 có BOM, chuỗi chứa dấu phẩy/xuống dòng trong ngoặc kép `"..."`, dấu ngoặc kép thoát `""`, xuống dòng CRLF/LF và phân tách `;` của Excel.
  - Mọi dòng import đều đi qua `validateVideoScriptList()`; nếu bất kỳ dòng nào vi phạm `DATA-CONTRACT` thì từ chối nạp và báo lỗi chi tiết kèm đường dẫn `scripts[i].*`.
  - File CSV mẫu tải về import ngược lại thành công 100% với 0 lỗi.
  - Có bộ unit test riêng trong `tests/domain/csvScriptParser.test.ts` vượt qua tất cả kịch bản hợp lệ và lỗi.

---

### `[DONE]` TASK-005 — Bật/tắt lưới Safe-Zone 9:16 (TikTok/Shopee) & kiểu nền chữ overlay

- **Đầu vào**: Yêu cầu chống che chữ bởi giao diện TikTok/Shopee Video (15% trên cùng, 25% dưới đáy, 15% mép phải) và đa dạng phong cách hiển thị phụ đề/hook trên video xuất.
- **Đầu ra**:
  - Cờ `showSafeZoneOverlay: boolean` trong `BatchConfigContract` và hằng số `SAFE_ZONE_9_16` (`topPct: 15`, `bottomPct: 25`, `rightPct: 15`).
  - Lưới **Safe-Zone 9:16** bật/tắt tức thì ngay trên màn hình xem trước (`SourcePreviewCard` và Modal xem trước ở `BatchRunnerPage`) mà không đốt lưới vào file video xuất.
  - Tùy chọn `backdropStyle` (`'solid-pill' | 'outline-shadow' | 'subtitle-bar'`) trong `OverlayStyle` của `VideoScriptItem`, có chọn trực tiếp ở `ScriptSlotForm`, đồng bộ kiểm định trong `validators.ts`, và vẽ đúng từng kiểu trên `<canvas>` ở `browserCanvasAdapter.ts`.
- **File tác động**:
  - `src/domain/contracts.ts`, `src/domain/validators.ts`, `src/domain/fixtures.ts`, `docs/DATA-CONTRACT.md`
  - `src/adapters/browserCanvasAdapter.ts`
  - `src/features/video-batch/components/SourcePreviewCard.tsx`, `src/features/video-batch/components/ScriptSlotForm.tsx`
  - `src/features/video-batch/pages/SourceSetupPage.tsx`, `src/features/video-batch/pages/BatchRunnerPage.tsx`
  - `tests/domain/validators.test.ts`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Bật/tắt lưới Safe-Zone 9:16 hiển thị chính xác 3 vùng cấm (15% trên, 25% dưới, 15% phải) và vùng an toàn trung tâm trên khung xem trước.
  - Cả 3 kiểu nền chữ `solid-pill`, `outline-shadow`, `subtitle-bar` được kiểm định trong `DATA-CONTRACT`, chọn được trong UI, áp dụng hàng loạt được cho tất cả slot và render chính xác trên `<canvas>`.
  - Giữ tương thích ngược với bản nháp `localStorage` cũ (tự điền giá trị mặc định cho trường mới).

---

### `[DONE]` TASK-006 — Hàng đợi `BatchQueueEngine` & `BrowserCanvasAdapter` cục bộ

- **Đầu vào**: `ValidatedBatchManifest` đã qua cổng kiểm định và `Blob` video suộc gốc cục bộ.
- **Đầu ra**: Engine hàng đợi lập lịch phân đoạn tất định (`sequential`, `evenly-spaced`, `random-seeded`), cập nhật tiến độ thời gian thực, huỷ qua `AbortSignal`, chạy lại job lỗi/huỷ và `BrowserCanvasAdapter` xuất `.webm`/`.mp4` (kèm fallback an toàn cho môi trường test jsdom/Node).
- **File tác động**:
  - `src/adapters/videoRenderAdapter.ts`, `src/adapters/browserCanvasAdapter.ts`
  - `src/services/batchQueueEngine.ts`
  - `src/features/video-batch/components/JobProgressTable.tsx`, `src/features/video-batch/pages/BatchRunnerPage.tsx`
  - `tests/services/batchQueueEngine.test.ts`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Hàng đợi từ chối manifest chưa qua kiểm định bằng `ContractViolationError`.
  - Hỗ trợ huỷ tức thì, tự retry lỗi tạm thời, và chạy lại riêng từng job lỗi hoặc tất cả job chưa hoàn tất.
  - `BrowserCanvasAdapter` hoạt động cả trên trình duyệt thật lẫn chế độ fallback jsdom/Node.
- **Tối ưu bổ sung có thể làm sau**: Tích hợp WebCodecs / FFmpeg.wasm như một adapter tuỳ chọn tốc độ nhanh hơn thời gian thực.

---

### `[DONE]` TASK-007 — Lưu trữ cục bộ (`localStorage` + `IndexedDB`) & `ExportHistoryPage`

- **Đầu vào**: Bản nháp phiên làm việc đang biên tập, kết quả các lô chạy batch và `Blob` video thành phẩm.
- **Đầu ra**: `storageService` tự lưu nháp và lịch sử vào `localStorage`, lưu video `Blob` nặng vào `IndexedDB` (có fallback in-memory), cùng màn hình `ExportHistoryPage` tải từng video, xem trước và xuất `batch-manifest.json`.
- **File tác động**:
  - `src/services/storageService.ts`
  - `src/features/video-batch/pages/ExportHistoryPage.tsx`
  - `src/shared/utils/formatters.ts`
  - `tests/services/batchQueueEngine.test.ts`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Reload trang vẫn khôi phục bản nháp cấu hình/kịch bản và danh sách lịch sử trong `localStorage`.
  - Tải lại được từng video thành phẩm, xuất đúng file `batch-manifest.json`, xoá từng mục hoặc dọn toàn bộ bộ nhớ trình duyệt.
- **Tối ưu bổ sung có thể làm sau**: Đóng gói tải 1 chạm toàn bộ lô thành 1 file `.zip` cục bộ bằng stream nhẹ.

---

## Phần B — 2 Task Nâng cao (Giai đoạn 2)

### `[DONE]` TASK-008 — AI sinh biến thể kịch bản / hook hàng loạt (BYOK)

- **Đầu vào**: Mô tả sản phẩm/chủ đề (tên sản phẩm, USP, tệp khách hàng, giọng điệu: _Bán hàng trực diện_ / _Review trải nghiệm_ / _Cảnh báo sai lầm_), số lượng biến thể, chế độ áp dụng (ghi đè toàn bộ / chỉ điền slot trống) và thông tin kết nối OpenAI-compatible BYOK (`baseUrl`, `model`, `apiKey` chỉ lưu tạm trong `sessionStorage`).
- **Đầu ra**: Adapter `src/adapters/scriptGeneratorAdapter.ts` gọi `/chat/completions` (`response_format: { type: 'json_object' }`) có hỗ trợ `AbortSignal`, tự kẹp thời gian cắt gọn trong `source.durationSec`, gán mặc định hợp lệ cho `overlay` (gồm `backdropStyle`), bắt buộc đi qua `validateVideoScriptList()`, cùng Modal BYOK và nút **"Xóa Key khỏi phiên"** tại `ScriptEditorPage.tsx`.
- **File tác động**:
  - `src/adapters/scriptGeneratorAdapter.ts`
  - `src/features/video-batch/state/useBatchStudioStore.ts`
  - `src/features/video-batch/pages/ScriptEditorPage.tsx`
  - `eslint.config.js` (cấm `app/`, `pages/`, `components/` import trực tiếp `scriptGeneratorAdapter.ts`)
  - `docs/SECURITY.md`
  - `tests/adapters/scriptGeneratorAdapter.test.ts`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - API Key chỉ lưu tạm trong `sessionStorage` (`AI_BYOK_SESSION_KEY`), tự mất khi đóng tab, có nút **"Xóa Key khỏi phiên"**, tuyệt đối không lưu vào `localStorage`, `.env`, bản nháp hay file export.
  - Hỗ trợ OpenAI, Gemini OpenAI-compatible, Groq và Ollama local; hỗ trợ hủy request qua `AbortSignal`.
  - Mọi kịch bản AI sinh ra đều đi qua `validateVideoScriptList()` và tự kẹp thời gian nằm gọn trong thời lượng video nguồn.
  - Có unit test mock `fetch` đầy đủ (JSON chuẩn, clamp thời gian, lỗi 401/429/500, hủy qua `AbortSignal`).

---

### `[DONE]` TASK-009 — Adapter giọng đọc AI TTS & khớp phụ đề theo mốc thời gian

- **Đầu vào**: `ValidatedBatchManifest`, lời thoại `VideoScriptItem.body`, cấu hình `voiceConfig` trong `BatchConfigContract` (`ttsModel`, `voice`, `speechRate`, `sourceAudioVolume`, `syncDurationToVoice`) và thông tin kết nối BYOK trong `sessionStorage` (`AI_BYOK_SESSION_KEY`).
- **Đầu ra**:
  - Adapter `src/adapters/ttsAdapter.ts` gọi chuẩn OpenAI-compatible `POST {baseUrl}/audio/speech` (`response_format: 'mp3'`), đo thời lượng âm thanh qua `AudioContext.decodeAudioData()`, hỗ trợ `AbortSignal` và fallback offline/Node/jsdom an toàn.
  - Adapter `src/adapters/aiVoiceCanvasAdapter.ts` hiện thực `VideoRenderAdapter` (`supportsTts: true`), đăng ký vào `AdapterRegistry` với nhãn `"AI Voiceover + Canvas Renderer"`, tự căn thời lượng & lặp đoạn suộc mượt (kẹp an toàn ≤ `source.durationSec`), chia mốc phụ đề động nối tiếp nhau theo `audioDurationSec` (tận dụng `buildOverlayTimeline` / `activeCues` và giữ đúng `backdropStyle`), và trộn audio AI (100%) + tiếng gốc video (`sourceAudioVolume`) qua `AudioContext` → `MediaStreamAudioDestinationNode`.
  - Cập nhật `BatchConfigContract.voiceConfig` (tương thích ngược với bản nháp `localStorage` cũ), khóa `ttsAdapter.ts` và `aiVoiceCanvasAdapter.ts` trong `eslint.config.js`, và bổ sung bảng tinh chỉnh nhanh trên `BatchRunnerPage.tsx`.
- **File tác động**:
  - `src/adapters/ttsAdapter.ts`
  - `src/adapters/aiVoiceCanvasAdapter.ts`
  - `src/adapters/browserCanvasAdapter.ts`
  - `src/domain/contracts.ts`, `src/domain/validators.ts`, `src/domain/fixtures.ts`, `docs/DATA-CONTRACT.md`
  - `eslint.config.js`
  - `src/features/video-batch/state/useBatchStudioStore.ts`, `src/features/video-batch/pages/BatchRunnerPage.tsx`
  - `tests/adapters/aiVoiceCanvasAdapter.test.ts`, `tests/domain/validators.test.ts`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Đăng ký adapter mới qua `AdapterRegistry` mà không sửa `BatchQueueEngine`, giữ tương thích ngược 100% với bản nháp `localStorage` cũ chưa có `voiceConfig`.
  - Phụ đề động chia đều mốc hiển thị nối tiếp nhau theo tổng `audioDurationSec`, thời lượng render kẹp an toàn ≤ `source.durationSec` và tự lặp mượt đoạn nguồn khi giọng đọc dài hơn đoạn cắt gốc.
  - Hỗ trợ huỷ tức thì qua `AbortSignal`, báo lỗi API TTS rõ ràng mà tuyệt đối không lộ API key, và vượt qua đủ 5 cổng chất lượng.

---

## Phần C — Mốc v2.0 (Core Pro Auto-Editor)

### `[DONE]` TASK-010 — Core Pro Auto-Editor (v2.0)

- **Đầu vào**: 01 video suộc gốc định dạng `.mp4`, cấu hình lô và kịch bản/thời lượng riêng (Phút/Giây + Nội dung) cho từng video.
- **Đầu ra**:
  - Khóa MP4-only ở hợp đồng nguồn, luồng nạp file và adapter; migrate bản nháp `1.0.0` sang thời lượng riêng và nội dung hợp nhất (`CONTRACT_VERSION = 2.0.0`).
  - `src/services/smartEditPlanner.ts` phân tích Hook/Thân bài/CTA, lập các shot theo vùng nguồn, hiệu ứng và bộ lọc tất định, khớp đúng thời lượng từng video kể cả khi đầu ra dài hơn nguồn.
  - `src/adapters/proEditorCanvasAdapter.ts` là adapter mặc định, dựng đa cảnh với chuyển cảnh, chuyển động, lọc màu, phụ đề và tiến độ theo shot; có fallback test và hủy qua `AbortSignal`.
  - `src/features/video-batch/pages/UnifiedStudioPage.tsx` gom nạp nguồn, cấu hình, nội dung, dựng và tiến độ trên một màn hình; lịch sử và AI/TTS nâng cao vẫn mở qua Drawer.
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - `smartEditPlanner` và `ProEditorCanvasAdapter` đều có unit test riêng (`tests/services/smartEditPlanner.test.ts`, `tests/adapters/proEditorCanvasAdapter.test.ts`).
  - UI không import trực tiếp planner/adapter (được khóa trong `eslint.config.js`).
  - Vượt qua đầy đủ 5 cổng `format:check`, `lint`, `typecheck`, `test`, `build`.

---

## Phần D — Phase v2.1 → v3.0 — Pro Auto-Editor & Deep Analysis

### `[DONE]` TASK-011 — Deep Source Video Analyzer

- **Đầu vào**: File video suộc gốc `.mp4` được người dùng chọn/kéo thả hoặc video MP4 mẫu cục bộ.
- **Đầu ra**:
  - Hợp đồng `SourceAnalysisContract` & `AnalyzedSceneContract` trong `src/domain/contracts.ts`, kiểm định trong `src/domain/validators.ts` và đặc tả trong `docs/DATA-CONTRACT.md`.
  - Pure service `src/services/sourceVideoAnalyzer.ts` lấy mẫu khung hình offscreen (`96×54`) phát hiện chuyển cảnh thật, chấm điểm độ sáng/độ nét/năng lượng chuyển động, phân tích đỉnh âm thanh (`audioPeakTimestampsSec`), báo tiến độ `%` realtime và hỗ trợ hủy qua `AbortSignal`.
  - Nâng cấp `src/services/smartEditPlanner.ts` ưu tiên `SourceAnalysisContract`: lọc bỏ cảnh `low-quality`, chọn cảnh Hook mở đầu từ `hook-candidate` / `action-highlight` không trùng nhau giữa `N` video và căn mốc cắt bám ranh giới cảnh thật & nhịp âm thanh.
  - Hiển thị tiến trình quét và tóm tắt phân tích ngay dưới video nguồn trên `UnifiedStudioPage.tsx`.
- **File tác động**:
  - `src/domain/contracts.ts`, `src/domain/validators.ts`, `docs/DATA-CONTRACT.md`
  - `src/services/sourceVideoAnalyzer.ts`, `src/services/smartEditPlanner.ts`
  - `src/features/video-batch/state/useBatchStudioStore.ts`, `src/features/video-batch/pages/UnifiedStudioPage.tsx`
  - `eslint.config.js`, `tests/services/sourceVideoAnalyzer.test.ts`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Phát hiện chính xác ranh giới chuyển cảnh thật, phân loại và lọc bỏ cảnh tối/mờ `low-quality`.
  - Chọn cảnh mở đầu Highlight không trùng lặp cho 5–10 video trong batch và căn mốc cắt trong ranh giới cảnh thật.
  - Khóa `sourceVideoAnalyzer.ts` trong `eslint.config.js` để tầng UI không import trực tiếp.

---

### `[DONE]` TASK-012 — Bottom-Locked CapCut Subtitle Engine

- **Đầu vào**: `OverlayStyle` của từng `VideoScriptItem` và cấu hình vị trí phụ đề từ `UnifiedStudioPage.tsx`.
- **Đầu ra**:
  - Mở rộng `OverlayStyle` (tương thích ngược hoàn toàn với bản nháp `localStorage` cũ): khóa mặc định `position: 'bottom'` & `subtitlePosition: 'bottom'`, bổ sung `bottomMarginPct` (`4%–28%`, mặc định `8%`), `karaokeHighlight` (mặc định `true`) và `highlightColor` (mặc định `'#FFE033'`).
  - Nâng cấp trình vẽ chữ trong `src/adapters/proEditorCanvasAdapter.ts` và đồng bộ helper ở `src/adapters/browserCanvasAdapter.ts`: tự ngắt phụ đề ngắn (4–8 từ, tối đa 2 dòng), neo đáy lên (`textBaseline = 'bottom'`) tại `canvasHeight * (1 - bottomMarginPct / 100)`, hiệu ứng Karaoke highlight từng từ kèm pop-in `1.06x`, viền đen/đổ bóng sắc nét; Hook tiêu đề chỉ hiển thị 2.5 giây đầu rồi trả không gian sạch cho sản phẩm.
  - Cụm điều khiển **"Vị trí phụ đề (Dưới cùng)"** trên `UnifiedStudioPage.tsx` gồm slider `Cách đáy (%)`, nút preset _Sát đáy (8%)_ / _Né thanh TikTok/Shopee (22%)_, công tắc Karaoke từng từ và xem trước vị trí chữ trực tiếp trên khung video nguồn.
- **File tác động**:
  - `src/domain/contracts.ts`, `src/domain/validators.ts`, `src/domain/fixtures.ts`, `docs/DATA-CONTRACT.md`
  - `src/adapters/browserCanvasAdapter.ts`, `src/adapters/proEditorCanvasAdapter.ts`
  - `src/features/video-batch/state/useBatchStudioStore.ts`, `src/features/video-batch/pages/UnifiedStudioPage.tsx`
  - `tests/adapters/proEditorCanvasAdapter.test.ts`, `tests/domain/validators.test.ts`
- **Tiêu chí nghiệm thu (Acceptance Criteria)**:
  - Phụ đề nội dung luôn neo ở phần dưới cùng theo đúng `bottomMarginPct`, tối đa 2 dòng và không che sản phẩm ở giữa khung hình.
  - Karaoke highlight đổi màu & phóng nhẹ đúng từ đang phát; giữ tương thích ngược 100% với draft `localStorage` cũ.

---

### `[DONE]` TASK-013 — Cinema Color Grading, Speed Ramp & Whip FX

- **Đầu vào**: `BatchConfigContract.colorGradePreset`, `enableSpeedRamp`, `SourceAnalysisContract` từ `TASK-011` và kế hoạch dựng `VideoEditPlanContract`.
- **Đầu ra**:
  - Mở rộng `BatchConfigContract` (`colorGradePreset`, `enableSpeedRamp`) và `SceneShotContract` (`playbackRate` trong `0.75–1.4`, 3 chuyển cảnh pro `whip-pan`, `zoom-blur`, `light-leak`) trong `src/domain/contracts.ts`, `validators.ts`, `fixtures.ts`, `docs/DATA-CONTRACT.md` (tương thích ngược bản nháp cũ).
  - Nâng cấp `src/services/smartEditPlanner.ts`: gán tốc độ theo `roleTag` (`0.85x` cho `detail-closeup`, `1.2x`–`1.25x` cho `b-roll`, `1.0x` cho `hook-candidate`/`action-highlight`), xoay vòng 4 preset màu Cinema (`clean-bright`, `warm-luxury`, `viral-contrast`, `film-matte`) và 3 hiệu ứng chuyển cảnh mới giữa `N` video.
  - Nâng cấp `src/adapters/proEditorCanvasAdapter.ts`: áp dụng `video.playbackRate` theo từng shot khớp đúng `targetDurationSec` và vẽ 3 chuyển cảnh `whip-pan` (motion blur ngang), `zoom-blur` (mờ phóng tỏa tâm), `light-leak` (vệt sáng cam/vàng ấm) trong `0.35s`.
  - Bổ sung chọn `Tone màu Cinema` và công tắc `Speed Ramp tự động` trên `UnifiedStudioPage.tsx`.

---

### `[DONE]` TASK-014 — Nhạc nền (BGM) & Auto-Ducking Audio Mastering

- **Đầu vào**: File nhạc nền cục bộ `.mp3`/`.wav`, `BatchConfigContract.bgmConfig` (`enabled`, `fileName`, `baseVolume`, `duckedVolume`, `fadeOutSec`), giọng đọc TTS (nếu có) và năng lượng âm thanh từ `SourceAnalysisContract`.
- **Đầu ra**:
  - Tạo pure/browser service `src/services/audioMasteringService.ts` (bị khóa cấm tầng UI import trực tiếp trong `eslint.config.js`): giải mã `.mp3`/`.wav` qua `AudioContext.decodeAudioData()` (có fallback an toàn trên Node/jsdom), tự động lặp mượt nhạc nền khi video dài hơn nhạc (`computeBgmLoopSegments`), lập lịch Auto-Ducking 0.25s + fade-out tuyến tính cuối video (`detectSpeechDuckingWindows`, `buildBgmGainSchedule`) và dựng mạch trộn `DynamicsCompressorNode` (`createMasteringAudioGraph`).
  - Lưu tạm file nhạc nền trong bộ nhớ phiên/IndexedDB qua `storageService.ts` (không commit media lên Git), truyền xuống `BatchQueueEngine` → `ProEditorCanvasAdapter`, kèm giao diện kéo thả nhạc nền & chỉnh `Âm lượng nhạc nền`, `Mức hạ khi có lời (Ducking)`, `Fade-out cuối video` trên `UnifiedStudioPage.tsx`.
  - Unit test đầy đủ trong `tests/services/audioMasteringService.test.ts` và mở rộng `tests/services/smartEditPlanner.test.ts`, `tests/adapters/proEditorCanvasAdapter.test.ts`.

---

### `[DONE]` TASK-015 — Brand Kit Watermark, CTA End-Card & Visual Shot Timeline

- **Đầu vào**: `BatchConfigContract.brandKit` (Logo PNG/WebP lưu tạm trong IndexedDB, vị trí/độ mờ/kích thước, CTA End-Card) và `VideoEditPlanContract[]`.
- **Đầu ra**:
  - Mở rộng `BrandKitContract` trong `src/domain/contracts.ts`, `validators.ts`, `fixtures.ts`, `docs/DATA-CONTRACT.md` (tương thích ngược bản nháp cũ) và lưu file ảnh logo trong IndexedDB qua `storageService.ts` (không đẩy base64 nặng vào `localStorage`).
  - Nâng cấp `src/adapters/proEditorCanvasAdapter.ts`: đóng dấu Watermark Logo sắc nét tự né Safe-Zone 9:16 trên mọi khung hình (`computeWatermarkRect`, `drawWatermarkLogo`) và dựng cảnh kết CTA End-Card mờ tối sang trọng trong `endCardDurationSec` giây cuối (`drawCtaEndCard`).
  - Bổ sung `reshuffleSingleVideoPlan()` trong `src/services/smartEditPlanner.ts`, thanh **Visual Shot Timeline** mã hóa màu theo `roleTag` kèm tooltip chi tiết và nút **"Đổi tổ hợp cảnh"** 1 chạm trên từng card video ở `UnifiedStudioPage.tsx`.

---

### `[DONE]` TASK-016 — Production Turbo (Batch ZIP Export, Screen Wake Lock & WebCodecs)

- **Đầu vào**: Các video hoàn tất trong phiên hoặc lịch sử `ExportHistoryPage`, hàng đợi `BatchQueueEngine` và năng lực `WebCodecs` của trình duyệt.
- **Đầu ra**:
  - Tạo bộ đóng gói PKZIP thuần TypeScript (`src/services/zipExportService.ts`, Store mode / method 0 + IEEE CRC32, không cần thư viện nặng, không re-encode) gom toàn bộ video hoàn tất + `batch-manifest.json` thành `batch-videos-YYYYMMDD-HHmm.zip`, gắn nút **"Tải toàn bộ lô (.ZIP)"** trên cả `UnifiedStudioPage.tsx` và `ExportHistoryPage.tsx`.
  - Tạo `src/services/wakeLockService.ts`: tự động giữ sáng màn hình (`navigator.wakeLock.request('screen')`) trong `BatchQueueEngine.run()` và giải phóng sạch ở `finally`, kèm cảnh báo nhẹ khi chuyển tab qua `document.visibilitychange`.
  - Tạo `src/adapters/webCodecsAdapter.ts` (`WebCodecsTurboAdapter`, đăng ký nhãn `"WebCodecs Turbo Renderer (Experimental)"` kèm `isWebCodecsSupported()` và fallback liền mạch sang `ProEditorCanvasAdapter`).
  - Khóa `zipExportService.ts`, `wakeLockService.ts` và `webCodecsAdapter.ts` trong `eslint.config.js`; hoàn tất 16/16 task mốc `v3.0.0`.

---

## Phần E — Phase v3.1 — Multi-Source Montage

### `[DONE]` TASK-017 — Multi-Source MP4 Pool & Cross-Video Smart Montage

- **Đầu vào**: 1 đến tối đa 20 file video nguồn `.mp4` kéo thả cùng lúc (hoặc bổ sung từng đợt) và chiến lược trộn nguồn `multiSourceStrategy` (`cross-mix-all` / `balanced-rotation` / `per-video-focus`).
- **Đầu ra**:
  - Mở rộng `DATA-CONTRACT` (`src/domain/contracts.ts`, `validators.ts`, `fixtures.ts`, `docs/DATA-CONTRACT.md`): bổ sung `sourceAssets`, `sourceAnalyses`, `sourceAssetId` trên `AnalyzedSceneContract` & `SceneShotContract`, `multiSourceStrategy` trên `BatchConfigContract` và `validateSourceAssetList()` cưỡng chế `.mp4` kèm báo lỗi tên file sai định dạng.
  - Lưu trữ nhiều Blob video nguồn trong IndexedDB qua `storageService.ts` (`saveSourceBlobById`, `getSourceBlobById`, `deleteSourceBlobById`, `clearAllSourceBlobs`), nạp & phân tích **tuần tự từng file** chống tràn RAM và chống nạp trùng theo `(fileName + fileSize)` trong `useBatchStudioStore.ts`.
  - Nâng cấp `smartEditPlanner.ts` (`buildUniqueEditPlans` & `reshuffleSingleVideoPlan`) gộp kho cảnh đạt chất lượng từ mọi `.mp4`, hỗ trợ 3 chiến lược trộn nguồn (mặc định `cross-mix-all` tránh 2 shot liền nhau từ cùng một file khi kho có ≥ 2 video), giữ Speed Ramp theo `roleTag` và không trùng cảnh mở đầu giữa `N` video.
  - Nâng cấp `proEditorCanvasAdapter.ts` (và đồng bộ `videoRenderAdapter.ts`, `batchQueueEngine.ts`, `webCodecsAdapter.ts`) quản lý bản đồ `<video>` theo `sourceAssetId`, chuyển cảnh mượt xuyên suốt giữa các file `.mp4` khác nhau, khóa âm thanh chỉ phát đúng nguồn đang chạy (`switchActiveSourceAudio`, tránh chồng tiếng) và giải phóng sạch toàn bộ `ObjectURL` / `<video>` trong `finally`.
  - Nâng cấp `UnifiedStudioPage.tsx`: `Upload.Dragger` hỗ trợ kéo thả nhiều `.mp4`, hiển thị **Kho video suộc MP4** (tổng số file, tổng thời lượng, thumbnail, cảnh Highlight, nút xóa từng clip / xóa toàn bộ kho, chọn chiến lược trộn nguồn) và hiển thị tên/số thứ tự file `.mp4` nguồn ngay trên tooltip **Visual Shot Timeline**.
  - Unit test đầy đủ cho kiểm định đa file `.mp4`, lập lịch trộn chéo đa nguồn & reshuffle, và render/cô lập âm thanh đa nguồn; đạt đủ 5 cổng chất lượng (17/17 task — mốc `v3.1.0`).

---

### `[DONE]` TASK-018 — Seamless Local Vietnamese TTS & Inline Voice Control (Phase v3.1.2)

- **Đầu vào**: Nhu cầu sử dụng server giọng đọc tiếng Việt cục bộ (`http://127.0.0.1:5050/v1`, 6 giọng Hoài My / Nam Minh) hoàn toàn miễn phí không bao giờ vướng lỗi thiếu API Key BYOK, đồng thời vẫn hỗ trợ Cloud API (BYOK) và cấu hình trực tiếp ngay tại Mục 3.
- **Đầu ra**:
  - Mở rộng `VoiceConfigContract` trong `src/domain/contracts.ts`, `validators.ts` và `docs/DATA-CONTRACT.md`: bổ sung `providerMode` (`'local-free' | 'byok-cloud'`, mặc định `'local-free'`), `localBaseUrl` (mặc định `'http://127.0.0.1:5050/v1'`), `cloudBaseUrl` (mặc định `'https://api.openai.com/v1'`) và bổ sung đủ 6 giọng (`nova`, `shimmer`, `alloy`, `onyx`, `echo`, `fable`), tương thích ngược 100% với bản nháp `localStorage` cũ.
  - Chuẩn hóa `src/adapters/ttsAdapter.ts` (đồng bộ `aiVoiceCanvasAdapter.ts` & `proEditorCanvasAdapter.ts`): thêm `isLocalhostUrl()` (`localhost`, `127.0.0.1`, `[::1]`), `normalizeTtsBaseUrl()` (tự cắt `/` thừa và thêm `/v1` nếu thiếu), `checkLocalTtsHealth()` (`GET` tới origin với timeout `2500ms`), `loadTtsSettings()` / `saveTtsSettings()` lưu bền vững cấu hình không nhạy cảm vào `localStorage` (tuyệt đối chỉ lưu `apiKey` ở `sessionStorage`), bỏ qua kiểm tra BYOK khi dùng `local-free` / localhost và trả thông báo tiếng Việt hướng dẫn kiểm tra cửa sổ PowerShell chạy `uvicorn` khi mất kết nối local.
  - Nâng cấp `useBatchStudioStore.ts`, `UnifiedStudioPage.tsx` (Mục 3) và `BatchRunnerPage.tsx` (Drawer Nâng cao): khung cấu hình giọng đọc trực tiếp dưới công tắc **Giọng đọc AI TTS** gồm Segmented chọn `Server Local (6 giọng Việt miễn phí)` / `Cloud API (BYOK)`, thẻ trạng thái kết nối realtime + nút **Kiểm tra lại**, ô chỉnh nhanh URL & `Input.Password` lưu thẳng vào `sessionStorage`, dropdown đủ 6 giọng Việt kèm thanh tốc độ đọc; đồng bộ 100% nguồn cấu hình giữa **Nghe thử giọng (3s)**, **Bắt đầu dựng & xuất video** và Drawer Nâng cao.
  - Bổ sung đầy đủ unit test trong `tests/adapters/aiVoiceCanvasAdapter.test.ts` (local-free không cần `sessionStorage`, chuẩn hóa URL `/v1`, chặn BYOK trống key trước `fetch`, `checkLocalTtsHealth` ok/timeout/offline, đồng bộ `previewTtsVoice` & `BatchQueueEngine`); vượt qua đủ 5 cổng chất lượng (18/18 task — mốc `v3.1.2`).

---

### `[DONE]` TASK-019 — Audio Track Muxing & Opus Codec Guarantee (Phase v3.1.3)

- **Đầu vào**: Lỗi video xuất ra mất tiếng (biểu tượng loa mờ trên trình phát) dù AI TTS tổng hợp thành công.
- **Đầu ra**:
  - Sửa `ProEditorCanvasAdapter` (và đồng bộ `AiVoiceCanvasAdapter`, `WebCodecsTurboAdapter`, `audioMasteringService`, `browserCanvasAdapter`): tạo `combinedStream = new MediaStream([...videoTracks, ...audioTracks])` truyền trực tiếp vào `MediaRecorder`, ép chọn codec có âm thanh (`video/webm;codecs=vp9,opus` → `vp8,opus` → `video/webm`), gọi `audioContext.resume()` khi `suspended`, phát `masteringGraph.start(audioContext.currentTime + 0.05)` sau `mediaRecorder.start(250)`, khóa `ttsPlaybackRate = 1` và tách biệt `ttsGain` khỏi `switchActiveSourceAudio`.
  - Bổ sung unit test xác nhận mạch audio trong `tests/adapters/proEditorCanvasAdapter.test.ts`.

---

## Phần F — Phase v4.0 — Content-Aware Cinema Engine

### `[DONE]` TASK-020 — Content-Aware Cinema Engine: Deep Scene Quality, Script-Matched Zero-Repeat Montage & Zero-Stutter Render Pipeline

- **Đầu vào**: Kho video suộc `.mp4` và kịch bản tiếng Việt cần cắt ghép khớp nội dung từng câu, không lặp cảnh và dựng mượt không khựng frame 100% trên trình duyệt.
- **Đầu ra**:
  - **Hợp đồng dữ liệu (`src/domain/contracts.ts`, `validators.ts`, `docs/DATA-CONTRACT.md`)**: Bổ sung `NarrativeBeatIntent`, `ScriptBeatContract`, các chỉ số chất lượng chuyên sâu (`exposureScore`, `stabilityScore`, `visualSignature`, `bestForIntents`) trên `AnalyzedSceneContract`, và metadata khớp nhịp (`matchedBeatIndex`, `matchedBeatText`, `matchedIntent`, `qualityScore`, `selectionReason`) trên `SceneShotContract` (tương thích ngược 100%).
  - **Deep Source Analyzer (`src/services/sourceVideoAnalyzer.ts`)**: Lấy mẫu mật độ cao `0.5s`–`0.75s` (giới hạn an toàn 140 mẫu cho video dài), chia các cảnh dài thành **Moment Window** `2.5s`–`4.5s` (tránh `0.2s` mép chuyển cảnh nhòe), chấm điểm độ nét toàn khung/trung tâm, phơi sáng, độ ổn định, vector chữ ký thị giác 4×3 (12 phần tử) và gắn nhãn `bestForIntents`.
  - **Script Beat Analyzer (`src/services/scriptBeatAnalyzer.ts`)**: Pure service mới tách kịch bản tiếng Việt thành các nhịp `2.2s`–`5.5s` tỷ lệ thuận âm tiết + dấu câu khớp `totalDurationSec`, tự phân loại 5 ý định hình ảnh kèm `matchedKeywords` (khóa cấm UI import trực tiếp trong `eslint.config.js`).
  - **Content-Aware Zero-Repeat Director (`src/services/smartEditPlanner.ts`)**: Chấm điểm chọn cảnh theo `intentScore + qualityScore + visualDiversityBonus`, khóa chống lặp tuyệt đối (`gap >= 1.5s`, độ tương đồng `visualSignature <= 0.92` trong 3 shot gần nhất, `globalUsageMap` chống lặp chéo giữa các video và bắt buộc mở đầu Hook khác nhau), nhịp tốc độ Cinema Pacing (`hook-impact` `1.0x–1.05x`, `product-closeup` `0.9x–0.95x`, `action-demo` `1.05x–1.15x`, `cta-closing` `0.95x`).
  - **Zero-Stutter Render Pipeline (`src/adapters/proEditorCanvasAdapter.ts`)**: Đệm kép Pre-Seek Lookahead (`<= 0.9s` trước khi chuyển cảnh), chuyển cảnh sống giữa 2 luồng video đang chạy (`0.32s`), Frame-Safety Guard (`lastGoodFrameCanvas`) chống nháy đen, đồng bộ thời gian bám `AudioContext`, chuyển động Ken Burns mượt `easeInOutCubic` không làm tròn tọa độ (chống rung 1px), và tối ưu GPU dùng canvas 1/4 tỉ lệ cho `whip-pan` / `zoom-blur`.
  - **Director Timeline (`src/features/video-batch/pages/UnifiedStudioPage.tsx`)**: Tooltip chi tiết từng shot (nguồn, mốc cắt `mm:ss.s`, tốc độ, nhãn ý định, câu kịch bản khớp, điểm chất lượng & lý do chọn cảnh) cùng badge tổng hợp `Khớp X nhịp kịch bản • 0% lặp cảnh • Điểm cảnh TB`.
  - **Kiểm thử đầy đủ**: Thêm `tests/services/scriptBeatAnalyzer.test.ts` và mở rộng `tests/services/smartEditPlanner.test.ts`, `tests/adapters/proEditorCanvasAdapter.test.ts`; vượt qua đủ 5 cổng chất lượng (20/20 task — mốc `v4.0.0`).

---

### `[DONE]` TASK-021 — Precision TTS Word-Timing Sync, Clean Audio Mix & Broadcast Hook/Subtitle Polish (Phase v4.1)

- **Đầu vào**: Nhu cầu đồng bộ phụ đề Karaoke từng từ theo mốc thời gian thật từ Local TTS Server v2 (`/v1/audio/speech-with-timings`), tắt mặc định tiếng gốc suộc MP4 khi dùng AI Voice để không lẫn nhạc nền từng clip, chống rớt chữ lẻ trên phụ đề 2 dòng và bố cục Hook/phụ đề chuẩn an toàn TikTok/Reels.
- **Đầu ra**:
  - **Hợp đồng & mặc định âm thanh sạch (`src/domain/contracts.ts`, `docs/DATA-CONTRACT.md`, `BatchRunnerPage.tsx`)**: Thêm `TtsWordTimingContract` (`{ text, startSec, endSec }`), đổi mặc định `DEFAULT_VOICE_CONFIG.sourceAudioVolume` về **`0`** (0% tiếng gốc khi bật AI Voice, vẫn cho phép kéo slider lên) và đặt mặc định `DEFAULT_OVERLAY_STYLE.bottomMarginPct = 22` (neo phụ đề tại ~78% chiều cao khung hình — vùng an toàn TikTok/Reels).
  - **Local Server v2 Word Timings & Display-Text Alignment (`src/adapters/ttsAdapter.ts`)**: Ưu tiên gọi `POST {baseUrl}/audio/speech-with-timings` cho local/localhost để giải mã `audioBase64` + `timings`, tự động fallback mượt sang `POST {baseUrl}/audio/speech` nếu server cũ trả `404`, và ánh xạ mốc thời gian thật về đúng chữ gốc đẹp (`Flyco`, `3D`, `IPX7`) qua `alignWordTimingsToOriginalScript()`.
  - **Phụ đề Karaoke cân dòng & Hook chuẩn Broadcast (`src/adapters/browserCanvasAdapter.ts`, `src/adapters/proEditorCanvasAdapter.ts`)**: Thêm `balanceSubtitleLines()` chia 2 dòng cân đối tuyệt đối không rớt 1 từ lẻ, `buildWordTimedSubtitleGroups()` gom cụm 4–7 từ theo `startSec`/`endSec` thật từ `wordTimings`, `drawWordTimedKaraokeSubtitle()` hiển thị chính xác từng từ đang đọc; tinh chỉnh Hook `0s–2.8s` lên vùng 1/3 trên (`~17.5%` chiều cao khung hình), tối đa 2 dòng cân đối, bo góc mềm với hiệu ứng `easeInOutCubic`.
  - **Kiểm thử & 5 cổng chất lượng**: Bổ sung unit test cho `/audio/speech-with-timings` + fallback `404` + Display-Text Alignment, `sourceAudioVolume === 0`, thuật toán cân dòng không rớt từ lẻ và Hook/Karaoke trong `tests/adapters/aiVoiceCanvasAdapter.test.ts` & `tests/adapters/proEditorCanvasAdapter.test.ts` (21/21 task — mốc `v4.1.0`).

---

### `[DONE]` TASK-022 — 1-Click Product-to-Batch Factory: Multi-Angle Script Generator & Per-Video Voice Rotation (Phase v4.2)

- **Đầu vào**: 01 `ProductBriefContract` (tên sản phẩm, khách hàng mục tiêu, 3 USP cốt lõi, ưu đãi/CTA, phong cách lời thoại, công tắc xoay vòng giọng, danh sách góc bán hàng) và kho video MP4 gốc.
- **Đầu ra**:
  - **Hợp đồng dữ liệu (`src/domain/contracts.ts`, `validators.ts`, `formatters.ts`, `docs/DATA-CONTRACT.md`)**: Bổ sung `MARKETING_ANGLES` (6 góc: `pain-point`, `honest-review`, `comparison`, `gift-lifestyle`, `flash-sale-fomo`, `feature-deep-dive`), `ProductBriefContract`, `validateProductBrief()`, nhãn tiếng Việt `MARKETING_ANGLE_LABELS` và mở rộng tương thích ngược `VideoScriptItem` với `marketingAngle?`, `voiceOverride?`.
  - **Pure Service (`src/services/productBatchFactoryService.ts`)**: Khóa cấm tầng UI import trực tiếp trong `eslint.config.js`; triển khai `buildProductBatchScripts()` xoay vòng 6 góc bán hàng với **0% trùng câu Hook mở đầu**, bố cục đủ 5 nhịp khớp trực tiếp `scriptBeatAnalyzer.ts`, tự cân độ dài chuẩn cho `15s` (~38–48 từ) / `30s` (~78–95 từ) / `45s` (~115–135 từ), tự xoay vòng 6 giọng Nam/Nữ (`onyx`, `nova`, `echo`, `shimmer`, `fable`, `alloy`) không trùng liền kề, kèm bộ mẫu sẵn `getSampleProductBrief()` (Máy cạo râu Flyco 3D IPX7) và `enrichBatchScriptsWithByokLlm()` fallback êm về cục bộ.
  - **Giọng đọc riêng từng video (`src/adapters/proEditorCanvasAdapter.ts`, `aiVoiceCanvasAdapter.ts`, `webCodecsAdapter.ts`)**: Ưu tiên `const effectiveVoice = slot.voiceOverride ?? voiceConfig.voice`, giữ nguyên 100% mạch trộn âm thanh và `wordTimings` Karaoke của `TASK-019`/`TASK-021`.
  - **Store & Giao diện Nhà máy 1 chạm (`useBatchStudioStore.ts`, `UnifiedStudioPage.tsx`)**: Lưu bền vững `productBrief` trong `localStorage`, thêm các action `updateProductBrief`, `fillSampleProductBrief`, `generateBatchFromProductBrief`, `oneClickProduceBatch`, `updateScriptVoiceOverride`, bổ sung bảng thu gọn **"Nhà máy kịch bản & dựng hàng loạt (1-Click Factory)"** cùng Tag góc bán hàng và dropdown chọn giọng riêng trên từng card video.
  - **Kiểm thử & 5 cổng chất lượng**: Tạo `tests/services/productBatchFactoryService.test.ts` và mở rộng `tests/adapters/proEditorCanvasAdapter.test.ts` xác nhận `voiceOverride` gửi đúng giọng tới `ttsAdapter`; vượt qua đủ 5 cổng chất lượng (22/22 task — mốc `v4.2.0`).

---

### `[DONE]` TASK-023 — Zero-Freeze Render Recovery, Resilient TTS Retry, Real-Time Subtitle Sync & Clean Sentence Factory (Phase v4.2.1)

- **Đầu vào**: 4 lỗi thực tế phát hiện khi test 1-Click Factory trên trình duyệt (cắt cụt câu giữa `productName`/USP, lỗi tạm thời `HTTP 500` / edge-tts 1006, trượt phụ đề khi phiên âm `Flyco`/`IPX7`, và đứng hình/lệch tiến độ `%` khi cắt quá nhiều cảnh trên video 30s).
- **Đầu ra**:
  - **Clean Sentence Factory (`src/services/productBatchFactoryService.ts`)**: Loại bỏ hoàn toàn cắt ngang số từ trên `productName`, USP và CTA; giữ trọn vẹn câu hoàn chỉnh kết thúc bằng dấu câu (`.`, `!`, `?`) và cân độ dài theo từng mốc `15s` / `30s` / `45s` bằng cách chọn số lượng USP & câu trải nghiệm trọn vẹn.
  - **Resilient TTS Retry & Sentence-Scoped Alignment (`src/adapters/ttsAdapter.ts`)**: Tự động retry tối đa 2 lần (backoff `500ms`, `1200ms`, có thể override `retryDelayMs: 0` trong unit test) cho lỗi tạm thời (`HTTP 429/500/502/503/504`, lỗi mạng `TypeError`), tuyệt đối không retry `400/401/403/404`; nâng cấp `alignWordTimingsToOriginalScript()` ánh xạ **theo từng câu** (bám ranh giới câu & khoảng nghỉ) chống trượt các câu sau khi gặp `Flyco`/`3D`/`IPX7`, và thêm `calibrateWordTimingsToAudioDuration()` khớp sát `AudioBuffer.duration` thực tế.
  - **Smooth Cinema Pacing, Timeline Sync & Zero-Freeze Stall Recovery (`src/services/smartEditPlanner.ts`, `src/adapters/proEditorCanvasAdapter.ts`)**: Giữ mật độ cảnh mượt cho video `30s` ở mức **6–8 cảnh** (`3.0s–4.5s`/cảnh, tổng thời lượng khớp `< 0.01s`); thêm `normalizeShotsToDuration()` đồng bộ `effectiveDurationSec` với độ dài TTS thực tế để `%` và `cảnh k/N` không bao giờ lệch; cấp 2 kênh `<video>` A/B độc lập cho mọi nguồn xuất hiện > 1 lần; thêm `ensureVideoPlaybackProgress()` tự gọi `play()` khi `paused/ended` và kéo `currentTime` khi drift > `0.45s`, kèm giới hạn chờ sẵn sàng `<= 250ms`.
  - **Real-Time Karaoke Subtitle Sync (`src/adapters/browserCanvasAdapter.ts`, `src/adapters/proEditorCanvasAdapter.ts`)**: Khóa đồng hồ phụ đề vào đúng `ttsElapsedSec = Math.max(0, audioContext.currentTime - ttsStartAudioTime)` và thu gọn cụm Karaoke mặc định về **3–5 từ/cụm** để chữ chạy nhạy, bám sát tốc độ đọc tiếng Việt.
  - **Kiểm thử & 5 cổng chất lượng**: Bổ sung unit test trong `tests/services/productBatchFactoryService.test.ts`, `tests/adapters/aiVoiceCanvasAdapter.test.ts`, `tests/services/smartEditPlanner.test.ts` và `tests/adapters/proEditorCanvasAdapter.test.ts`; vượt qua đủ 5 cổng chất lượng.

---

### `[DONE]` TASK-024 — Repo-Embedded Cloud TTS Server v2.1, Silent Auto-Connect & Minimalist User UI (Phase v4.3)

- **Đầu vào**: Nhu cầu đóng gói sẵn máy chủ TTS tiếng Việt v2.1 ngay trong repo GitHub để deploy 1 chạm lên Render / Hugging Face Spaces, tự kết nối ngầm không cần API key hay cấu hình thủ công trên GitHub Pages, và tối giản tối đa giao diện Mục 3 cho người dùng phổ thông.
- **Đầu ra**:
  - **Repo-Embedded TTS Server v2.1 (`tts-server/`, `render.yaml`, `.prettierignore`)**: Đóng gói sẵn `tts_server.py` (FastAPI v2.1, CORS + Private Network Access, 6 giọng Hoài My / Nam Minh, `PRONUNCIATION_MAP` phiên âm chuẩn tiếng Việt, `asyncio.Lock()` + 4 lần retry bỏ `pitch` chống lỗi Edge-TTS `1006`, hỗ trợ `GET /`, `POST /v1/audio/speech`, `POST /v1/audio/speech-with-timings`), `requirements.txt`, `Dockerfile`, `render.yaml` Blueprint 1 chạm và `tts-server/README.md`.
  - **Zero-Config Endpoint & Silent Auto-Connect (`src/domain/ttsConfig.ts`, `src/adapters/ttsAdapter.ts`, `.github/workflows/deploy-pages.yml`)**: Đọc biến công khai `VITE_PUBLIC_TTS_BASE_URL` (tuyệt đối không tạo/commit `.env`), truyền biến vào workflow deploy GitHub Pages, hỗ trợ chế độ không cần API Key cho cả server Cloud công khai của dự án lẫn `localhost/127.0.0.1`, và triển khai `autoConnectAndWakeTtsServer()` tự đánh thức ngầm và tự failover linh hoạt giữa Cloud HTTPS và `127.0.0.1:5050`.
  - **Minimalist User UI (`useBatchStudioStore.ts`, `UnifiedStudioPage.tsx`)**: Tự động gọi ngầm `autoWakeTtsServer()` ngay khi mở studio; Mục 3 mặc định chỉ hiển thị trạng thái gọn (`Giọng AI sẵn sàng` / `Đang kết nối máy chủ giọng AI…`), dropdown 6 giọng Việt, thanh tốc độ đọc (`0.85x–1.5x`) và nút **Nghe thử giọng (3s)**, giấu toàn bộ thông số kỹ thuật vào nút thu gọn **`Cài đặt máy chủ / API riêng ▾`**.
  - **Kiểm thử & 5 cổng chất lượng**: Bổ sung unit test cho `resolveDefaultTtsEndpoint()`, `isProjectPublicTtsUrl()` và failover 2 chiều của `autoConnectAndWakeTtsServer()` trong `tests/adapters/aiVoiceCanvasAdapter.test.ts`; vượt qua đủ 5 cổng chất lượng (24/24 task — mốc `v4.3.0`).

---

### `[DONE]` TASK-025 — Broadcast A/B Deck Render Engine, Zero-Stutter Cutting, Clean Resource Teardown & Anti-Black-Screen Verification (Phase v4.4)

- **Đầu vào**: Lỗi thực tế khi dựng lô nhiều video liên tiếp trên Chrome/Edge với Cloud TTS (Video #1 khựng hình do `vp9,opus` + `ctx.filter` + bão seek khi drift > `0.45s`; Video #2/#3 đứng/đen toàn màn hình do rò rỉ bộ giải mã `<video>`/`AudioContext`, thẻ `<video>` ngoài DOM bị Chrome bóp giải mã và bộ nén `vp9` treo frame).
- **Đầu ra**:
  - **Codec thời gian thực chống treo frame (`src/adapters/browserCanvasAdapter.ts`)**: Đổi ưu tiên `pickRecorderMimeType(..., { hasAudio: true })` sang `video/webm;codecs=vp8,opus` → `video/webm;codecs=h264,opus` → `video/webm;codecs=vp9,opus` → `video/webm` (tuyệt đối không chọn codec chỉ có video khi `hasAudio === true`); bổ sung hằng `DEFAULT_BATCH_RENDER_FPS = 25` và mặc định `DEFAULT_VIDEO_BITS_PER_SECOND = 3_500_000`.
  - **2-Deck Broadcast A/B Switcher & Clean Teardown (`src/adapters/proEditorCanvasAdapter.ts`)**: Tái kiến trúc lõi dựng chỉ dùng **đúng 2 thẻ `<video>` tái sử dụng (`deckA`, `deckB`)** gắn kèm `<canvas>` trong Render Host ẩn gắn `document.body`; bỏ qua `createMediaElementSource()` khi `sourceAudioVolume <= 0.001`; vẽ Keyframe 0 trước `MediaRecorder.start(250)`; chuyển cảnh `0.30s` siêu nhẹ giữa `outgoingFrameCanvas` tĩnh và tối đa **1 `<video>` đang chạy** (pre-load & pre-seek nền ngay lập tức trên `standbyDeck`); thay `ctx.filter = blur(...)` bằng Canvas2D `easeOutCubic` + ghost-alpha streaks & lớp phủ tint màu (`< 6ms/frame`); thay ép seek `0.45s` bằng `StallDetector` (chỉ cứu khi đứng thực sự `> 800ms`, cooldown `1500ms`); kết hợp nhịp `requestAnimationFrame` + `setTimeout` + `videoTrack.requestFrame?.()`; và giải phóng 100% tài nguyên trong `finally` qua `teardownRenderResources()`.
  - **Cổng tự kiểm định chống Màn Hình Đen & Safe Mode Retry (`src/adapters/proEditorCanvasAdapter.ts`)**: Bổ sung `verifyRenderedVideoBlob(blob)` (an toàn `{ valid: true }` trên Node/jsdom; trên trình duyệt thật kiểm tra `blob.size > 8192`, `videoWidth/videoHeight > 0` và độ sáng pixel trên canvas `32×32`) cùng cơ chế tự retry 1 lần chế độ Safe Mode (`vp8,opus`/`video/webm`, `24fps`, tắt hiệu ứng nặng) nếu kiểm định thất bại.
  - **Tuần tự tuyệt đối & Nghỉ xả GPU (`src/services/batchQueueEngine.ts`, `src/adapters/webCodecsAdapter.ts`)**: Khóa `BatchQueueEngine` chạy tuần tự tuyệt đối 1 video/lần kèm khoảng nghỉ xả tài nguyên `interJobCooldownMs` (mặc định `300ms` trên trình duyệt, cấu hình được `0` trong unit test) và đồng bộ `WebCodecsTurboAdapter` ủy quyền sạch sang `ProEditorCanvasAdapter`.
  - **Kiểm thử & 5 cổng chất lượng**: Bổ sung bộ unit test đầy đủ cho ưu tiên codec `vp8,opus`, kiến trúc 2-Deck A/B đa nguồn MP4, `teardownRenderResources()`, bỏ qua `createMediaElementSource()` khi `sourceAudioVolume === 0`, `StallDetector`, `verifyRenderedVideoBlob` + Safe Mode retry và chạy tuần tự + cooldown trong `BatchQueueEngine`; vượt qua đủ 5 cổng chất lượng (25/25 task — mốc `v4.4.0`).
