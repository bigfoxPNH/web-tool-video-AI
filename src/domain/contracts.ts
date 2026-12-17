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

import { DEFAULT_LOCAL_TTS_BASE_URL, resolveDefaultTtsEndpoint } from './ttsConfig';

export { DEFAULT_LOCAL_TTS_BASE_URL };

export const CONTRACT_VERSION = '2.0.0' as const;
export type ContractVersion = typeof CONTRACT_VERSION;

// ─── Enumerations (runtime tuple + compile-time union) ────────────────────────

export const SUPPORTED_SOURCE_MIME_TYPES = ['video/mp4'] as const;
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

export const SUBTITLE_POSITIONS = ['bottom'] as const;
export type SubtitlePosition = (typeof SUBTITLE_POSITIONS)[number];

export const OVERLAY_BACKDROP_STYLES = ['solid-pill', 'outline-shadow', 'subtitle-bar'] as const;
export type OverlayBackdropStyle = (typeof OVERLAY_BACKDROP_STYLES)[number];

export const ANALYZED_SCENE_ROLE_TAGS = [
  'hook-candidate',
  'detail-closeup',
  'action-highlight',
  'b-roll',
  'low-quality',
] as const;
export type AnalyzedSceneRoleTag = (typeof ANALYZED_SCENE_ROLE_TAGS)[number];

export const NARRATIVE_BEAT_INTENTS = [
  'hook-impact',
  'product-closeup',
  'action-demo',
  'lifestyle-benefit',
  'cta-closing',
] as const;
export type NarrativeBeatIntent = (typeof NARRATIVE_BEAT_INTENTS)[number];

export const LOGO_POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type LogoPosition = (typeof LOGO_POSITIONS)[number];

export const MULTI_SOURCE_STRATEGIES = [
  'cross-mix-all',
  'balanced-rotation',
  'per-video-focus',
] as const;
export type MultiSourceStrategy = (typeof MULTI_SOURCE_STRATEGIES)[number];

export const TTS_PROVIDER_MODES = ['local-free', 'byok-cloud'] as const;
export type TtsProviderMode = (typeof TTS_PROVIDER_MODES)[number];

export const DEFAULT_CLOUD_TTS_BASE_URL = 'https://api.openai.com/v1';

export const TTS_VOICES = ['alloy', 'nova', 'shimmer', 'echo', 'onyx', 'fable'] as const;
export type TtsVoice = (typeof TTS_VOICES)[number];

export const MARKETING_ANGLES = [
  'pain-point',
  'honest-review',
  'comparison',
  'gift-lifestyle',
  'flash-sale-fomo',
  'feature-deep-dive',
] as const;
export type MarketingAngle = (typeof MARKETING_ANGLES)[number];

export const PRODUCT_TONE_STYLES = ['energetic-tiktok', 'expert-review', 'luxury-minimal'] as const;
export type ProductToneStyle = (typeof PRODUCT_TONE_STYLES)[number];

export const EDIT_STYLE_PRESETS = [
  'dynamic-fast',
  'cinematic-smooth',
  'viral-punch',
  'clean-minimal',
  'warm-story',
] as const;
export type EditStylePreset = (typeof EDIT_STYLE_PRESETS)[number];

export const COLOR_GRADE_PRESETS = [
  'clean-bright',
  'warm-luxury',
  'viral-contrast',
  'film-matte',
  'auto-rotate',
] as const;
export type ColorGradePreset = (typeof COLOR_GRADE_PRESETS)[number];

export const SHOT_TRANSITIONS = [
  'crossfade',
  'zoom-punch',
  'slide-left',
  'slide-up',
  'flash-cut',
  'whip-pan',
  'zoom-blur',
  'light-leak',
] as const;
export type ShotTransition = (typeof SHOT_TRANSITIONS)[number];

