# DATA-CONTRACT — Đặc tả Hợp đồng Dữ liệu (v2.0.0)

Tài liệu này mô tả chính xác 4 hợp đồng dữ liệu cốt lõi và cơ chế cổng kiểm định trong `src/domain/contracts.ts` và `src/domain/validators.ts`.

> **Quy tắc bất biến**: Mọi dữ liệu đầu vào phải đi qua lớp kiểm định `DATA-CONTRACT` trước khi được phép nạp vào hàng đợi sản xuất. Hàng đợi chỉ chấp nhận `ValidatedBatchManifest` đã được đóng băng sâu (`Object.freeze`) và xác nhận qua `WeakSet` runtime.

---

## 1. Giới hạn hệ thống (`LIMITS`)

| Tham số                         | Giá trị                            | Ý nghĩa                                                                                          |
| ------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| `videoCount`                    | `1` – `50` (số nguyên)             | Số video đầu ra trong 01 batch                                                                   |
| `sourceAssets.length`           | `1` – `20` file `.mp4`             | Số video suộc gốc tối đa trong kho đa nguồn (TASK-017)                                           |
| `clipDurationSec`               | `3` – `180` giây                   | Giá trị mặc định/migration cho thời lượng riêng                                                  |
| `targetDurationSec`             | `3` – `180` giây                   | Thời lượng riêng của từng video                                                                  |
| `source.durationSec`            | `3` – `7200` giây (tối đa 2 giờ)   | Thời lượng video suộc gốc                                                                        |
| `source.sizeBytes`              | `1 B` – `4 GiB`                    | Dung lượng file video suộc gốc                                                                   |
| `source.width` / `height`       | `144 px` – `16384 px`              | Độ phân giải video nguồn                                                                         |
| `title.length`                  | Bắt buộc, tối đa `80` ký tự        | Tiêu đề nhận diện slot/file xuất                                                                 |
| `hook.length`                   | Tối đa `90` ký tự                  | Câu hook mở đầu                                                                                  |
| `body.length`                   | Tối đa `2000` ký tự                | Lời thoại / kịch bản chi tiết                                                                    |
| `caption.length`                | Tối đa `220` ký tự                 | Chú thích / CTA hiển thị xuyên suốt                                                              |
| `overlay.fontScale`             | `0.5` – `2.0`                      | Hệ số kích thước chữ overlay                                                                     |
| `overlay.bottomMarginPct`       | `4` – `28` (%)                     | Khoảng cách từ đáy khung hình lên phụ đề (mặc định `22%` — vùng an toàn 78% TikTok/Reels)        |
| `overlay.backgroundOpacity`     | `0` – `1`                          | Độ mờ khung nền chữ                                                                              |
| `config.seed`                   | `0` – `2147483647` (số nguyên)     | Hạt giống cho chiến lược `random-seeded`                                                         |
| `voiceConfig.ttsModel`          | Bắt buộc khi có, tối đa `80` ký tự | Tên model TTS (mặc định `'tts-1'`)                                                               |
| `voiceConfig.speechRate`        | `0.5` – `2.0`                      | Tốc độ đọc giọng AI (UI: `0.85x`–`1.3x`)                                                         |
| `voiceConfig.sourceAudioVolume` | `0` – `1`                          | Tỷ lệ âm lượng tiếng gốc video khi bật AI TTS (mặc định `0` — tắt tiếng gốc tránh lẫn nhạc suộc) |
| `shot.playbackRate`             | `0.75` – `1.4`                     | Tốc độ phát Speed Ramp của từng shot (TASK-013)                                                  |
| `bgmConfig.baseVolume`          | `0` – `1`                          | Âm lượng nhạc nền mặc định (`0.35`)                                                              |
| `bgmConfig.duckedVolume`        | `0` – `1`                          | Mức hạ âm lượng nhạc nền khi có lời (`0.12`)                                                     |
| `bgmConfig.fadeOutSec`          | `0` – `10` giây                    | Thời lượng giảm âm tuyến tính cuối video (mặc định `1.5`)                                        |
| `brandKit.logoOpacity`          | `0.1` – `1.0`                      | Độ mờ logo watermark (mặc định `0.75`)                                                           |
| `brandKit.logoScalePct`         | `6` – `25` (%)                     | Tỷ lệ rộng logo so với chiều rộng video (mặc định `14%`)                                         |
| `brandKit.endCardDurationSec`   | `1.5` – `3.0` giây                 | Thời lượng cảnh kết CTA End-Card (mặc định `2.0s`)                                               |
| `productBrief.productName`      | Bắt buộc, tối đa `120` ký tự       | Tên sản phẩm trong Nhà máy 1 chạm (TASK-022)                                                     |
| `productBrief.uspList`          | Tuple 3 chuỗi (≥ 1 không rỗng)     | 3 điểm mạnh cốt lõi của sản phẩm (mỗi USP ≤ `200` ký tự)                                         |

