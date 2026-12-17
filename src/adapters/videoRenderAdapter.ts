/**
 * VideoRenderAdapter — the single architectural port between `BatchQueueEngine`
 * and any rendering backend.
 *
 *  - Phase 1: `BrowserCanvasAdapter` (HTML5 `<video>` + `<canvas>` + `MediaRecorder`).
 *  - Phase 2: Remote AI Video / TTS API adapters implement this exact interface
 *             and register into `AdapterRegistry` without touching UI or DATA-CONTRACT.
 *
 * Framework-agnostic: no React or Ant Design imports.
 */
import type {
  AspectRatio,
  OutputFormat,
  SourceAnalysisContract,
  TimeSegment,
  ValidatedBatchManifest,
  VideoEditPlanContract,
  VideoScriptItem,
} from '../domain/contracts';

export interface RenderRequest {
  jobId: string;
  manifest: ValidatedBatchManifest;
  slot: Readonly<VideoScriptItem>;
  segment: Readonly<TimeSegment>;
  editPlan?: Readonly<VideoEditPlanContract>;
  /** Raw source video bytes (`File` or `Blob`) — stays local in Phase 1 (fallback when single-source). */
  source: Blob;
  /** Multi-source MP4 Blobs keyed by `SourceAssetContract.id` for cross-video montage (TASK-017). */
  sourceBlobsById?: Readonly<Record<string, Blob>>;
  /** Optional local `.mp3`/`.wav` background music Blob shared across the batch (TASK-014). */
  bgmSource?: Blob | null;
  /** Optional local `.png`/`.webp` brand watermark logo Blob (TASK-015). */
  logoSource?: Blob | null;
  /** Optional source analysis result used for audio auto-ducking windows (TASK-014). */
  sourceAnalysis?: SourceAnalysisContract | null;
  /** Optional multi-source analysis map keyed by `SourceAssetContract.id` (TASK-017). */
  sourceAnalyses?: Readonly<Record<string, SourceAnalysisContract>>;
  signal: AbortSignal;
  /** Progress callback with ratio in [0, 1]. */
  onProgress: (ratio: number, stageLabel?: string) => void;
}

export interface RenderResult {
  blob: Blob;
  /** Actual produced container/codec MIME type (e.g. `video/webm;codecs=vp9,opus`). */
  mimeType: string;
  durationSec: number;
  width: number;
  height: number;
}

export interface AdapterCapabilities {
  id: string;
  label: string;
  kind: 'browser' | 'remote';
  supportedFormats: readonly OutputFormat[];
  supportsTts: boolean;
  supportsAudioPassthrough: boolean;
  /** Recommended maximum parallel jobs for this adapter. */
  maxConcurrency: number;
}

export interface VideoRenderAdapter {
  readonly capabilities: AdapterCapabilities;
  /** Feature-detects runtime readiness (MediaRecorder, credentials, etc.). */
  isAvailable(): Promise<boolean>;
  render(request: RenderRequest): Promise<RenderResult>;
  dispose?(): void;
}

// ─── Errors ───────────────────────────────────────────────────────────────────

export class RenderAbortedError extends Error {
  constructor(message = 'Render đã bị huỷ.') {
    super(message);
    this.name = 'RenderAbortedError';
  }
}

export class RenderAdapterError extends Error {
  /** `false` signals `BatchQueueEngine` not to retry (e.g. unsupported codec). */
  readonly retryable: boolean;

  constructor(message: string, options: { retryable?: boolean; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = 'RenderAdapterError';
    this.retryable = options.retryable ?? true;
  }
}

export const isAbortError = (err: unknown): boolean =>
  err instanceof RenderAbortedError || (err instanceof DOMException && err.name === 'AbortError');

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new RenderAbortedError();
  }
}

// ─── Registry ─────────────────────────────────────────────────────────────────

export type AdapterFactory = () => VideoRenderAdapter;

export interface AdapterRegistry {
  register(id: string, factory: AdapterFactory): void;
  list(): AdapterCapabilities[];
  get(id: string): VideoRenderAdapter;
  has(id: string): boolean;
}