export const SHOT_MOTION_EFFECTS = [
  'ken-burns-in',
  'ken-burns-out',
  'pan-left',
  'pan-right',
  'static-punch',
] as const;
export type ShotMotionEffect = (typeof SHOT_MOTION_EFFECTS)[number];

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
  maxSourceAssets: 20,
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
  minShotDurationSec: 2,
  maxShotDurationSec: 4.5,
  minShotPlaybackRate: 0.75,
  maxShotPlaybackRate: 1.4,
  minFontScale: 0.5,
  maxFontScale: 2,
  minBottomMarginPct: 4,
  maxBottomMarginPct: 28,
  maxSeed: 2 ** 31 - 1,
  maxBaseUrlLength: 500,
  maxTtsModelLength: 80,
  minSpeechRate: 0.5,
  maxSpeechRate: 2,
  maxBgmFadeOutSec: 10,
  minLogoOpacity: 0.1,
  maxLogoOpacity: 1,
  minLogoScalePct: 6,
  maxLogoScalePct: 25,
  minEndCardDurationSec: 1.5,
  maxEndCardDurationSec: 3,
  maxEndCardHeadlineLength: 80,
  maxEndCardSubtextLength: 140,
  maxProductNameLength: 120,
  maxTargetAudienceLength: 200,
  maxUspLength: 200,
  maxOfferCtaLength: 220,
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

/** One detected scene inside a source MP4 with visual/audio quality scores. */
export interface AnalyzedSceneContract {
  sceneId: string;
  /** Identifies which `.mp4` source asset in a multi-source pool owns this scene (TASK-017). */
  sourceAssetId?: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  /** Motion intensity score in [0, 100]. */
  motionScore: number;
  /** Exposure / luminance balance score in [0, 100]. */
  brightnessScore: number;
  /** Edge sharpness / contrast score in [0, 100]. */
  sharpnessScore: number;
  /** Dedicated exposure balance score in [0, 100] penalizing crushed blacks & blown highlights (TASK-020). */
  exposureScore?: number;
  /** Camera stability / smooth-motion score in [0, 100] penalizing heavy shake & dead static frames (TASK-020). */
  stabilityScore?: number;
  /** Normalized 12–16 element visual color/luma signature vector in [0, 1] for deduplication (TASK-020). */
  visualSignature?: number[];
  /** Narrative intents this scene matches best based on visual characteristics (TASK-020). */
  bestForIntents?: NarrativeBeatIntent[];
  /** Audio energy score in [0, 100]. */
  audioEnergyScore: number;
  /** Composite scene quality score in [0, 100]. */
  qualityScore: number;
  roleTag: AnalyzedSceneRoleTag;
}

/** One narrative beat extracted from user script text with target timing & visual intent (TASK-020). */
export interface ScriptBeatContract {
  beatIndex: number;
  text: string;
  intent: NarrativeBeatIntent;
  targetStartSec: number;
  targetEndSec: number;
  targetDurationSec: number;
  matchedKeywords: string[];
}

/** Deep source analysis result produced locally by `sourceVideoAnalyzer.ts`. */
export interface SourceAnalysisContract {
  sourceId: string;
  durationSec: number;
  analyzedAt: string;
  sampleIntervalSec: number;
  scenes: AnalyzedSceneContract[];
  /** Detected audio energy peak timestamps in seconds (for beat-aligned cutting). */
  audioPeakTimestampsSec: number[];
  summary: {
    totalScenes: number;
    highlightScenes: number;
    filteredLowQualityScenes: number;
  };
}

// ─── 2. BatchConfigContract ───────────────────────────────────────────────────

/** Single spoken word timestamp for precision karaoke subtitle sync (TASK-021). */
export interface TtsWordTimingContract {
  text: string;
  startSec: number;
  endSec: number;
}