---

## 2. Chi tiết 4 Hợp đồng lõi

### 2.1. `SourceAssetContract` — Video suộc gốc

Đại diện cho metadata của video nguồn sau khi đọc cục bộ bằng trình duyệt.

| Trường         | Kiểu             | Ràng buộc bắt buộc                                                           |
| -------------- | ---------------- | ---------------------------------------------------------------------------- |
| `id`           | `string`         | Không rỗng, ≤ 200 ký tự                                                      |
| `fileName`     | `string`         | Không rỗng, ≤ 260 ký tự và kết thúc bằng `.mp4` (không phân biệt hoa thường) |
| `mimeType`     | `SourceMimeType` | Chính xác `video/mp4`                                                        |
| `sizeBytes`    | `number`         | Số nguyên trong `[1, 4 GiB]`                                                 |
| `durationSec`  | `number`         | Số hữu hạn trong `[3, 7200]`                                                 |
| `width`        | `number`         | Số nguyên trong `[144, 16384]`                                               |
| `height`       | `number`         | Số nguyên trong `[144, 16384]`                                               |
| `lastModified` | `number`         | Số hữu hạn `>= 0` (epoch ms)                                                 |

Hàm kiểm định: `validateSourceAssetContract(input, path?)`.

### 2.1.1. `SourceAnalysisContract` & `AnalyzedSceneContract` — Kết quả phân tích suộc gốc

Được tạo cục bộ bởi `src/services/sourceVideoAnalyzer.ts` sau khi nạp video `.mp4`, giúp `smartEditPlanner` lọc đoạn xấu và cắt bám đúng ranh giới cảnh thật & nhịp âm thanh:

| Trường (`AnalyzedSceneContract`) | Kiểu                    | Ràng buộc bắt buộc                                                                                                      |
| -------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `sceneId`                        | `string`                | Không rỗng, ≤ 200 ký tự                                                                                                 |
| `startSec` / `endSec`            | `number`                | `0 <= startSec < endSec <= source.durationSec`                                                                          |
| `durationSec`                    | `number`                | Khớp `endSec - startSec` (sai số ≤ 0.05s)                                                                               |
| `motionScore`                    | `number`                | Điểm năng lượng chuyển động trong `[0, 100]`                                                                            |
| `brightnessScore`                | `number`                | Điểm cân bằng độ sáng trong `[0, 100]` (cảnh quá tối/cháy sáng bị chấm thấp)                                            |
| `sharpnessScore`                 | `number`                | Điểm độ nét cạnh (Laplacian/gradient) trong `[0, 100]`                                                                  |
| `exposureScore?`                 | `number`                | Điểm cân bằng phơi sáng trong `[0, 100]`, phạt tối đen (<35) & cháy sáng (>235) (TASK-020)                              |
| `stabilityScore?`                | `number`                | Điểm độ ổn định khung hình trong `[0, 100]`, phạt rung lắc mạnh & đứng im chết (TASK-020)                               |
| `visualSignature?`               | `number[]`              | Vector chữ ký thị giác 12–16 phần tử `[0, 1]` để phát hiện & chống lặp cảnh (TASK-020)                                  |
| `bestForIntents?`                | `NarrativeBeatIntent[]` | Danh sách ý định kịch bản phù hợp (`hook-impact`, `product-closeup`, `action-demo`, `lifestyle-benefit`, `cta-closing`) |
| `audioEnergyScore`               | `number`                | Điểm năng lượng âm thanh trung bình trong `[0, 100]`                                                                    |
| `qualityScore`                   | `number`                | Điểm tổng hợp trong `[0, 100]`                                                                                          |
| `roleTag`                        | `AnalyzedSceneRoleTag`  | `'hook-candidate' \| 'detail-closeup' \| 'action-highlight' \| 'b-roll' \| 'low-quality'`                               |