export function createAdapterRegistry(): AdapterRegistry {
  const factories = new Map<string, AdapterFactory>();
  const instances = new Map<string, VideoRenderAdapter>();

  const get = (id: string): VideoRenderAdapter => {
    const cached = instances.get(id);
    if (cached) return cached;
    const factory = factories.get(id);
    if (!factory) {
      throw new Error(`Không tìm thấy render adapter "${id}".`);
    }
    const instance = factory();
    instances.set(id, instance);
    return instance;
  };

  return {
    register(id, factory) {
      if (factories.has(id)) {
        throw new Error(`Adapter "${id}" đã được đăng ký.`);
      }
      factories.set(id, factory);
    },
    list: () => [...factories.keys()].map((id) => get(id).capabilities),
    get,
    has: (id) => factories.has(id),
  };
}

// ─── Shared Pure Helpers ──────────────────────────────────────────────────────

export interface OutputSize {
  width: number;
  height: number;
}

/** Encoder-friendly even dimensions per target aspect ratio. */
export function resolveOutputSize(aspectRatio: AspectRatio): OutputSize {
  switch (aspectRatio) {
    case '9:16':
      return { width: 720, height: 1280 };
    case '16:9':
      return { width: 1280, height: 720 };
    case '1:1':
      return { width: 1080, height: 1080 };
  }
}

export type OverlayCueKind = 'hook' | 'subtitle' | 'caption';

export interface OverlayCue {
  kind: OverlayCueKind;
  text: string;
  /** Seconds relative to the start of the output clip. */
  startSec: number;
  endSec: number;
}

/**
 * Converts a `VideoScriptItem` into timed overlay cues:
 *  - `hook`:     shown for the first `min(3s, 40% of clipDuration)`
 *  - `subtitle`: narration sentences distributed proportionally after the hook
 *  - `caption`:  CTA/caption shown across the entire clip
 */
export function buildOverlayTimeline(
  slot: Readonly<VideoScriptItem>,
  durationSec: number,
): OverlayCue[] {
  const cues: OverlayCue[] = [];
  const hookEnd = slot.hook ? Math.min(3, durationSec * 0.4) : 0;

  if (slot.hook) {
    cues.push({ kind: 'hook', text: slot.hook, startSec: 0, endSec: hookEnd });
  }

  const sentences = slot.body
    .split(/(?<=[.!?…])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const totalChars = sentences.reduce((sum, s) => sum + s.length, 0);
  const remainingSpan = Math.max(0, durationSec - hookEnd);
  let cursor = hookEnd;

  for (const sentence of sentences) {
    const span = totalChars > 0 ? (sentence.length / totalChars) * remainingSpan : 0;
    cues.push({ kind: 'subtitle', text: sentence, startSec: cursor, endSec: cursor + span });
    cursor += span;
  }

  if (slot.caption) {
    cues.push({ kind: 'caption', text: slot.caption, startSec: 0, endSec: durationSec });
  }

  return cues;
}

export function activeCues(cues: readonly OverlayCue[], timeSec: number): OverlayCue[] {
  return cues.filter((cue) => timeSec >= cue.startSec && timeSec < cue.endSec);
}

/** Produces a filesystem-safe output filename (Vietnamese diacritics stripped). */
export function buildOutputFileName(
  manifest: ValidatedBatchManifest,
  slot: Readonly<VideoScriptItem>,
  mimeType: string,
): string {
  const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
  const base = manifest.source.fileName
    .replace(/\.[^.]+$/u, '')
    .replace(/[^a-z0-9_-]+/giu, '-')
    .replace(/^-+|-+$/gu, '');
  const slug = slot.title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/đ/giu, 'd')
    .replace(/[^a-z0-9]+/giu, '-')
    .replace(/^-+|-+$/gu, '')
    .toLowerCase()
    .slice(0, 40);
  const index = String(slot.slotIndex + 1).padStart(2, '0');
  return `${base || 'video'}_${index}${slug ? `_${slug}` : ''}.${ext}`;
}