/** Optional AI TTS voiceover & audio-mix configuration for a batch run. */
export interface VoiceConfigContract {
  enabled: boolean;
  /** TTS source mode: local free Vietnamese server or cloud BYOK API (default `'local-free'`). */
  providerMode: TtsProviderMode;
  /** Local OpenAI-compatible TTS server Base URL (default `'http://127.0.0.1:5050/v1'`). */
  localBaseUrl: string;
  /** Cloud OpenAI-compatible BYOK Base URL (default `'https://api.openai.com/v1'`). */
  cloudBaseUrl: string;
  /** OpenAI-compatible TTS model name (default `'tts-1'`). */
  ttsModel: string;
  /** Voice preset (`alloy`, `nova`, `shimmer`, `echo`, `onyx`, `fable`). */
  voice: TtsVoice;
  /** Speech playback speed multiplier in `[LIMITS.minSpeechRate, LIMITS.maxSpeechRate]`. */
  speechRate: number;
  /** Original source video audio volume in `[0, 1]` (default `0` when AI voiceover is active to prevent source BGM clash). */
  sourceAudioVolume: number;
  /** Automatically sync rendered clip duration to the measured TTS audio duration. */
  syncDurationToVoice: boolean;
  /** Continue rendering without AI voiceover (with warning) if TTS synthesis/decode fails. */
  fallbackToNoVoiceOnError?: boolean;
}

/** Optional background music (BGM) & auto-ducking mastering configuration (TASK-014). */
export interface BgmConfigContract {
  enabled: boolean;
  /** Display name of the local `.mp3`/`.wav` BGM track stored in session/IndexedDB. */
  fileName: string | null;
  /** Normal BGM volume in `[0, 1]` (default `0.35`). */
  baseVolume: number;
  /** Ducked BGM volume during speech / high source audio energy in `[0, 1]` (default `0.12`). */
  duckedVolume: number;
  /** Smooth fade-out duration at the end of the clip, in seconds (default `1.5`). */
  fadeOutSec: number;
}

/** Optional Brand Kit Watermark Logo & CTA End-Card configuration (TASK-015). */
export interface BrandKitContract {
  logoEnabled: boolean;
  /** File name of the local PNG/WebP logo persisted in session/IndexedDB (never base64 in localStorage). */
  logoFileName?: string | null;
  logoPosition: LogoPosition;
  /** Watermark opacity in [0.1, 1.0] (default `0.75`). */
  logoOpacity: number;
  /** Logo width as % of output frame width in [6, 25] (default `14`). */
  logoScalePct: number;
  endCardEnabled: boolean;
  /** End-card display duration in [1.5, 3.0] seconds (default `2.0`). */
  endCardDurationSec: number;
  endCardHeadline: string;
  endCardSubtext: string;
  /** CSS hex color for the CTA pill/accent (`#rgb` or `#rrggbb`, default `'#FF4D4F'`). */
  endCardAccentColor: string;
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
  /** Cinema color grading preset (TASK-013). Omitted in legacy drafts → `'auto-rotate'`. */
  colorGradePreset?: ColorGradePreset;
  /** Enables automatic role-based speed ramping per shot (TASK-013, default `true`). */
  enableSpeedRamp?: boolean;
  /** Optional AI voiceover (TTS) configuration. Omitted in legacy drafts → defaults apply. */
  voiceConfig?: VoiceConfigContract;
  /** Optional background music & auto-ducking mastering config (TASK-014). */
  bgmConfig?: BgmConfigContract;
  /** Optional brand watermark logo & CTA end-card configuration (TASK-015). */
  brandKit?: BrandKitContract;
  /** Multi-source montage strategy when pooling multiple `.mp4` files (TASK-017, default `'cross-mix-all'`). */
  multiSourceStrategy?: MultiSourceStrategy;
}

// ─── 3. VideoScriptItem ───────────────────────────────────────────────────────