`SourceAnalysisContract` chứa `sourceId`, `durationSec`, `analyzedAt` (ISO-8601), `sampleIntervalSec`, mảng `scenes: AnalyzedSceneContract[]`, `audioPeakTimestampsSec: number[]` (các mốc cao trào/nhịp âm thanh tính bằng giây) và thống kê `summary` (`totalScenes`, `highlightScenes`, `filteredLowQualityScenes`).

Hàm kiểm định: `validateSourceAnalysisContract(input, path?)`.

---

### 2.2. `BatchConfigContract` — Cấu hình lô sản xuất

| Trường                 | Kiểu                  | Ràng buộc bắt buộc                                                                                                          |
| ---------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `videoCount`           | `number`              | Số nguyên trong `[1, 50]`                                                                                                   |
| `clipDurationSec`      | `number`              | Số hữu hạn trong `[3, 180]`; mặc định cho slot cũ, không giới hạn bởi thời lượng nguồn                                      |
| `outputFormat`         | `OutputFormat`        | `'webm' \| 'mp4'`                                                                                                           |
| `aspectRatio`          | `AspectRatio`         | `'9:16' \| '16:9' \| '1:1'`                                                                                                 |
| `fps`                  | `FrameRate`           | `24 \| 30`                                                                                                                  |
| `segmentStrategy`      | `SegmentStrategy`     | `'sequential' \| 'evenly-spaced' \| 'random-seeded'`                                                                        |
| `seed`                 | `number`              | Số nguyên trong `[0, 2147483647]`                                                                                           |
| `showSafeZoneOverlay`  | `boolean`             | Bật/tắt lưới Safe-Zone 9:16 trên màn hình xem trước (15% trên, 25% dưới, 15% phải)                                          |
| `colorGradePreset?`    | `ColorGradePreset`    | Tuỳ chọn (mặc định `'auto-rotate'`): `'clean-bright' \| 'warm-luxury' \| 'viral-contrast' \| 'film-matte' \| 'auto-rotate'` |
| `enableSpeedRamp?`     | `boolean`             | Tuỳ chọn (mặc định `true`): bật/tắt tự động chỉnh tốc độ theo `roleTag` của cảnh                                            |
| `voiceConfig?`         | `VoiceConfigContract` | Tuỳ chọn (tương thích ngược với bản nháp cũ chưa có trường này): cấu hình giọng đọc AI TTS & trộn âm thanh                  |
| `bgmConfig?`           | `BgmConfigContract`   | Tuỳ chọn (tương thích ngược): cấu hình nhạc nền `.mp3`/`.wav` & Auto-Ducking Audio Mastering (TASK-014)                     |
| `brandKit?`            | `BrandKitContract`    | Tuỳ chọn (tương thích ngược): cấu hình Logo Watermark (PNG/WebP trong IndexedDB) & CTA End-Card cuối video (TASK-015)       |
| `multiSourceStrategy?` | `MultiSourceStrategy` | Tuỳ chọn (mặc định `'cross-mix-all'`): `'cross-mix-all' \| 'balanced-rotation' \| 'per-video-focus'` (TASK-017)             |

**Chi tiết `VoiceConfigContract` (tuỳ chọn trong `BatchConfigContract` — cập nhật TASK-018)**:

