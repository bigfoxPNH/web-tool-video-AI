/**
 * DATA-CONTRACT — Single source of truth for every data structure flowing
 * through `ai-video-batch-studio`. See `docs/DATA-CONTRACT.md`.
 *
 * Core contracts:
 *  1. SourceAssetContract  — metadata of the local source video ("video suộc gốc")
 *  2. BatchConfigContract  — global production settings for one batch
 *  3. VideoScriptItem      — script & overlay spec for one output video slot
 *  4. RenderJobContract    — execution & output contract for one queued render job
 *
 * Pure TypeScript only: no React, no Ant Design, no DOM, no side effects.
 */

export const CONTRACT_VERSION = '1.0.0' as const;
export type ContractVersion = typeof CONTRACT_VERSION;

// ─── Enumerations (runtime tuple + compile-time union) ────────────────────────

export const SUPPORTED_SOURCE_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
] as const;
export type SourceMimeType = (typeof SUPPORTED_SOURCE_MIME_TYPES)[number];

export const OUTPUT_FORMATS = ['webm', 'mp4'] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

export const ASPECT_RATIOS = ['9:16', '16:9', '1:1'] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const FRAME_RATES = [24, 30] as const;
export type FrameRate = (typeof FRAME_RATES)[number];

export const SEGMENT_STRATEGIES = ['sequential', 'evenly-spaced', 'random-seeded'] as const;
export type SegmentStrategy = (typeof SEGMENT_STRATEGIES)[number];

export const OVERLAY_POSITIONS = ['top', 'center', 'bottom'] as const;
export type OverlayPosition = (typeof OVERLAY_POSITIONS)[number];

export const OVERLAY_BACKDROP_STYLES = ['solid-pill', 'outline-shadow', 'subtitle-bar'] as const;
export type OverlayBackdropStyle = (typeof OVERLAY_BACKDROP_STYLES)[number];

export const TTS_VOICES = ['alloy', 'nova', 'shimmer', 'echo', 'onyx'] as const;
export type TtsVoice = (typeof TTS_VOICES)[number];

/** Safe-Zone 9:16 forbidden overlay margins (%) for TikTok / Shopee Video UI. */
export const SAFE_ZONE_9_16 = Object.freeze({
  topPct: 15,
  bottomPct: 25,
  rightPct: 15,
});