export interface OverlayStyle {
  position: OverlayPosition;
  /** Locked CapCut-style subtitle anchor (always `'bottom'` by default). */
  subtitlePosition: SubtitlePosition;
  /** Distance from the bottom edge as % of frame height in [4, 28] (default `8`). */
  bottomMarginPct: number;
  /** Enables per-word karaoke highlight & subtle pop-in animation (default `true`). */
  karaokeHighlight: boolean;
  /** CSS hex color for the active karaoke word (`#rgb` or `#rrggbb`, default `'#FFE033'`). */
  highlightColor: string;
  /** Visual style behind/around the overlay text. */
  backdropStyle: OverlayBackdropStyle;
  /** Multiplier applied to the base overlay font size (1 = default). */
  fontScale: number;
  /** CSS hex color (`#rgb` or `#rrggbb`). */
  textColor: string;
  /** Opacity of the text backdrop box in [0, 1]. */
  backgroundOpacity: number;
}

/** Product brief contract powering 1-Click Product-to-Batch Factory (TASK-022). */
export interface ProductBriefContract {
  productName: string;
  targetAudience: string;
  uspList: [string, string, string];
  offerCta: string;
  toneStyle: ProductToneStyle;
  autoRotateVoices: boolean;
  selectedAngles: MarketingAngle[];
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
  /** Per-video target duration in seconds. Older drafts are migrated from batch config. */
  targetDurationSec: number;
  /** Full text to analyze into hook, body captions, and CTA. */
  contentText: string;
  /** Optional manual start offset in the source video (seconds). `null` → strategy decides. */
  startOffsetSec: number | null;
  overlay: OverlayStyle;
  /** Optional marketing angle tag assigned by 1-Click Factory (TASK-022). */
  marketingAngle?: MarketingAngle;
  /** Optional per-video TTS voice override; falls back to `voiceConfig.voice` (TASK-022). */
  voiceOverride?: TtsVoice;
}

export interface SceneShotContract {
  /** Identifies which `.mp4` source asset supplies this shot in a multi-source montage (TASK-017). */
  sourceAssetId?: string;
  sourceStartSec: number;
  sourceEndSec: number;
  /** Output duration; may differ from source span when a source segment is gently retimed. */
  durationSec: number;
  playbackRate: number;
  transitionIn: ShotTransition;
  motionEffect: ShotMotionEffect;
  /** Optional analyzed scene role tag for Visual Shot Timeline badges (TASK-015). */
  roleTag?: AnalyzedSceneRoleTag;
  /** Matched narrative script beat index (TASK-020). */
  matchedBeatIndex?: number;
  /** Excerpt of the script beat matched to this shot (TASK-020). */
  matchedBeatText?: string;
  /** Narrative visual intent matched by this shot (TASK-020). */
  matchedIntent?: NarrativeBeatIntent;
  /** Quality score (0..100) of the underlying analyzed scene (TASK-020). */
  qualityScore?: number;
  /** Human-readable explanation of why the cinema director picked this shot (TASK-020). */
  selectionReason?: string;
}

export interface PlannedCaptionContract {
  kind: 'hook' | 'body' | 'cta';
  text: string;
  startSec: number;
  endSec: number;
  backdropStyle: OverlayBackdropStyle;
}