| Trường                     | Kiểu              | Mặc định                      | Ràng buộc bắt buộc                                                                                                        |
| -------------------------- | ----------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                  | `boolean`         | `false`                       | Bật/tắt chế độ giọng đọc AI TTS                                                                                           |
| `providerMode`             | `TtsProviderMode` | `'local-free'`                | `'local-free'` (server cục bộ miễn phí, không cần API Key) hoặc `'byok-cloud'` (Cloud API BYOK dùng key `sessionStorage`) |
| `localBaseUrl`             | `string`          | `'http://127.0.0.1:5050/v1'`  | URL server TTS cục bộ (tự chuẩn hoá thêm `/v1` nếu thiếu, lưu ở `localStorage`)                                           |
| `cloudBaseUrl`             | `string`          | `'https://api.openai.com/v1'` | URL Cloud API OpenAI-compatible (lưu ở `localStorage`; chỉ `apiKey` lưu tạm ở `sessionStorage`)                           |
| `ttsModel`                 | `string`          | `'tts-1'`                     | Không rỗng, ≤ 80 ký tự                                                                                                    |
| `voice`                    | `TtsVoice`        | `'nova'`                      | Một trong 6 giọng: `'alloy' \| 'nova' \| 'shimmer' \| 'echo' \| 'onyx' \| 'fable'`                                        |
| `speechRate`               | `number`          | `1.05`                        | Số hữu hạn trong `[0.5, 2.0]` (UI cho chọn nhanh `0.75x` – `1.5x`)                                                        |
| `sourceAudioVolume`        | `number`          | `0`                           | Số hữu hạn trong `[0, 1]` (mặc định `0` để tắt tiếng gốc tránh lẫn nhạc suộc khi dùng AI TTS)                             |
| `syncDurationToVoice`      | `boolean`         | `true`                        | Tự căn thời lượng clip theo `audioDurationSec` (kẹp ≤ `source.durationSec`)                                               |
| `fallbackToNoVoiceOnError` | `boolean`         | `false`                       | Nếu TTS lỗi thì cảnh báo và tiếp tục dựng không giọng AI thay vì làm fail batch                                           |

**`TtsWordTimingContract` (TASK-021)**: `{ text: string; startSec: number; endSec: number }` — mốc thời gian từng từ trả về từ Local Server v2 (`/v1/audio/speech-with-timings`) và được ánh xạ về văn bản gốc đẹp để đồng bộ phụ đề Karaoke chính xác tuyệt đối.

**Chi tiết `BgmConfigContract` (tuỳ chọn trong `BatchConfigContract` — TASK-014)**:

| Trường         | Kiểu             | Mặc định | Ràng buộc bắt buộc                                                       |
| -------------- | ---------------- | -------- | ------------------------------------------------------------------------ |
| `enabled`      | `boolean`        | `false`  | Bật/tắt trộn nhạc nền cục bộ                                             |
| `fileName`     | `string \| null` | `null`   | Tên hiển thị file `.mp3`/`.wav` đang nạp trong phiên/IndexedDB           |
| `baseVolume`   | `number`         | `0.35`   | Âm lượng nền bình thường trong `[0, 1]`                                  |
| `duckedVolume` | `number`         | `0.12`   | Âm lượng hạ mượt (0.25s) khi có giọng đọc TTS hoặc biên độ tiếng gốc cao |
| `fadeOutSec`   | `number`         | `1.5`    | Thời gian `linearRampToValueAtTime(0)` cuối video trong `[0, 10]` giây   |

**Chi tiết `BrandKitContract` (tuỳ chọn trong `BatchConfigContract` — TASK-015)**:

| Trường               | Kiểu             | Mặc định                                    | Ràng buộc bắt buộc                                                                 |
| -------------------- | ---------------- | ------------------------------------------- | ---------------------------------------------------------------------------------- |
| `logoEnabled`        | `boolean`        | `false`                                     | Bật/tắt đóng dấu Logo Watermark lên mọi khung hình                                 |
| `logoFileName?`      | `string \| null` | `null`                                      | Tên file ảnh PNG/WebP lưu tạm trong bộ nhớ phiên/IndexedDB (không lưu base64 ở LS) |
| `logoPosition`       | `LogoPosition`   | `'top-left'`                                | Một trong: `'top-left' \| 'top-right' \| 'bottom-left' \| 'bottom-right'`          |
| `logoOpacity`        | `number`         | `0.75`                                      | Số hữu hạn trong `[0.1, 1.0]`                                                      |
| `logoScalePct`       | `number`         | `14`                                        | Tỷ lệ chiều rộng logo trong `[6, 25]` (% chiều rộng khung hình, tự né Safe-Zone)   |
| `endCardEnabled`     | `boolean`        | `false`                                     | Bật/tắt cảnh kết CTA End-Card ở cuối video                                         |
| `endCardDurationSec` | `number`         | `2.0`                                       | Số hữu hạn trong `[1.5, 3.0]` giây                                                 |
| `endCardHeadline`    | `string`         | `'Đặt mua ngay hôm nay!'`                   | Bắt buộc khi bật End-Card, ≤ `80` ký tự                                            |
| `endCardSubtext`     | `string`         | `'Bấm vào giỏ hàng hoặc liên kết bên dưới'` | ≤ `140` ký tự                                                                      |
| `endCardAccentColor` | `string`         | `'#FF4D4F'`                                 | Mã màu hex `#rgb` hoặc `#rrggbb` cho nút CTA nổi bật                               |

**Cảnh báo (`warning`, không chặn chạy)**:

- Khi `segmentStrategy !== 'random-seeded'` và `videoCount * clipDurationSec > source.durationSec`, hệ thống cảnh báo các đoạn cắt sẽ chồng lấn hoặc lặp lại.

Hàm kiểm định: `validateBatchConfigContract(input, source?, path?)`.

---

### 2.3. `VideoScriptItem` — Kịch bản của 01 video đầu ra

| Trường              | Kiểu             | Ràng buộc bắt buộc                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `slotIndex`         | `number`         | Phải liên tục bắt đầu từ `0` (`0, 1, ..., videoCount - 1`)                                                                                                                                                                                                                                                                                                                                                   |
| `title`             | `string`         | Không rỗng (sau khi `trim`), ≤ 80 ký tự                                                                                                                                                                                                                                                                                                                                                                      |
| `hook`              | `string`         | ≤ 90 ký tự                                                                                                                                                                                                                                                                                                                                                                                                   |
| `body`              | `string`         | ≤ 2000 ký tự                                                                                                                                                                                                                                                                                                                                                                                                 |
| `caption`           | `string`         | ≤ 220 ký tự                                                                                                                                                                                                                                                                                                                                                                                                  |
| `startOffsetSec`    | `number \| null` | `null` (để planner tự chọn) hoặc số `>= 0` nhỏ hơn `source.durationSec`                                                                                                                                                                                                                                                                                                                                      |
| `overlay`           | `OverlayStyle`   | `position` (mặc định `'bottom'`), `subtitlePosition` (`'bottom'`), `bottomMarginPct` ∈ `[4, 28]` (mặc định `8`), `karaokeHighlight` (`boolean`, mặc định `true`), `highlightColor` (mã hex, mặc định `'#FFE033'`), `backdropStyle` ∈ `solid-pill\|outline-shadow\|subtitle-bar`, `fontScale` ∈ `[0.5, 2]`, `textColor` khớp `#rgb`/`#rrggbb`, `backgroundOpacity` ∈ `[0, 1]` (tương thích ngược bản nháp cũ) |
| `targetDurationSec` | `number`         | Thời lượng đầu ra riêng trong `[3, 180]`; nếu thiếu trong draft/import cũ, lấy `config.clipDurationSec`                                                                                                                                                                                                                                                                                                      |
| `contentText`       | `string`         | Nội dung chính, bắt buộc không rỗng, tối đa 2000 ký tự; cũ được ghép từ `hook`, `body`, `caption`                                                                                                                                                                                                                                                                                                            |
| `marketingAngle?`   | `MarketingAngle` | Tuỳ chọn (TASK-022): góc bán hàng (`'pain-point' \| 'honest-review' \| 'comparison' \| 'gift-lifestyle' \| 'flash-sale-fomo' \| 'feature-deep-dive'`)                                                                                                                                                                                                                                                        |
| `voiceOverride?`    | `TtsVoice`       | Tuỳ chọn (TASK-022): giọng đọc TTS riêng cho video này (`'alloy' \| 'nova' \| 'shimmer' \| 'echo' \| 'onyx' \| 'fable'`); khi bỏ trống sẽ dùng `config.voiceConfig.voice`                                                                                                                                                                                                                                    |