export const JOB_STATUSES = ['queued', 'rendering', 'completed', 'failed', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const QUEUE_STATUSES = ['idle', 'running', 'completed', 'cancelled'] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

// ─── Hard limits (enforced by validators, documented in DATA-CONTRACT.md) ──────

export const LIMITS = {
  minVideoCount: 1,
  maxVideoCount: 50,
  minClipDurationSec: 3,
  maxClipDurationSec: 180,
  maxSourceDurationSec: 2 * 60 * 60,
  maxSourceSizeBytes: 4 * 1024 * 1024 * 1024,
  minSourceDimensionPx: 144,
  maxSourceDimensionPx: 16_384,
  maxIdLength: 200,
  maxFileNameLength: 260,
  maxTitleLength: 80,
  maxHookLength: 90,
  maxCaptionLength: 220,
  maxBodyLength: 2000,
  minFontScale: 0.5,
  maxFontScale: 2,
  maxSeed: 2 ** 31 - 1,
  maxTtsModelLength: 80,
  minSpeechRate: 0.5,
  maxSpeechRate: 2,
} as const;

// ─── 1. SourceAssetContract ───────────────────────────────────────────────────

/** Metadata of the single local source video every batch output is derived from. */
export interface SourceAssetContract {
  id: string;
  fileName: string;
  mimeType: SourceMimeType;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  lastModified: number;
}

// ─── 2. BatchConfigContract ───────────────────────────────────────────────────

/** Optional AI TTS voiceover & audio-mix configuration for a batch run. */
export interface VoiceConfigContract {
  enabled: boolean;
  /** OpenAI-compatible TTS model name (default `'tts-1'`). */
  ttsModel: string;
  /** Voice preset (`alloy`, `nova`, `shimmer`, `echo`, `onyx`). */
  voice: TtsVoice;
  /** Speech playback speed multiplier in `[LIMITS.minSpeechRate, LIMITS.maxSpeechRate]`. */
  speechRate: number;
  /** Original source video audio volume in `[0, 1]` (default `0.15`). */
  sourceAudioVolume: number;
  /** Automatically sync rendered clip duration to the measured TTS audio duration. */
  syncDurationToVoice: boolean;
}

/** Global production configuration for one batch run. */
export interface BatchConfigContract {
  /** Number of output videos to produce. */
  videoCount: number;
  /** Target duration of each output video, in seconds. */
  clipDurationSec: number;
  outputFormat: OutputFormat;
  aspectRatio: AspectRatio;
  fps: FrameRate;
  segmentStrategy: SegmentStrategy;
  /** Deterministic PRNG seed used by `random-seeded`. Integer in [0, LIMITS.maxSeed]. */
  seed: number;
  /** Preview-only toggle for the 9:16 Safe-Zone grid (15% top, 25% bottom, 15% right). */
  showSafeZoneOverlay: boolean;
  /** Optional AI voiceover (TTS) configuration. Omitted in legacy drafts → defaults apply. */
  voiceConfig?: VoiceConfigContract;
}

// ─── 3. VideoScriptItem ───────────────────────────────────────────────────────

export interface OverlayStyle {
  position: OverlayPosition;
  /** Visual style behind/around the overlay text. */
  backdropStyle: OverlayBackdropStyle;
  /** Multiplier applied to the base overlay font size (1 = default). */
  fontScale: number;
  /** CSS hex color (`#rgb` or `#rrggbb`). */
  textColor: string;
  /** Opacity of the text backdrop box in [0, 1]. */
  backgroundOpacity: number;
}

/** Script & overlay specification for exactly one output video (`slotIndex` is 0-based). */
export interface VideoScriptItem {
  slotIndex: number;
  title: string;
  /** Short opening attention hook. */
  hook: string;
  /** Narration / voice-over text (Phase 1: timed subtitles; Phase 2: TTS input). */
  body: string;
  /** Persistent caption / CTA displayed throughout the clip. */
  caption: string;
  /** Optional manual start offset in the source video (seconds). `null` → strategy decides. */
  startOffsetSec: number | null;
  overlay: OverlayStyle;
}

// ─── 4. RenderJobContract ─────────────────────────────────────────────────────

export interface TimeSegment {
  startSec: number;
  endSec: number;
}

export interface RenderOutputMeta {
  fileName: string;
  /** Actual produced MIME type (may reflect browser codec fallback, e.g. mp4 → webm). */
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
}

/** Lifecycle & result contract for an individual job inside the production queue. */
export interface RenderJobContract {
  id: string;
  batchId: string;
  slotIndex: number;
  title: string;
  segment: TimeSegment;
  status: JobStatus;
  /** Progress ratio in [0, 1]. */
  progress: number;
  attempts: number;
  error: string | null;
  output: RenderOutputMeta | null;
  startedAt: string | null;
  finishedAt: string | null;
}

// ─── Composite Batch Manifest (gate into the production queue) ────────────────

/** Full batch payload combining source, config and scripts. Must pass validation before queueing. */
export interface BatchManifestContract {
  contractVersion: ContractVersion;
  id: string;
  createdAt: string;
  source: SourceAssetContract;
  config: BatchConfigContract;
  scripts: VideoScriptItem[];
}

declare const validatedBrand: unique symbol;

/**
 * A batch manifest verified by `validateBatchManifest`.
 * Deep-frozen and tracked in a runtime `WeakSet`, so it cannot be mutated or forged.
 */
export type ValidatedBatchManifest = Readonly<BatchManifestContract> & {
  readonly [validatedBrand]: true;
};

// ─── Queue & Local Persistence Contracts ──────────────────────────────────────

export interface QueueSnapshot {
  batchId: string | null;
  status: QueueStatus;
  jobs: readonly RenderJobContract[];
}

export interface BatchRunSummary {
  batchId: string;
  status: Extract<QueueStatus, 'completed' | 'cancelled'>;
  total: number;
  completed: number;
  failed: number;
  cancelled: number;
  startedAt: string;
  finishedAt: string;
}

export interface ExportHistoryEntry {
  id: string;
  batchId: string;
  contractVersion: ContractVersion;
  createdAt: string;
  finishedAt: string;
  sourceFileName: string;
  adapterId: string;
  config: BatchConfigContract;
  summary: Omit<BatchRunSummary, 'batchId' | 'startedAt' | 'finishedAt'>;
  jobs: Array<
    Pick<RenderJobContract, 'id' | 'slotIndex' | 'title' | 'status' | 'error' | 'output'>
  >;
}

/** Lightweight session draft persisted to `localStorage` (JSON only, never Blobs). */
export interface SessionDraft {
  contractVersion: ContractVersion;
  savedAt: string;
  sourceAsset: SourceAssetContract | null;
  config: BatchConfigContract;
  scripts: VideoScriptItem[];
}

// ─── Validation Result Types ──────────────────────────────────────────────────

export type ValidationCode =
  | 'required'
  | 'type'
  | 'range'
  | 'integer'
  | 'enum'
  | 'length'
  | 'format'
  | 'mismatch'
  | 'sequence'
  | 'overflow'
  | 'state'
  | 'version';

export interface ValidationIssue {
  /** Dot/bracket path into the validated object, e.g. `scripts[2].hook`. */
  path: string;
  code: ValidationCode;
  message: string;
  severity: 'error' | 'warning';
}

export type ValidationResult<T> =
  { ok: true; value: T; warnings: ValidationIssue[] } | { ok: false; issues: ValidationIssue[] };

// ─── Defaults & Factories ─────────────────────────────────────────────────────

export const DEFAULT_OVERLAY_STYLE: Readonly<OverlayStyle> = Object.freeze({
  position: 'bottom',
  backdropStyle: 'solid-pill',
  fontScale: 1,
  textColor: '#ffffff',
  backgroundOpacity: 0.55,
});

export const DEFAULT_VOICE_CONFIG: Readonly<VoiceConfigContract> = Object.freeze({
  enabled: false,
  ttsModel: 'tts-1',
  voice: 'nova',
  speechRate: 1.05,
  sourceAudioVolume: 0.15,
  syncDurationToVoice: true,
});

export const DEFAULT_BATCH_CONFIG: Readonly<BatchConfigContract> = Object.freeze({
  videoCount: 3,
  clipDurationSec: 6,
  outputFormat: 'webm',
  aspectRatio: '9:16',
  fps: 30,
  segmentStrategy: 'evenly-spaced',
  seed: 42,
  showSafeZoneOverlay: false,
  voiceConfig: DEFAULT_VOICE_CONFIG,
});

export function createEmptyVideoScriptItem(slotIndex: number): VideoScriptItem {
  return {
    slotIndex,
    title: `Video #${slotIndex + 1}`,
    hook: '',
    body: '',
    caption: '',
    startOffsetSec: null,
    overlay: { ...DEFAULT_OVERLAY_STYLE },
  };
}
