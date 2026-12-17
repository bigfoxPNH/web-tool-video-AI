/**
 * Canonical sample data ("Dữ liệu chuẩn đầu gốc") covering all 4 contracts:
 *  - SourceAssetContract  (`FIXTURE_SOURCE_ASSET`)
 *  - BatchConfigContract  (`FIXTURE_BATCH_CONFIG`)
 *  - VideoScriptItem[]    (`FIXTURE_VIDEO_SCRIPTS`)
 *  - RenderJobContract[]  (`FIXTURE_RENDER_JOBS`)
 *
 * Keeps the repository 100% free of binary media: in the browser, the demo
 * source video is generated procedurally from `FIXTURE_SYNTHETIC_SOURCE`.
 */
import {
  CONTRACT_VERSION,
  DEFAULT_BGM_CONFIG,
  DEFAULT_BRAND_KIT,
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_VOICE_CONFIG,
  type BatchConfigContract,
  type BatchManifestContract,
  type RenderJobContract,
  type SourceAssetContract,
  type VideoScriptItem,
} from './contracts';

/** Spec for the procedurally synthesised demo clip (zero binary media in Git). */
export const FIXTURE_SYNTHETIC_SOURCE = Object.freeze({
  fileName: 'fixture-synthetic-source.mp4',
  durationSec: 18,
  width: 1280,
  height: 720,
  fps: 30,
});

/** 1. Golden `SourceAssetContract`. */
export const FIXTURE_SOURCE_ASSET: Readonly<SourceAssetContract> = Object.freeze({
  id: 'src_fixture_0001',
  fileName: FIXTURE_SYNTHETIC_SOURCE.fileName,
  mimeType: 'video/mp4',
  sizeBytes: 3_145_728,
  durationSec: FIXTURE_SYNTHETIC_SOURCE.durationSec,
  width: FIXTURE_SYNTHETIC_SOURCE.width,
  height: FIXTURE_SYNTHETIC_SOURCE.height,
  lastModified: Date.UTC(2026, 0, 1),
});

/** 2. Golden `BatchConfigContract`. */
export const FIXTURE_BATCH_CONFIG: Readonly<BatchConfigContract> = Object.freeze({
  videoCount: 3,
  clipDurationSec: 6,
  outputFormat: 'webm',
  aspectRatio: '9:16',
  fps: 30,
  segmentStrategy: 'evenly-spaced',
  seed: 2026,
  showSafeZoneOverlay: true,
  colorGradePreset: 'auto-rotate',
  enableSpeedRamp: true,
  voiceConfig: Object.freeze({ ...DEFAULT_VOICE_CONFIG }),
  bgmConfig: Object.freeze({ ...DEFAULT_BGM_CONFIG }),
  brandKit: Object.freeze({ ...DEFAULT_BRAND_KIT }),
  multiSourceStrategy: 'cross-mix-all',
});

/** 3. Golden `VideoScriptItem[]` (contiguous `slotIndex` 0..2, fits 6s clips cleanly). */
export const FIXTURE_VIDEO_SCRIPTS: readonly VideoScriptItem[] = Object.freeze([
  {
    slotIndex: 0,
    title: 'Mẹo tiết kiệm thời gian buổi sáng',
    hook: 'Bạn đang lãng phí 30 phút mỗi sáng?',
    body: 'Chuẩn bị quần áo từ tối hôm trước. Đặt sẵn bữa sáng. Ngày mới nhẹ nhàng hơn.',
    caption: 'Lưu lại để thử ngay ngày mai',
    targetDurationSec: 6,
    contentText:
      'Bạn đang lãng phí 30 phút mỗi sáng? Chuẩn bị quần áo từ tối hôm trước. Đặt sẵn bữa sáng. Ngày mới nhẹ nhàng hơn. Lưu lại để thử ngay ngày mai.',
    startOffsetSec: null,
    overlay: { ...DEFAULT_OVERLAY_STYLE },
  },
  {
    slotIndex: 1,
    title: '3 lỗi khi quay video ngắn',
    hook: 'Đừng mắc 3 lỗi này khi quay video!',
    body: 'Thiếu ánh sáng. Âm thanh rè. Không có hook trong 3 giây đầu.',
    caption: 'Follow để xem phần 2',
    targetDurationSec: 6,
    contentText:
      'Đừng mắc 3 lỗi này khi quay video! Thiếu ánh sáng. Âm thanh rè. Không có hook trong 3 giây đầu. Follow để xem phần 2.',
    startOffsetSec: 6,
    overlay: {
      ...DEFAULT_OVERLAY_STYLE,
      position: 'bottom',
      backdropStyle: 'outline-shadow',
      textColor: '#ffffff',
      highlightColor: '#FFE033',
    },
  },
  {
    slotIndex: 2,
    title: 'Kêu gọi hành động cuối video',
    hook: 'Bí quyết giữ chân người xem',
    body: 'Kể một câu chuyện ngắn. Đặt câu hỏi. Kết thúc bằng lời kêu gọi rõ ràng.',
    caption: 'Bình luận "OK" để nhận checklist',
    targetDurationSec: 6,
    contentText:
      'Bí quyết giữ chân người xem. Kể một câu chuyện ngắn. Đặt câu hỏi. Kết thúc bằng lời kêu gọi rõ ràng. Bình luận "OK" để nhận checklist.',
    startOffsetSec: null,
    overlay: {
      ...DEFAULT_OVERLAY_STYLE,
      position: 'bottom',
      backdropStyle: 'subtitle-bar',
      fontScale: 1.1,
      backgroundOpacity: 0.7,
    },
  },
] satisfies VideoScriptItem[]);