### 2.3.0. `ProductBriefContract` — Hợp đồng đầu vào Nhà máy 1 chạm (TASK-022)

Lưu bền vững trong `SessionDraft.productBrief` (tương thích ngược hoàn toàn với bản nháp cũ chưa có trường này):

| Trường             | Kiểu                       | Mặc định                          | Ràng buộc bắt buộc                                                                  |
| ------------------ | -------------------------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| `productName`      | `string`                   | `''`                              | Bắt buộc không rỗng khi sinh kịch bản, ≤ `120` ký tự                                |
| `targetAudience`   | `string`                   | `''`                              | Tuỳ chọn, ≤ `200` ký tự                                                             |
| `uspList`          | `[string, string, string]` | `['', '', '']`                    | Tuple 3 điểm mạnh (mỗi mục ≤ `200` ký tự), bắt buộc có **ít nhất 1 USP không rỗng** |
| `offerCta`         | `string`                   | `''`                              | Tuỳ chọn, ≤ `220` ký tự                                                             |
| `toneStyle`        | `ProductToneStyle`         | `'energetic-tiktok'`              | `'energetic-tiktok' \| 'expert-review' \| 'luxury-minimal'`                         |
| `autoRotateVoices` | `boolean`                  | `true`                            | Tự xoay vòng 6 giọng Nam/Nữ (`voiceOverride`) không trùng giữa 2 video liền kề      |
| `selectedAngles`   | `MarketingAngle[]`         | Đủ 6 góc trong `MARKETING_ANGLES` | Danh sách góc bán hàng xoay vòng; nếu rỗng hệ thống dùng đủ 6 góc                   |

Hàm kiểm định: `validateProductBrief(input, path?)`. Nhãn tiếng Việt xuất từ `src/domain/formatters.ts` (`MARKETING_ANGLE_LABELS`).

### 2.3.0. `ProductBriefContract` — Hợp đồng đầu vào Nhà máy 1 chạm (TASK-022)

Lưu bền vững trong `SessionDraft.productBrief` (tương thích ngược hoàn toàn với bản nháp cũ chưa có trường này):

| Trường             | Kiểu                       | Mặc định                          | Ràng buộc bắt buộc                                                                  |
| ------------------ | -------------------------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| `productName`      | `string`                   | `''`                              | Bắt buộc không rỗng khi sinh kịch bản, ≤ `120` ký tự                                |
| `targetAudience`   | `string`                   | `''`                              | Tuỳ chọn, ≤ `200` ký tự                                                             |
| `uspList`          | `[string, string, string]` | `['', '', '']`                    | Tuple 3 điểm mạnh (mỗi mục ≤ `200` ký tự), bắt buộc có **ít nhất 1 USP không rỗng** |
| `offerCta`         | `string`                   | `''`                              | Tuỳ chọn, ≤ `220` ký tự                                                             |
| `toneStyle`        | `ProductToneStyle`         | `'energetic-tiktok'`              | `'energetic-tiktok' \| 'expert-review' \| 'luxury-minimal'`                         |
| `autoRotateVoices` | `boolean`                  | `true`                            | Tự xoay vòng 6 giọng Nam/Nữ (`voiceOverride`) không trùng giữa 2 video liền kề      |
| `selectedAngles`   | `MarketingAngle[]`         | Đủ 6 góc trong `MARKETING_ANGLES` | Danh sách góc bán hàng xoay vòng; nếu rỗng hệ thống dùng đủ 6 góc                   |