export interface VideoEditPlanContract {
  variationId: string;
  variationSignature: string;
  stylePreset: EditStylePreset;
  /** Resolved concrete cinema color grade applied to this variation (TASK-013). */
  colorGradePreset?: Exclude<ColorGradePreset, 'auto-rotate'>;
  colorFilter: {
    contrast: number;
    saturate: number;
    brightness: number;
    sepia: number;
    tone: 'warm' | 'cool' | 'neutral';
  };
  shots: SceneShotContract[];
  captions: PlannedCaptionContract[];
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
  stageLabel?: string;
  attempts: number;
  error: string | null;
  /** Explicit alias of `error` so UI components can display the exact failure reason clearly. */
  errorMessage?: string | null;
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
  /** Full pool of `.mp4` source assets for multi-source smart montage (TASK-017, up to 20). */
  sourceAssets?: SourceAssetContract[];
  /** Per-source deep analysis records keyed by `SourceAssetContract.id` (TASK-017). */
  sourceAnalyses?: Record<string, SourceAnalysisContract>;
  config: BatchConfigContract;
  scripts: VideoScriptItem[];
  /** Generated independently for each script before the manifest enters the queue. */
  editPlans?: VideoEditPlanContract[];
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
  /** Optional multi-source MP4 pool metadata restored on reload (TASK-017). */
  sourceAssets?: SourceAssetContract[];
  config: BatchConfigContract;
  scripts: VideoScriptItem[];
  /** Optional product brief persisted for 1-Click Factory (TASK-022). */
  productBrief?: ProductBriefContract;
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
  subtitlePosition: 'bottom',
  bottomMarginPct: 22,
  karaokeHighlight: true,
  highlightColor: '#FFE033',
  backdropStyle: 'solid-pill',
  fontScale: 1,
  textColor: '#ffffff',
  backgroundOpacity: 0.65,
});

export const DEFAULT_VOICE_CONFIG: Readonly<VoiceConfigContract> = Object.freeze({
  enabled: false,
  providerMode: resolveDefaultTtsEndpoint().providerMode,
  localBaseUrl: resolveDefaultTtsEndpoint().baseUrl,
  cloudBaseUrl: DEFAULT_CLOUD_TTS_BASE_URL,
  ttsModel: 'tts-1',
  voice: 'nova',
  speechRate: 1.05,
  sourceAudioVolume: 0,
  syncDurationToVoice: true,
  fallbackToNoVoiceOnError: false,
});

export const DEFAULT_BGM_CONFIG: Readonly<BgmConfigContract> = Object.freeze({
  enabled: false,
  fileName: null,
  baseVolume: 0.35,
  duckedVolume: 0.12,
  fadeOutSec: 1.5,
});

export const DEFAULT_BRAND_KIT: Readonly<BrandKitContract> = Object.freeze({
  logoEnabled: false,
  logoFileName: null,
  logoPosition: 'top-left',
  logoOpacity: 0.75,
  logoScalePct: 14,
  endCardEnabled: false,
  endCardDurationSec: 2.0,
  endCardHeadline: 'Đặt mua ngay hôm nay!',
  endCardSubtext: 'Bấm vào giỏ hàng hoặc liên kết bên dưới',
  endCardAccentColor: '#FF4D4F',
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
  colorGradePreset: 'auto-rotate',
  enableSpeedRamp: true,
  voiceConfig: DEFAULT_VOICE_CONFIG,
  bgmConfig: DEFAULT_BGM_CONFIG,
  brandKit: DEFAULT_BRAND_KIT,
  multiSourceStrategy: 'cross-mix-all',
});

export const DEFAULT_PRODUCT_BRIEF: Readonly<ProductBriefContract> = Object.freeze({
  productName: '',
  targetAudience: '',
  uspList: ['', '', ''] as [string, string, string],
  offerCta: '',
  toneStyle: 'energetic-tiktok',
  autoRotateVoices: true,
  selectedAngles: [...MARKETING_ANGLES],
});

export function createEmptyProductBrief(): ProductBriefContract {
  return {
    productName: '',
    targetAudience: '',
    uspList: ['', '', ''],
    offerCta: '',
    toneStyle: 'energetic-tiktok',
    autoRotateVoices: true,
    selectedAngles: [...MARKETING_ANGLES],
  };
}

export function createEmptyVideoScriptItem(slotIndex: number): VideoScriptItem {
  return {
    slotIndex,
    title: `Video #${slotIndex + 1}`,
    hook: '',
    body: '',
    caption: '',
    targetDurationSec: DEFAULT_BATCH_CONFIG.clipDurationSec,
    contentText: '',
    startOffsetSec: null,
    overlay: { ...DEFAULT_OVERLAY_STYLE },
  };
}