/** 4. Golden `RenderJobContract[]` illustrating queued, completed, and failed states. */
export const FIXTURE_RENDER_JOBS: readonly RenderJobContract[] = Object.freeze([
  {
    id: 'job_fixture_0001',
    batchId: 'batch_fixture_0001',
    slotIndex: 0,
    title: 'Mẹo tiết kiệm thời gian buổi sáng',
    segment: { startSec: 0, endSec: 6 },
    status: 'completed',
    progress: 1,
    attempts: 1,
    error: null,
    output: {
      fileName: 'fixture-synthetic-source_01_meo-tiet-kiem-thoi-gian-buoi-sang.webm',
      mimeType: 'video/webm',
      sizeBytes: 1_248_000,
      durationSec: 6,
      width: 720,
      height: 1280,
    },
    startedAt: '2026-01-01T00:00:01.000Z',
    finishedAt: '2026-01-01T00:00:07.500Z',
  },
  {
    id: 'job_fixture_0002',
    batchId: 'batch_fixture_0001',
    slotIndex: 1,
    title: '3 lỗi khi quay video ngắn',
    segment: { startSec: 6, endSec: 12 },
    status: 'queued',
    progress: 0,
    attempts: 0,
    error: null,
    output: null,
    startedAt: null,
    finishedAt: null,
  },
  {
    id: 'job_fixture_0003',
    batchId: 'batch_fixture_0001',
    slotIndex: 2,
    title: 'Kêu gọi hành động cuối video',
    segment: { startSec: 12, endSec: 18 },
    status: 'failed',
    progress: 0.42,
    attempts: 2,
    error: 'MediaRecorder dừng đột ngột khi đang ghi khung hình.',
    output: null,
    startedAt: '2026-01-01T00:00:08.000Z',
    finishedAt: '2026-01-01T00:00:11.200Z',
  },
] satisfies RenderJobContract[]);

/** Returns a fresh, mutable (unvalidated) `BatchManifestContract` built from the fixtures. */
export function createFixtureManifest(
  overrides: Partial<BatchManifestContract> = {},
): BatchManifestContract {
  return {
    contractVersion: CONTRACT_VERSION,
    id: 'batch_fixture_0001',
    createdAt: '2026-01-01T00:00:00.000Z',
    source: { ...FIXTURE_SOURCE_ASSET },
    config: {
      ...FIXTURE_BATCH_CONFIG,
      voiceConfig: FIXTURE_BATCH_CONFIG.voiceConfig
        ? { ...FIXTURE_BATCH_CONFIG.voiceConfig }
        : { ...DEFAULT_VOICE_CONFIG },
      bgmConfig: FIXTURE_BATCH_CONFIG.bgmConfig
        ? { ...FIXTURE_BATCH_CONFIG.bgmConfig }
        : { ...DEFAULT_BGM_CONFIG },
      brandKit: FIXTURE_BATCH_CONFIG.brandKit
        ? { ...FIXTURE_BATCH_CONFIG.brandKit }
        : { ...DEFAULT_BRAND_KIT },
    },
    scripts: FIXTURE_VIDEO_SCRIPTS.map((slot) => ({ ...slot, overlay: { ...slot.overlay } })),
    ...overrides,
  };
}

/** Sample JSON payload for bulk script import. */
export const FIXTURE_SCRIPTS_IMPORT_JSON = JSON.stringify(
  {
    scripts: FIXTURE_VIDEO_SCRIPTS.map(({ title, hook, body, caption }) => ({
      title,
      hook,
      body,
      caption,
    })),
  },
  null,
  2,
);