Hàm kiểm định: `validateProductBrief(input, path?)`. Nhãn tiếng Việt xuất từ `src/domain/formatters.ts` (`MARKETING_ANGLE_LABELS`).

**Ràng buộc nghiệp vụ bổ sung**:

- Số phần tử `scripts.length` bắt buộc bằng đúng `config.videoCount`.
- Mỗi `VideoScriptItem` phải có ít nhất một trong ba nội dung: `hook`, `body`, hoặc `caption` khác rỗng.
- **Cảnh báo (`warning`)**: thiếu `hook` mở đầu, hoặc mật độ từ trong `body` vượt `3.2 từ/giây` so với `clipDurationSec`.

Hàm kiểm định: `validateVideoScriptItem(input, ctx, path?)` và `validateVideoScriptList(input, config, source?, path?)`.

### 2.3.1. `VideoEditPlanContract` & `SceneShotContract`

Mỗi script có một kế hoạch dựng độc lập, được tạo bởi `services/smartEditPlanner.ts` trước khi manifest vào queue:

- `variationId` và `variationSignature` nhận diện tổ hợp cảnh/hiệu ứng tất định, duy nhất trong batch.
- `stylePreset`: `dynamic-fast`, `cinematic-smooth`, `viral-punch`, `clean-minimal` hoặc `warm-story`.
- `colorFilter`: hệ số `contrast`, `saturate`, `brightness`, `sepia` và `tone` (`warm`, `cool`, `neutral`).
- `shots`: các cảnh 2–4.5 giây đầu ra; mỗi cảnh khai báo mốc MP4 nguồn, tốc độ phát Speed Ramp (`playbackRate` trong `0.75–1.4`), `transitionIn` (gồm `crossfade`, `zoom-punch`, `slide-left`, `slide-up`, `flash-cut`, `whip-pan`, `zoom-blur`, `light-leak`), `motionEffect` và thông tin khớp nhịp kịch bản (`matchedBeatIndex`, `matchedBeatText`, `matchedIntent`, `qualityScore`, `selectionReason` — TASK-020). Tổng `durationSec` phải bằng `VideoScriptItem.targetDurationSec` (sai số tối đa 0.001 giây). Có thể lặp/đổi tốc độ cảnh nguồn hợp lệ khi đầu ra dài hơn nguồn.
- `ScriptBeatContract` (TASK-020): tách kịch bản thành các nhịp tự nhiên (`beatIndex`, `text`, `intent`, `targetStartSec`, `targetEndSec`, `targetDurationSec`, `matchedKeywords`) theo tỷ lệ âm tiết + trọng số dấu câu để khớp cắt cảnh với nhịp giọng đọc AI TTS.
- `captions`: câu Hook/Thân bài/CTA có khoảng thời gian trong clip và kiểu nền chữ.

Manifest v2 được tạo trong state store với `editPlans` đầy đủ; validator kiểm tra số lượng, mốc nguồn, enum, thời lượng từng cảnh và tổng thời lượng. Hợp đồng manifest cũ không có `editPlans` vẫn được parser chấp nhận, nhưng queue sản xuất mới luôn tạo kế hoạch trước khi nạp.

---

### 2.4. `RenderJobContract` — Đơn vị công việc trong hàng đợi render

| Trường       | Kiểu                       | Ràng buộc bắt buộc                                                                                                                   |
| ------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `id`         | `string`                   | Không rỗng, ≤ 200 ký tự                                                                                                              |
| `batchId`    | `string`                   | Không rỗng, ≤ 200 ký tự                                                                                                              |
| `slotIndex`  | `number`                   | Số nguyên `>= 0`                                                                                                                     |
| `title`      | `string`                   | Không rỗng, ≤ 80 ký tự                                                                                                               |
| `segment`    | `TimeSegment`              | `startSec >= 0`, `endSec > startSec`; khi có `source` thì `endSec <= source.durationSec`                                             |
| `status`     | `JobStatus`                | `'queued' \| 'rendering' \| 'completed' \| 'failed' \| 'cancelled'`                                                                  |
| `progress`   | `number`                   | Số hữu hạn trong `[0, 1]`; bắt buộc `=== 1` khi `status === 'completed'`                                                             |
| `attempts`   | `number`                   | Số nguyên `>= 0`                                                                                                                     |
| `error`      | `string \| null`           | Chuỗi hoặc `null`; bắt buộc có nội dung khi `status === 'failed'`                                                                    |
| `output`     | `RenderOutputMeta \| null` | Bắt buộc đầy đủ (`fileName`, `mimeType`, `sizeBytes > 0`, `durationSec > 0`, `width > 0`, `height > 0`) khi `status === 'completed'` |
| `startedAt`  | `string \| null`           | Chuỗi ISO-8601 hợp lệ hoặc `null`                                                                                                    |
| `finishedAt` | `string \| null`           | Chuỗi ISO-8601 hợp lệ hoặc `null`; phải `>= startedAt` khi cả hai tồn tại                                                            |

Hàm kiểm định: `validateRenderJobContract(input, source?, path?)`.

---

## 3. Hợp đồng tổng hợp `BatchManifestContract` & Cổng khoá `ValidatedBatchManifest`

`BatchManifestContract` gói trọn:

- `contractVersion`: `'2.0.0'`
- `id`: mã định danh batch
- `createdAt`: ISO-8601
- `source`: `SourceAssetContract` (suộc đại diện tương thích ngược)
- `sourceAssets?`: `SourceAssetContract[]` (kho tối đa 20 file `.mp4`, kiểm định qua `validateSourceAssetList()`)
- `sourceAnalyses?`: `Record<string, SourceAnalysisContract>` (kết quả phân tích từng suộc gắn `sourceAssetId`)
- `config`: `BatchConfigContract`
- `scripts`: `VideoScriptItem[]`
- `editPlans`: `VideoEditPlanContract[]` (mỗi `SceneShotContract` mang `sourceAssetId` xác định file `.mp4` nguồn)

Khi đi qua `validateBatchManifest(input)`:

1. Kiểm tra `contractVersion === CONTRACT_VERSION`, `id`, `createdAt`, `source`, `config`, và `scripts` (kèm ràng buộc chéo giữa 3 thành phần).
2. Nếu có bất kỳ `severity: 'error'` nào → trả về `{ ok: false, issues }`.
3. Nếu hợp lệ → đóng băng toàn bộ cây object bằng `deepFreeze()`, đăng ký tham chiếu vào `WeakSet` nội bộ và trả về `{ ok: true, value: ValidatedBatchManifest, warnings }`.
4. Hàng đợi gọi `assertValidatedManifest(manifest)`: ném `ContractViolationError` ngay lập tức nếu manifest bị giả mạo hoặc chưa qua kiểm định.

---

## 4. Chính sách phiên bản (`CONTRACT_VERSION`)

- `PATCH` (`2.0.x`): tinh chỉnh thông điệp lỗi hoặc nới cảnh báo, không đổi cấu trúc dữ liệu.
- `MINOR` (`2.x.0`): thêm trường tuỳ chọn tương thích ngược.
- `MAJOR` (`x.0.0`): đổi tên/xoá trường hoặc siết ràng buộc phá vỡ dữ liệu cũ → cập nhật `CONTRACT_VERSION`, tài liệu và fixtures.
- Draft `1.0.0` được migrate trực tiếp lên cấu trúc script v2: thời lượng slot lấy từ `config.clipDurationSec`, `contentText` ghép từ Hook/Body/Caption. Nguồn cũ không phải MP4 được giữ an toàn ở trạng thái cần chọn lại; không tự chấp nhận file không còn hợp lệ.
