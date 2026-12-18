import {
  DEFAULT_BGM_CONFIG,
  DEFAULT_BRAND_KIT,
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_VOICE_CONFIG,
  LIMITS,
  SAFE_ZONE_9_16,
  type BrandKitContract,
  type LogoPosition,
  type OverlayStyle,
  type PlannedCaptionContract,
  type SceneShotContract,
  type VideoEditPlanContract,
} from '../domain/contracts';
import {
  buildBgmGainSchedule,
  createMasteringAudioGraph,
  decodeBgmBlob,
  detectSpeechDuckingWindows,
  resolveEffectiveBgmConfig,
  type MasteringAudioGraphHandle,
} from '../services/audioMasteringService';
import {
  DEFAULT_BATCH_RENDER_FPS,
  DEFAULT_VIDEO_BITS_PER_SECOND,
  balanceSubtitleLines,
  buildWordTimedSubtitleGroups,
  drawBottomKaraokeSubtitle,
  drawTextBlock,
  drawWordTimedKaraokeSubtitle,
  findActiveTimedSubtitleGroup,
  isJsdomOrTestEnvironment,
  isRecordingSupported,
  pickRecorderMimeType,
  supportedOutputFormats,
  type BottomKaraokeSubtitleLayout,
  type TimedSubtitleGroup,
} from './browserCanvasAdapter';
import {
  TtsAdapterError,
  calibrateWordTimingsToAudioDuration,
  ensureDecodableAudioBuffer,
  synthesizeSpeechWithTtsAdapter,
  type TtsFallbackMode,
  type TtsSynthesizeResult,
} from './ttsAdapter';
import {
  RenderAbortedError,
  RenderAdapterError,
  resolveOutputSize,
  throwIfAborted,
  type AdapterCapabilities,
  type RenderRequest,
  type RenderResult,
  type VideoRenderAdapter,
} from './videoRenderAdapter';

export const PRO_EDITOR_CANVAS_ADAPTER_ID = 'pro-auto-editor';
export const PRO_EDITOR_CANVAS_ADAPTER_LABEL = 'Pro Auto-Editor (Multi-Scene & FX)';
export const PRE_SEEK_LOOKAHEAD_SEC = 0.9;
export const TRANSITION_DURATION_SEC = 0.3;
export const SHOT_READY_WAIT_MS = 250;
export const DECK_PREPARE_TIMEOUT_MS = 3000;
export const STALL_THRESHOLD_MS = 800;
export const STALL_RECOVERY_COOLDOWN_MS = 1500;
export const STALL_MIN_PROGRESS_SEC = 0.015;
export const MIN_VALID_VIDEO_BLOB_BYTES = 8192;

type CanvasCaptureVideoTrack = MediaStreamTrack & {
  requestFrame?: () => void;
};

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Proportionally normalizes a plan's shots to cover `effectiveDurationSec` cleanly
 * (TASK-023) so shot index `k/N`, render progress `%`, and audio duration stay 100% synced.
 */
export function normalizeShotsToDuration(
  shots: readonly SceneShotContract[],
  effectiveDurationSec: number,
): SceneShotContract[] {
  if (shots.length === 0) return [];
  const safeTarget = round3(Math.max(0.1, effectiveDurationSec));
  const currentTotal = shots.reduce((sum, shot) => sum + shot.durationSec, 0);
  if (!Number.isFinite(currentTotal) || currentTotal <= 0) {
    const each = round3(safeTarget / shots.length);
    let sum = 0;
    return shots.map((shot, idx) => {
      const isLast = idx === shots.length - 1;
      const d = isLast ? round3(Math.max(0.1, safeTarget - sum)) : each;
      sum = round3(sum + d);
      return { ...shot, durationSec: d };
    });
  }
  if (Math.abs(currentTotal - safeTarget) < 0.01) {
    return shots.map((shot) => ({ ...shot }));
  }

  const scale = safeTarget / currentTotal;
  let runningSum = 0;
  return shots.map((shot, idx) => {
    const isLast = idx === shots.length - 1;
    const durationSec = isLast
      ? round3(Math.max(0.1, safeTarget - runningSum))
      : round3(Math.max(0.1, shot.durationSec * scale));
    runningSum = round3(runningSum + durationSec);
    return { ...shot, durationSec };
  });
}

function normalizeCaptionsToDuration(
  captions: readonly PlannedCaptionContract[],
  planDurationSec: number,
  effectiveDurationSec: number,
): PlannedCaptionContract[] {
  if (
    captions.length === 0 ||
    !Number.isFinite(planDurationSec) ||
    planDurationSec <= 0 ||
    Math.abs(planDurationSec - effectiveDurationSec) < 0.01
  ) {
    return captions.map((caption) => ({ ...caption }));
  }
  const scale = effectiveDurationSec / planDurationSec;
  return captions.map((caption) => {
    const startSec = round3(Math.min(effectiveDurationSec, caption.startSec * scale));
    const endSec = round3(
      Math.max(startSec + 0.05, Math.min(effectiveDurationSec, caption.endSec * scale)),
    );
    return { ...caption, startSec, endSec };
  });
}

// ─── No-Seek-Storm Stall Detector (TASK-025) ──────────────────────────────────

export interface StallCheckVideoLike {
  paused: boolean;
  ended: boolean;
  readyState: number;
  seeking: boolean;
  currentTime: number;
  duration: number;
  play: () => Promise<void> | void;
}

export interface StallDetectorResult {
  safeTargetTime: number;
  recoveredPlay: boolean;
  recoveredSeek: boolean;
  stalledMs: number;
}

/**
 * Progress-based No-Seek-Storm Stall Guard (TASK-025):
 *  - Tracks `lastObservedVideoTime` and `lastProgressPerfMs`.
 *  - NEVER force-seeks when `video.currentTime` is actively advancing (even if offset from target).
 *  - Intervenes ONLY when:
 *      1) `video.paused` or `video.ended` -> calls `play()` (looping to `sourceStartSec` on EOF), OR
 *      2) `Math.abs(video.currentTime - lastObservedVideoTime) < 0.015` persists continuously
 *         for `> 800ms` AND at least `1500ms` cooldown has passed since the previous rescue.
 */
export class StallDetector {
  private lastObservedVideoTime: number | null = null;
  private lastProgressPerfMs = 0;
  private lastRecoveryPerfMs = -Infinity;
  private readonly stallThresholdMs: number;
  private readonly recoveryCooldownMs: number;
  private readonly minProgressSec: number;

  constructor(
    options: {
      stallThresholdMs?: number;
      recoveryCooldownMs?: number;
      minProgressSec?: number;
    } = {},
  ) {
    this.stallThresholdMs = options.stallThresholdMs ?? STALL_THRESHOLD_MS;
    this.recoveryCooldownMs = options.recoveryCooldownMs ?? STALL_RECOVERY_COOLDOWN_MS;
    this.minProgressSec = options.minProgressSec ?? STALL_MIN_PROGRESS_SEC;
  }

  reset(nowPerfMs: number, initialVideoTime?: number): void {
    this.lastObservedVideoTime =
      typeof initialVideoTime === 'number' && Number.isFinite(initialVideoTime)
        ? initialVideoTime
        : null;
    this.lastProgressPerfMs = nowPerfMs;
    this.lastRecoveryPerfMs = -Infinity;
  }

  check(
    video: StallCheckVideoLike,
    shot: Pick<SceneShotContract, 'sourceStartSec' | 'sourceEndSec' | 'playbackRate'>,
    shotLocalElapsedSec: number,
    nowPerfMs: number,
  ): StallDetectorResult {
    const shotSpan = Math.max(0.08, shot.sourceEndSec - shot.sourceStartSec);
    const rawOffset = Math.max(0, shotLocalElapsedSec) * Math.max(0.25, shot.playbackRate);
    const wrappedOffset = rawOffset >= shotSpan - 0.03 ? rawOffset % shotSpan : rawOffset;
    const videoDuration =
      typeof video.duration === 'number' && Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : shot.sourceEndSec;
    const maxSafeTime = Math.max(0.1, videoDuration - 0.15);
    const safeTargetTime = round3(
      Math.min(Math.max(0, shot.sourceStartSec + wrappedOffset), maxSafeTime),
    );

    const readyOk = typeof video.readyState !== 'number' || video.readyState >= 2;
    let recoveredPlay = false;
    let recoveredSeek = false;

    const currentVideoTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    if (this.lastObservedVideoTime === null) {
      this.lastObservedVideoTime = currentVideoTime;
      this.lastProgressPerfMs = nowPerfMs;
    } else if (Math.abs(currentVideoTime - this.lastObservedVideoTime) >= this.minProgressSec) {
      // Video is progressing smoothly — reset stall timer and never interrupt playback.
      this.lastObservedVideoTime = currentVideoTime;
      this.lastProgressPerfMs = nowPerfMs;
    }

    const stalledMs = Math.max(0, nowPerfMs - this.lastProgressPerfMs);

    if (readyOk && (video.paused || video.ended)) {
      if (video.ended) {
        const loopStart = round3(Math.min(Math.max(0, shot.sourceStartSec), maxSafeTime));
        video.currentTime = loopStart;
        this.lastObservedVideoTime = loopStart;
        this.lastProgressPerfMs = nowPerfMs;
      }
      recoveredPlay = true;
      try {
        void Promise.resolve(video.play()).catch(() => undefined);
      } catch {
        /* ignore synchronous play rejection */
      }
      return { safeTargetTime, recoveredPlay, recoveredSeek, stalledMs };
    }

    const cooldownElapsed = nowPerfMs - this.lastRecoveryPerfMs >= this.recoveryCooldownMs;
    if (readyOk && video.seeking !== true && stalledMs > this.stallThresholdMs && cooldownElapsed) {
      const nextStep = currentVideoTime + 0.08;
      const withinShot = nextStep <= Math.min(shot.sourceEndSec - 0.05, maxSafeTime);
      const nudgeTime = round3(Math.min(maxSafeTime, withinShot ? nextStep : safeTargetTime));
      video.currentTime = nudgeTime;
      recoveredSeek = true;
      recoveredPlay = true;
      this.lastRecoveryPerfMs = nowPerfMs;
      this.lastObservedVideoTime = nudgeTime;
      this.lastProgressPerfMs = nowPerfMs;
      try {
        void Promise.resolve(video.play()).catch(() => undefined);
      } catch {
        /* ignore synchronous play rejection */
      }
    }

    return { safeTargetTime, recoveredPlay, recoveredSeek, stalledMs };
  }
}

// ─── Clean Resource Teardown (TASK-025) ───────────────────────────────────────

export interface RenderResourcesBag {
  recorder?: Pick<
    MediaRecorder,
    'state' | 'stop' | 'ondataavailable' | 'onstop' | 'onerror'
  > | null;
  streams?: ReadonlyArray<Pick<MediaStream, 'getTracks'> | null | undefined>;
  tracks?: ReadonlyArray<Pick<MediaStreamTrack, 'stop'> | null | undefined>;
  videos?: ReadonlyArray<
    | (Pick<HTMLVideoElement, 'pause' | 'removeAttribute' | 'load'> & { remove?: () => void })
    | null
    | undefined
  >;
  objectUrls?: ReadonlyArray<string>;
  audioNodes?: ReadonlyArray<{ disconnect?: () => void } | null | undefined>;
  masteringGraph?: Pick<MasteringAudioGraphHandle, 'stop'> | null;
  audioContext?: Pick<AudioContext, 'close'> | null;
  renderHost?: HTMLElement | { remove?: () => void } | null;
  extraDisposers?: ReadonlyArray<() => void>;
}

/**
 * Unconditionally tears down 100% of render resources (MediaRecorder, tracks/streams,
 * Deck A/B `<video>` elements, temporary ObjectURLs, Web Audio nodes/context, and
 * hidden DOM render host) to guarantee zero decoder/memory leaks across batch videos.
 */
export async function teardownRenderResources(resources: RenderResourcesBag): Promise<void> {
  if (resources.recorder) {
    try {
      resources.recorder.ondataavailable = null;
      resources.recorder.onstop = null;
      resources.recorder.onerror = null;
      if (resources.recorder.state !== 'inactive') {
        resources.recorder.stop();
      }
    } catch {
      /* ignore recorder cleanup error */
    }
  }

  if (resources.masteringGraph) {
    try {
      resources.masteringGraph.stop();
    } catch {
      /* ignore mastering stop error */
    }
  }

  for (const node of resources.audioNodes ?? []) {
    try {
      node?.disconnect?.();
    } catch {
      /* ignore disconnect error */
    }
  }

  const uniqueTracks = new Set<Pick<MediaStreamTrack, 'stop'>>();
  for (const track of resources.tracks ?? []) {
    if (track) uniqueTracks.add(track);
  }
  for (const stream of resources.streams ?? []) {
    try {
      for (const track of stream?.getTracks?.() ?? []) {
        uniqueTracks.add(track);
      }
    } catch {
      /* ignore stream track enumeration error */
    }
  }
  for (const track of uniqueTracks) {
    try {
      track.stop();
    } catch {
      /* ignore track stop error */
    }
  }

  for (const video of resources.videos ?? []) {
    if (!video) continue;
    try {
      video.pause();
    } catch {
      /* ignore */
    }
    try {
      video.removeAttribute('src');
    } catch {
      /* ignore */
    }
    try {
      video.load();
    } catch {
      /* ignore */
    }
    try {
      video.remove?.();
    } catch {
      /* ignore */
    }
  }

  for (const url of resources.objectUrls ?? []) {
    try {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    } catch {
      /* ignore */
    }
  }

  for (const dispose of [...(resources.extraDisposers ?? [])].reverse()) {
    try {
      dispose();
    } catch {
      /* ignore */
    }
  }

  if (resources.audioContext) {
    try {
      await Promise.resolve(resources.audioContext.close()).catch(() => undefined);
    } catch {
      /* ignore */
    }
  }

  if (resources.renderHost) {
    try {
      if (typeof resources.renderHost.remove === 'function') {
        resources.renderHost.remove();
      } else if ('parentNode' in resources.renderHost && resources.renderHost.parentNode) {
        resources.renderHost.parentNode.removeChild(resources.renderHost);
      }
    } catch {
      /* ignore */
    }
  }
}

// ─── Anti-Black-Screen Verification Gate (TASK-025) ───────────────────────────

export interface RenderedVideoVerificationResult {
  valid: boolean;
  reason?: string;
  width?: number;
  height?: number;
  durationSec?: number;
}

function isNonBrowserTestRuntime(): boolean {
  if (isJsdomOrTestEnvironment()) return true;
  if (typeof navigator !== 'undefined' && /node\.js|vitest/i.test(navigator.userAgent)) {
    return true;
  }
  if (typeof HTMLVideoElement === 'undefined') return true;
  return false;
}

function waitForEventBounded(
  target: EventTarget,
  events: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<'event' | 'timeout' | 'error'> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: 'event' | 'timeout' | 'error') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const evt of events) {
        target.removeEventListener(evt, onEvent);
      }
      target.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onEvent = () => finish('event');
    const onError = () => finish('error');
    const onAbort = () => finish('error');
    const timer = setTimeout(() => finish('timeout'), timeoutMs);

    for (const evt of events) {
      target.addEventListener(evt, onEvent, { once: true });
    }
    target.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Self-verifies a rendered video `Blob` to catch blank / black-screen encoder failures
 * before delivering it to the user (TASK-025).
 *  - Returns `{ valid: true }` safely in Node/jsdom environments where real video decode is unavailable.
 *  - In real browsers: checks `blob.size > 8192`, decodes into a temporary `<video>` (timeout `2500ms`),
 *    confirms `videoWidth > 0 && videoHeight > 0`, seeks to `min(1.0, duration * 0.25)`, draws onto a
 *    `32×32` probe canvas, checks pixel luminance (`luma > 3` or any non-black pixel), and cleans up.
 */
export async function verifyRenderedVideoBlob(
  blob: Blob,
  options: { timeoutMs?: number; minBytes?: number } = {},
): Promise<RenderedVideoVerificationResult> {
  if (
    isNonBrowserTestRuntime() ||
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return { valid: true };
  }

  const minBytes = options.minBytes ?? MIN_VALID_VIDEO_BLOB_BYTES;
  const timeoutMs = options.timeoutMs ?? 2500;

  if (blob.size <= minBytes) {
    return {
      valid: false,
      reason: `Dung lượng video quá nhỏ (${blob.size} bytes <= ${minBytes} bytes).`,
    };
  }

  const probeUrl = URL.createObjectURL(blob);
  const probeVideo = document.createElement('video');
  probeVideo.muted = true;
  probeVideo.playsInline = true;
  probeVideo.preload = 'auto';

  try {
    const loadPromise = waitForEventBounded(probeVideo, ['loadeddata', 'canplay'], timeoutMs);
    probeVideo.src = probeUrl;
    const loadOutcome = await loadPromise;

    if (loadOutcome === 'error') {
      return { valid: false, reason: 'Trình duyệt không giải mã được video thành phẩm.' };
    }

    const width = probeVideo.videoWidth;
    const height = probeVideo.videoHeight;
    if (!(width > 0 && height > 0)) {
      return {
        valid: false,
        reason: 'Video thành phẩm không có kích thước khung hình hợp lệ (0×0).',
        width,
        height,
      };
    }

    const rawDuration = probeVideo.duration;
    const durationSec =
      Number.isFinite(rawDuration) && rawDuration > 0 ? round3(rawDuration) : undefined;
    const probeTimeSec =
      durationSec !== undefined ? round3(Math.min(1.0, Math.max(0.05, durationSec * 0.25))) : 0.25;

    if (Math.abs(probeVideo.currentTime - probeTimeSec) >= 0.02) {
      const seekPromise = waitForEventBounded(
        probeVideo,
        ['seeked'],
        Math.min(1200, Math.max(400, timeoutMs / 2)),
      );
      probeVideo.currentTime = probeTimeSec;
      await seekPromise;
    }

    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 32;
    probeCanvas.height = 32;
    const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
    if (!probeCtx) {
      return { valid: true, width, height, durationSec };
    }

    probeCtx.fillStyle = '#000';
    probeCtx.fillRect(0, 0, 32, 32);
    probeCtx.drawImage(probeVideo, 0, 0, 32, 32);

    if (typeof probeCtx.getImageData !== 'function') {
      return { valid: true, width, height, durationSec };
    }

    const pixels = probeCtx.getImageData(0, 0, 32, 32).data;
    const pixelCount = Math.max(1, Math.floor(pixels.length / 4));
    let lumaSum = 0;
    let hasNonBlackPixel = false;
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i] ?? 0;
      const g = pixels[i + 1] ?? 0;
      const b = pixels[i + 2] ?? 0;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      lumaSum += luma;
      if (r > 8 || g > 8 || b > 8) {
        hasNonBlackPixel = true;
      }
    }
    const avgLuma = lumaSum / pixelCount;
    if (avgLuma <= 3 && !hasNonBlackPixel) {
      return {
        valid: false,
        reason: `Phát hiện video đen toàn màn hình (độ sáng TB ${avgLuma.toFixed(1)}).`,
        width,
        height,
        durationSec,
      };
    }

    return { valid: true, width, height, durationSec };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : 'Lỗi kiểm định video thành phẩm.',
    };
  } finally {
    try {
      probeVideo.pause();
      probeVideo.removeAttribute('src');
      probeVideo.load();
      probeVideo.remove?.();
    } catch {
      /* ignore probe cleanup */
    }
    try {
      URL.revokeObjectURL(probeUrl);
    } catch {
      /* ignore */
    }
  }
}

// ─── Deck Preparation & Easing Helpers ────────────────────────────────────────

function waitUntilVideoPlayable(
  video: HTMLVideoElement,
  signal: AbortSignal,
  maxWaitMs = SHOT_READY_WAIT_MS,
): Promise<void> {
  if (isVideoFrameReady(video) || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('canplay', onDone);
      video.removeEventListener('loadeddata', onDone);
      signal.removeEventListener('abort', onDone);
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    const timer = setTimeout(onDone, maxWaitMs);
    video.addEventListener('canplay', onDone, { once: true });
    video.addEventListener('loadeddata', onDone, { once: true });
    signal.addEventListener('abort', onDone, { once: true });
  });
}

interface BroadcastDeck {
  id: 'deckA' | 'deckB';
  video: HTMLVideoElement;
  loadedSourceId: string | null;
  loadedUrl: string | null;
  preparedShotIndex: number | null;
  preparePromise: Promise<void> | null;
}

async function prepareDeckForShot(params: {
  deck: BroadcastDeck;
  shot: SceneShotContract;
  shotIndex: number;
  sourceId: string;
  sourceUrl: string;
  signal: AbortSignal;
  timeoutMs?: number;
}): Promise<void> {
  const { deck, shot, shotIndex, sourceId, sourceUrl, signal } = params;
  const timeoutMs = params.timeoutMs ?? DECK_PREPARE_TIMEOUT_MS;
  throwIfAborted(signal);

  const video = deck.video;
  video.pause();

  if (deck.loadedUrl !== sourceUrl) {
    deck.loadedSourceId = sourceId;
    deck.loadedUrl = sourceUrl;
    const loadedPromise = waitForEventBounded(video, ['loadeddata', 'canplay'], timeoutMs, signal);
    video.src = sourceUrl;
    const outcome = await loadedPromise;
    throwIfAborted(signal);
    if (outcome === 'error') {
      throw new RenderAdapterError('Không đọc được dữ liệu video MP4.', { retryable: false });
    }
  }

  const clampedRate = Math.max(
    LIMITS.minShotPlaybackRate,
    Math.min(LIMITS.maxShotPlaybackRate, shot.playbackRate),
  );
  video.playbackRate = clampedRate;

  const videoDuration =
    typeof video.duration === 'number' && Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : shot.sourceEndSec;
  const maxSafeStart = Math.max(0, videoDuration - 0.15);
  const targetStartSec = round3(Math.min(Math.max(0, shot.sourceStartSec), maxSafeStart));

  if (Math.abs(video.currentTime - targetStartSec) >= 0.02) {
    const seekPromise = waitForEventBounded(video, ['seeked'], timeoutMs, signal);
    video.currentTime = targetStartSec;
    await seekPromise;
    throwIfAborted(signal);
  }

  if (typeof video.readyState === 'number' && video.readyState < 2) {
    await waitUntilVideoPlayable(video, signal, Math.min(timeoutMs, 1000));
    throwIfAborted(signal);
  }

  // Keep standby deck paused cleanly at exact shot start frame until switched live.
  video.pause();
  deck.preparedShotIndex = shotIndex;
}

/** Smooth cubic in-out easing used for Ken Burns motion & Hook reveal (TASK-020). */
export function easeInOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped < 0.5 ? 4 * clamped * clamped * clamped : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
}

/** Snappy cubic ease-out curve used for 60fps Canvas2D transitions (TASK-025). */
export function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - clamped, 3);
}

/** Checks whether a `<video>` element currently holds a decoded non-seeking frame. */
export function isVideoFrameReady(
  video: Pick<HTMLVideoElement, 'videoWidth' | 'videoHeight' | 'seeking' | 'readyState'>,
): boolean {
  if (video.videoWidth <= 0 || video.videoHeight <= 0) return false;
  if (video.seeking === true) return false;
  if (typeof video.readyState === 'number' && video.readyState < 2) return false;
  return true;
}

/** Returns the deduplicated ordered list of `sourceAssetId`s referenced by a plan's shots. */
export function resolveUniqueShotSourceIds(
  plan: Readonly<VideoEditPlanContract>,
  primarySourceId: string,
): string[] {
  const ids: string[] = [];
  for (const shot of plan.shots) {
    const id = shot.sourceAssetId || primarySourceId;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids.length > 0 ? ids : [primarySourceId];
}

/**
 * Gates multi-source / dual-deck `<video>` audio channels so ONLY the active deck
 * emits sound while standby channels stay muted at gain `0` (TASK-017 & TASK-025).
 */
export function switchActiveSourceAudio(
  sourceGains: ReadonlyMap<string, { gain: { value: number } }>,
  activeSourceId: string,
  activeVolume: number,
): void {
  const safeVol = Math.min(1, Math.max(0, activeVolume));
  for (const [id, node] of sourceGains) {
    node.gain.value = id === activeSourceId ? safeVol : 0;
  }
}

export interface ProEditorCanvasAdapterOptions {
  fallbackMode?: 'auto' | 'always' | 'never';
  mediaTimeoutMs?: number;
  videoBitsPerSecond?: number;
  ttsFallbackMode?: TtsFallbackMode;
  fetchImpl?: typeof fetch;
  storageOverride?: Storage | null;
  /** Optional verification hook override (defaults to `verifyRenderedVideoBlob`). */
  verifyBlob?: (blob: Blob) => Promise<RenderedVideoVerificationResult>;
}

function planForRequest(req: RenderRequest): VideoEditPlanContract {
  if (req.editPlan) return req.editPlan;
  const durationSec = req.slot.targetDurationSec;
  const sourceSpan = Math.min(durationSec, req.manifest.source.durationSec);
  return {
    variationId: `legacy-${req.slot.slotIndex + 1}`,
    variationSignature: `legacy-${req.slot.slotIndex + 1}`,
    stylePreset: 'clean-minimal',
    colorFilter: { contrast: 1, saturate: 1, brightness: 1, sepia: 0, tone: 'neutral' },
    shots: [
      {
        sourceStartSec: req.segment.startSec,
        sourceEndSec: Math.min(req.manifest.source.durationSec, req.segment.startSec + sourceSpan),
        durationSec,
        playbackRate: Math.max(
          LIMITS.minShotPlaybackRate,
          Math.min(LIMITS.maxShotPlaybackRate, sourceSpan / durationSec),
        ),
        transitionIn: 'crossfade',
        motionEffect: 'static-punch',
      },
    ],
    captions: [],
  };
}

// ─── Watermark & CTA End-Card ─────────────────────────────────────────────────

export interface WatermarkRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes Safe-Zone-aware placement for the brand watermark logo (TASK-015).
 * On vertical 9:16 frames, automatically stays clear of TikTok/Shopee top (15%),
 * bottom (25%), and right (15%) UI overlays.
 */
export function computeWatermarkRect(params: {
  canvasWidth: number;
  canvasHeight: number;
  logoWidth: number;
  logoHeight: number;
  position: LogoPosition;
  scalePct: number;
}): WatermarkRect {
  const { canvasWidth, canvasHeight, logoWidth, logoHeight, position, scalePct } = params;
  const clampedScale = Math.min(LIMITS.maxLogoScalePct, Math.max(LIMITS.minLogoScalePct, scalePct));
  const drawWidth = Math.round(canvasWidth * (clampedScale / 100));
  const aspect = logoWidth > 0 && logoHeight > 0 ? logoHeight / logoWidth : 1;
  const drawHeight = Math.max(16, Math.round(drawWidth * aspect));

  const isVertical916 = canvasHeight > canvasWidth * 1.3;
  const padLeft = Math.round(canvasWidth * 0.045);
  const padRight = Math.round(
    canvasWidth * (isVertical916 ? (SAFE_ZONE_9_16.rightPct + 3) / 100 : 0.045),
  );
  const padTop = Math.round(
    canvasHeight * (isVertical916 ? (SAFE_ZONE_9_16.topPct + 2) / 100 : 0.045),
  );
  const padBottom = Math.round(
    canvasHeight * (isVertical916 ? (SAFE_ZONE_9_16.bottomPct + 3) / 100 : 0.05),
  );

  const x =
    position === 'top-right' || position === 'bottom-right'
      ? Math.max(padLeft, canvasWidth - padRight - drawWidth)
      : padLeft;
  const y =
    position === 'bottom-left' || position === 'bottom-right'
      ? Math.max(padTop, canvasHeight - padBottom - drawHeight)
      : padTop;

  return { x, y, width: drawWidth, height: drawHeight };
}

/** Draws the brand watermark logo onto the canvas frame with Safe-Zone awareness. */
export function drawWatermarkLogo(
  ctx: CanvasRenderingContext2D,
  logoImage: CanvasImageSource & { width: number; height: number },
  canvasWidth: number,
  canvasHeight: number,
  brandKit: Readonly<BrandKitContract>,
): WatermarkRect | null {
  if (!brandKit.logoEnabled) return null;
  const rect = computeWatermarkRect({
    canvasWidth,
    canvasHeight,
    logoWidth: logoImage.width || 128,
    logoHeight: logoImage.height || 128,
    position: brandKit.logoPosition,
    scalePct: brandKit.logoScalePct,
  });

  ctx.save();
  ctx.globalAlpha = Math.min(
    LIMITS.maxLogoOpacity,
    Math.max(LIMITS.minLogoOpacity, brandKit.logoOpacity),
  );
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = 8;
  ctx.drawImage(logoImage, rect.x, rect.y, rect.width, rect.height);
  ctx.restore();
  return rect;
}

/**
 * Draws the luxury dark frosted CTA End-Card over the final `endCardDurationSec`
 * seconds of the video (TASK-015).
 */
export function drawCtaEndCard(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  elapsedInEndCardSec: number,
  endCardDurationSec: number,
  brandKit: Readonly<BrandKitContract>,
  logoImage?: (CanvasImageSource & { width: number; height: number }) | null,
): boolean {
  if (!brandKit.endCardEnabled || elapsedInEndCardSec < 0 || endCardDurationSec <= 0) {
    return false;
  }

  const fadeIn = Math.min(1, Math.max(0, elapsedInEndCardSec / 0.35));
  const pulse = 1 + Math.sin(elapsedInEndCardSec * Math.PI * 2.2) * 0.025;

  ctx.save();
  ctx.globalAlpha = fadeIn;

  ctx.fillStyle = 'rgba(10, 12, 20, 0.78)';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const glow = ctx.createRadialGradient(
    canvasWidth / 2,
    canvasHeight * 0.45,
    canvasWidth * 0.05,
    canvasWidth / 2,
    canvasHeight * 0.45,
    Math.max(canvasWidth, canvasHeight) * 0.6,
  );
  glow.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0.45)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  let cursorY = canvasHeight * 0.38;
  if (logoImage && brandKit.logoEnabled) {
    const logoW = Math.round(canvasWidth * 0.22);
    const ratio = logoImage.width > 0 ? logoImage.height / logoImage.width : 1;
    const logoH = Math.max(24, Math.round(logoW * ratio));
    ctx.drawImage(logoImage, (canvasWidth - logoW) / 2, cursorY - logoH - 28, logoW, logoH);
    cursorY += 16;
  }

  const headlinePx = Math.round(canvasHeight * 0.042);
  drawTextBlock(ctx, brandKit.endCardHeadline || DEFAULT_BRAND_KIT.endCardHeadline, canvasWidth, {
    anchor: 'center',
    anchorY: cursorY,
    backdropStyle: 'outline-shadow',
    fontPx: headlinePx,
    bold: true,
    color: '#ffffff',
    backgroundOpacity: 0,
    alpha: fadeIn,
  });

  if (brandKit.endCardSubtext.trim()) {
    drawTextBlock(ctx, brandKit.endCardSubtext, canvasWidth, {
      anchor: 'center',
      anchorY: cursorY + headlinePx * 1.9,
      backdropStyle: 'outline-shadow',
      fontPx: Math.round(canvasHeight * 0.026),
      bold: false,
      color: '#e6e8f0',
      backgroundOpacity: 0,
      alpha: fadeIn * 0.92,
    });
  }

  const buttonW = Math.round(canvasWidth * 0.62);
  const buttonH = Math.round(canvasHeight * 0.068);
  const buttonCenterY = cursorY + headlinePx * 3.8;
  ctx.save();
  ctx.translate(canvasWidth / 2, buttonCenterY);
  ctx.scale(pulse, pulse);
  ctx.fillStyle = brandKit.endCardAccentColor || DEFAULT_BRAND_KIT.endCardAccentColor;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 18;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(-buttonW / 2, -buttonH / 2, buttonW, buttonH, buttonH / 2);
  } else {
    ctx.rect(-buttonW / 2, -buttonH / 2, buttonW, buttonH);
  }
  ctx.fill();

  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 ${Math.round(buttonH * 0.38)}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.fillText('XEM NGAY', 0, 0);
  ctx.restore();

  ctx.restore();
  return true;
}

async function loadLogoBitmap(logoBlob: Blob): Promise<{
  image: CanvasImageSource & { width: number; height: number };
  dispose: () => void;
} | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(logoBlob);
      return { image: bitmap, dispose: () => bitmap.close() };
    } catch {
      /* fall through to HTMLImageElement */
    }
  }
  if (typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  const url = URL.createObjectURL(logoBlob);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ image: img, dispose: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

// ─── 60fps-Friendly Video Layer, Color Grading & Overlays (TASK-025) ──────────

/**
 * Lightweight Canvas2D color grading tint overlay (TASK-025).
 * Replaces heavy `ctx.filter = ...` inside the render loop so frame draw time stays < 6ms.
 */
function applyColorGradeTint(
  ctx: CanvasRenderingContext2D,
  colorFilter: Readonly<VideoEditPlanContract['colorFilter']>,
  width: number,
  height: number,
): void {
  ctx.save();
  if (colorFilter.brightness > 1.02) {
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.12, (colorFilter.brightness - 1) * 0.65)})`;
    ctx.fillRect(0, 0, width, height);
  } else if (colorFilter.brightness < 0.98) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.22, (1 - colorFilter.brightness) * 0.8)})`;
    ctx.fillRect(0, 0, width, height);
  }

  if (colorFilter.tone === 'warm' || colorFilter.sepia > 0.05) {
    const warmAlpha = Math.min(
      0.14,
      (colorFilter.tone === 'warm' ? 0.06 : 0) + colorFilter.sepia * 0.32,
    );
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = `rgba(255, 188, 112, ${warmAlpha})`;
    ctx.fillRect(0, 0, width, height);
  } else if (colorFilter.tone === 'cool') {
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = 'rgba(116, 168, 232, 0.08)';
    ctx.fillRect(0, 0, width, height);
  }

  if (colorFilter.contrast > 1.15) {
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.08, (colorFilter.contrast - 1.1) * 0.35)})`;
    ctx.fillRect(0, 0, width, height);
  } else if (colorFilter.contrast < 0.98) {
    // Subtle lifted matte shadows for `film-matte`
    ctx.globalCompositeOperation = 'lighten';
    ctx.fillStyle = 'rgba(22, 26, 36, 0.16)';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();
}

function drawVideoBaseLayer(params: {
  ctx: CanvasRenderingContext2D;
  video: HTMLVideoElement;
  lastGoodFrame: HTMLCanvasElement | null;
  width: number;
  height: number;
  shot: SceneShotContract;
  elapsedSec: number;
  plan: VideoEditPlanContract;
  safeMode: boolean;
}): void {
  const { ctx, video, lastGoodFrame, width, height, shot, elapsedSec, plan, safeMode } = params;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);

  // Frame-Safety Guard: if activeVideo has no decoded frame yet or is seeking, draw lastGoodFrameCanvas.
  const frameReady = isVideoFrameReady(video);
  let drawableSource: CanvasImageSource | null = null;
  let sourceWidth = 0;
  let sourceHeight = 0;

  if (frameReady) {
    drawableSource = video;
    sourceWidth = video.videoWidth;
    sourceHeight = video.videoHeight;
    if (lastGoodFrame) {
      const backupCtx = lastGoodFrame.getContext('2d');
      if (backupCtx) {
        if (lastGoodFrame.width !== width) lastGoodFrame.width = width;
        if (lastGoodFrame.height !== height) lastGoodFrame.height = height;
        backupCtx.drawImage(video, 0, 0, width, height);
      }
    }
  } else if (lastGoodFrame && lastGoodFrame.width > 0 && lastGoodFrame.height > 0) {
    drawableSource = lastGoodFrame;
    sourceWidth = lastGoodFrame.width;
    sourceHeight = lastGoodFrame.height;
  }

  if (!drawableSource || sourceWidth === 0 || sourceHeight === 0) return;

  const cover = Math.max(width / sourceWidth, height / sourceHeight);
  const progress = Math.min(1, Math.max(0, elapsedSec / Math.max(0.05, shot.durationSec)));
  const eased = easeInOutCubic(progress);
  const zoom = safeMode
    ? 1
    : shot.motionEffect === 'ken-burns-in'
      ? 1 + eased * 0.05
      : shot.motionEffect === 'ken-burns-out'
        ? 1.05 - eased * 0.05
        : shot.motionEffect === 'static-punch'
          ? 1.03
          : 1;
  const pan = safeMode
    ? 0
    : shot.motionEffect === 'pan-left'
      ? (0.5 - eased) * width * 0.05
      : shot.motionEffect === 'pan-right'
        ? (eased - 0.5) * width * 0.05
        : 0;
  const drawnWidth = sourceWidth * cover * zoom;
  const drawnHeight = sourceHeight * cover * zoom;

  ctx.drawImage(
    drawableSource,
    (width - drawnWidth) / 2 + pan,
    (height - drawnHeight) / 2,
    drawnWidth,
    drawnHeight,
  );

  if (!safeMode) {
    applyColorGradeTint(ctx, plan.colorFilter, width, height);
  }
}

function drawOverlaysAndBranding(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  timelineSec: number;
  totalDurationSec: number;
  plan: VideoEditPlanContract;
  overlay: Readonly<OverlayStyle>;
  brandKit: Readonly<BrandKitContract>;
  logoImage: (CanvasImageSource & { width: number; height: number }) | null;
  timedSubtitleGroups: readonly TimedSubtitleGroup[];
  subtitleClockSec: number;
  safeMode: boolean;
}): void {
  const {
    ctx,
    width,
    height,
    timelineSec,
    totalDurationSec,
    plan,
    overlay,
    brandKit,
    logoImage,
    timedSubtitleGroups,
    subtitleClockSec,
    safeMode,
  } = params;

  const hasWordTimings = timedSubtitleGroups.length > 0;
  const activeCaptions = plan.captions.filter((caption) => {
    if (hasWordTimings && caption.kind !== 'hook') return false;
    const effectiveEnd = caption.kind === 'hook' ? Math.min(caption.endSec, 2.8) : caption.endSec;
    return timelineSec >= caption.startSec && timelineSec < effectiveEnd;
  });
  activeCaptions.forEach((caption) =>
    drawPlannedCaption(ctx, caption, width, height, timelineSec, overlay),
  );

  // TASK-021 & TASK-023: Precision word-timed karaoke phrases locked to ttsElapsedSec.
  if (hasWordTimings) {
    const activeGroup = findActiveTimedSubtitleGroup(timedSubtitleGroups, subtitleClockSec);
    if (activeGroup) {
      const fontScale = overlay.fontScale ?? DEFAULT_OVERLAY_STYLE.fontScale;
      const safeMargin = overlay.bottomMarginPct ?? DEFAULT_OVERLAY_STYLE.bottomMarginPct;
      drawWordTimedKaraokeSubtitle(ctx, activeGroup, subtitleClockSec, width, height, {
        bottomMarginPct: safeMargin,
        backdropStyle: overlay.backdropStyle ?? DEFAULT_OVERLAY_STYLE.backdropStyle,
        fontPx: height * 0.034 * fontScale,
        bold: true,
        textColor: overlay.textColor ?? DEFAULT_OVERLAY_STYLE.textColor,
        highlightColor: overlay.highlightColor ?? DEFAULT_OVERLAY_STYLE.highlightColor,
        karaokeHighlight: overlay.karaokeHighlight ?? DEFAULT_OVERLAY_STYLE.karaokeHighlight,
        backgroundOpacity: Math.max(
          0.55,
          overlay.backgroundOpacity ?? DEFAULT_OVERLAY_STYLE.backgroundOpacity,
        ),
        alpha: 1,
        maxLines: 2,
      });
    }
  }

  if (!safeMode) {
    const vignette = ctx.createRadialGradient(
      width / 2,
      height / 2,
      Math.min(width, height) * 0.2,
      width / 2,
      height / 2,
      Math.max(width, height) * 0.72,
    );
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(1, 'rgba(0,0,0,0.24)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
  }

  if (logoImage && brandKit.logoEnabled) {
    drawWatermarkLogo(ctx, logoImage, width, height, brandKit);
  }

  const endCardStartSec = Math.max(0, totalDurationSec - brandKit.endCardDurationSec);
  if (brandKit.endCardEnabled && timelineSec >= endCardStartSec) {
    drawCtaEndCard(
      ctx,
      width,
      height,
      timelineSec - endCardStartSec,
      brandKit.endCardDurationSec,
      brandKit,
      logoImage,
    );
  }
}

/**
 * Renders one planned caption cue (TASK-012 & TASK-021):
 *  - Broadcast Hook (0s – 2.8s): positioned cleanly in the top 1/3 safe zone (~17.5% height),
 *    compact font, max 2 balanced lines (orphan-free), rounded pill & smooth `easeInOutCubic` reveal.
 *  - Body/CTA subtitles lock to the bottom (`textBaseline = 'bottom'`) at
 *    `height * (1 - bottomMarginPct / 100)`, max 2 balanced lines, with per-word karaoke highlight.
 */
export function drawPlannedCaption(
  ctx: CanvasRenderingContext2D,
  caption: PlannedCaptionContract,
  width: number,
  height: number,
  elapsedSec: number,
  overlay: Readonly<OverlayStyle> = DEFAULT_OVERLAY_STYLE,
): BottomKaraokeSubtitleLayout | null {
  const effectiveEndSec = caption.kind === 'hook' ? Math.min(caption.endSec, 2.8) : caption.endSec;
  if (elapsedSec < caption.startSec || elapsedSec >= effectiveEndSec) {
    return null;
  }

  const fontScale = overlay.fontScale ?? DEFAULT_OVERLAY_STYLE.fontScale;

  if (caption.kind === 'hook') {
    const fadeIn = easeInOutCubic((elapsedSec - caption.startSec) / 0.28);
    const fadeOut = easeInOutCubic((effectiveEndSec - elapsedSec) / 0.32);
    const alpha = Math.min(fadeIn, fadeOut);
    const popScale = 0.96 + 0.04 * fadeIn;
    const anchorY = height * 0.175;
    const fontPx = height * 0.032 * fontScale;
    const maxWidth = width * 0.78;

    ctx.save();
    ctx.globalAlpha = Math.min(1, Math.max(0, alpha));
    ctx.font = `800 ${fontPx}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const lines = balanceSubtitleLines(ctx, caption.text, maxWidth, 2);
    const lineHeight = fontPx * 1.28;
    const padX = fontPx * 0.65;
    const padY = fontPx * 0.42;
    const widest = Math.max(...lines.map((line) => ctx.measureText(line).width), 0);
    const boxW = Math.min(maxWidth + padX * 2, widest + padX * 2);
    const boxH = lines.length * lineHeight + padY * 2;
    const boxLeft = (width - boxW) / 2;
    const boxTop = anchorY;

    ctx.translate(width / 2, boxTop + boxH / 2);
    ctx.scale(popScale, popScale);
    ctx.translate(-width / 2, -(boxTop + boxH / 2));

    ctx.fillStyle = `rgba(12, 14, 22, ${Math.max(0.68, overlay.backgroundOpacity)})`;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(boxLeft, boxTop, boxW, boxH, fontPx * 0.45);
    } else {
      ctx.rect(boxLeft, boxTop, boxW, boxH);
    }
    ctx.fill();

    ctx.lineWidth = Math.max(2.5, fontPx * 0.12);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
    ctx.fillStyle = overlay.highlightColor ?? DEFAULT_OVERLAY_STYLE.highlightColor;
    lines.forEach((line, idx) => {
      const y = boxTop + padY + lineHeight * (idx + 0.5);
      ctx.strokeText(line, width / 2, y);
      ctx.fillText(line, width / 2, y);
    });
    ctx.restore();
    return null;
  }

  const fadeIn = Math.min(1, Math.max(0, (elapsedSec - caption.startSec) / 0.16));
  const fadeOut = Math.min(1, Math.max(0, (effectiveEndSec - elapsedSec) / 0.2));
  const alpha = Math.min(fadeIn, fadeOut);

  return drawBottomKaraokeSubtitle(ctx, caption.text, width, height, {
    bottomMarginPct: overlay.bottomMarginPct ?? DEFAULT_OVERLAY_STYLE.bottomMarginPct,
    backdropStyle: overlay.backdropStyle ?? caption.backdropStyle,
    fontPx: height * 0.034 * fontScale,
    bold: true,
    textColor: overlay.textColor ?? DEFAULT_OVERLAY_STYLE.textColor,
    highlightColor: overlay.highlightColor ?? DEFAULT_OVERLAY_STYLE.highlightColor,
    karaokeHighlight: overlay.karaokeHighlight ?? DEFAULT_OVERLAY_STYLE.karaokeHighlight,
    backgroundOpacity: overlay.backgroundOpacity ?? DEFAULT_OVERLAY_STYLE.backgroundOpacity,
    alpha,
    elapsedInCueSec: Math.max(0, elapsedSec - caption.startSec),
    cueDurationSec: Math.max(0.1, effectiveEndSec - caption.startSec),
  });
}

/**
 * Draws a 60fps-friendly Canvas2D cinema transition from static `previous` outgoing frame
 * onto the active incoming frame (TASK-025):
 *  - ZERO `ctx.filter = 'blur(...)'` calls inside the render loop (eliminates Chrome Windows FPS drops).
 *  - Uses snappy `easeOutCubic` curves, ghost-alpha motion streaks for `whip-pan`,
 *    multi-layer zoom-fade for `zoom-blur`, and `'screen'`/`'lighter'` gradient sweep for `light-leak`.
 */
export function drawTransition(
  ctx: CanvasRenderingContext2D,
  previous: HTMLCanvasElement,
  transition: SceneShotContract['transitionIn'],
  progress: number,
  width: number,
  height: number,
  _unusedScratch?: HTMLCanvasElement | null,
): void {
  const clamped = Math.min(1, Math.max(0, progress));
  const eased = easeOutCubic(clamped);

  ctx.save();
  if (transition === 'crossfade') {
    ctx.globalAlpha = Math.max(0, 1 - eased);
    ctx.drawImage(previous, 0, 0, width, height);
  } else if (transition === 'zoom-punch') {
    const scale = 1 + eased * 0.24;
    ctx.globalAlpha = Math.max(0, 1 - eased);
    ctx.drawImage(
      previous,
      (width - width * scale) / 2,
      (height - height * scale) / 2,
      width * scale,
      height * scale,
    );
  } else if (transition === 'slide-left') {
    ctx.drawImage(previous, -width * eased, 0, width, height);
  } else if (transition === 'slide-up') {
    ctx.drawImage(previous, 0, -height * eased, width, height);
  } else if (transition === 'whip-pan') {
    const offset = -width * eased;
    const streakAlpha = Math.sin(clamped * Math.PI);
    ctx.globalAlpha = Math.max(0, 1 - eased * 0.92);
    ctx.drawImage(previous, offset, 0, width, height);
    // Ghost-alpha motion streaks (GPU-friendly replacement for ctx.filter blur)
    ctx.globalAlpha = streakAlpha * 0.24;
    ctx.drawImage(previous, offset - width * 0.055, 0, width, height);
    ctx.globalAlpha = streakAlpha * 0.16;
    ctx.drawImage(previous, offset - width * 0.11, 0, width, height);
    ctx.globalAlpha = streakAlpha * 0.18;
    ctx.drawImage(previous, offset + width * 0.05, 0, width, height);
  } else if (transition === 'zoom-blur') {
    const scale = 1 + eased * 0.36;
    const haloAlpha = Math.sin(clamped * Math.PI);
    ctx.globalAlpha = Math.max(0, 1 - eased);
    ctx.drawImage(
      previous,
      (width - width * scale) / 2,
      (height - height * scale) / 2,
      width * scale,
      height * scale,
    );
    // Concentric zoom-fade echoes without expensive blur filters
    const halo1 = 1 + eased * 0.48;
    ctx.globalAlpha = haloAlpha * 0.22;
    ctx.drawImage(
      previous,
      (width - width * halo1) / 2,
      (height - height * halo1) / 2,
      width * halo1,
      height * halo1,
    );
    const halo2 = 1 + eased * 0.6;
    ctx.globalAlpha = haloAlpha * 0.12;
    ctx.drawImage(
      previous,
      (width - width * halo2) / 2,
      (height - height * halo2) / 2,
      width * halo2,
      height * halo2,
    );
  } else if (transition === 'light-leak') {
    ctx.globalAlpha = Math.max(0, 1 - eased);
    ctx.drawImage(previous, 0, 0, width, height);

    const intensity = Math.sin(clamped * Math.PI);
    const sweepX = width * (clamped * 1.4 - 0.2);
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = Math.min(1, intensity * 0.9);
    const leakGradient = ctx.createLinearGradient(
      sweepX - width * 0.45,
      0,
      sweepX + width * 0.45,
      height,
    );
    leakGradient.addColorStop(0, 'rgba(255, 110, 20, 0)');
    leakGradient.addColorStop(0.35, 'rgba(255, 138, 32, 0.72)');
    leakGradient.addColorStop(0.55, 'rgba(255, 214, 92, 0.95)');
    leakGradient.addColorStop(0.75, 'rgba(255, 152, 48, 0.55)');
    leakGradient.addColorStop(1, 'rgba(255, 110, 20, 0)');
    ctx.fillStyle = leakGradient;
    ctx.fillRect(0, 0, width, height);

    const flare = ctx.createRadialGradient(
      sweepX,
      height * 0.35,
      width * 0.04,
      sweepX,
      height * 0.35,
      Math.max(width, height) * 0.55,
    );
    flare.addColorStop(0, 'rgba(255, 244, 196, 0.85)');
    flare.addColorStop(1, 'rgba(255, 140, 24, 0)');
    ctx.fillStyle = flare;
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.fillStyle = `rgba(255,255,255,${Math.max(0, 1 - clamped * 4)})`;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();
}

function createFallbackResult(
  req: RenderRequest,
  plan: VideoEditPlanContract,
  width: number,
  height: number,
): RenderResult {
  const durationSec = plan.shots.reduce((sum, shot) => sum + shot.durationSec, 0);
  const mimeType = req.manifest.config.outputFormat === 'mp4' ? 'video/mp4' : 'video/webm';
  const bgmConfig = resolveEffectiveBgmConfig(req.manifest.config.bgmConfig ?? DEFAULT_BGM_CONFIG);
  const brandKit: BrandKitContract = { ...DEFAULT_BRAND_KIT, ...req.manifest.config.brandKit };
  const voiceConfig = { ...DEFAULT_VOICE_CONFIG, ...req.manifest.config.voiceConfig };
  const effectiveVoice = req.slot.voiceOverride ?? voiceConfig.voice;
  const duckingWindows =
    bgmConfig.enabled && req.bgmSource
      ? detectSpeechDuckingWindows({
          targetDurationSec: durationSec,
          hasTtsVoice: voiceConfig.enabled,
          captions: plan.captions,
          shots: plan.shots,
          sourceAnalysis: req.sourceAnalysis,
        })
      : [];
  const bgmSchedule =
    bgmConfig.enabled && req.bgmSource
      ? buildBgmGainSchedule({
          targetDurationSec: durationSec,
          bgmConfig,
          duckingWindows,
        })
      : [];
  const usedSourceAssetIds = resolveUniqueShotSourceIds(plan, req.manifest.source.id);
  const descriptor = JSON.stringify({
    fallback: true,
    adapter: PRO_EDITOR_CANVAS_ADAPTER_ID,
    jobId: req.jobId,
    variationId: plan.variationId,
    variationSignature: plan.variationSignature,
    colorGradePreset: plan.colorGradePreset,
    usedSourceAssetIds,
    multiSourceCount: usedSourceAssetIds.length,
    shots: plan.shots,
    captions: plan.captions,
    durationSec,
    effectiveVoice,
    sourceBytes: req.source.size,
    bgmEnabled: bgmConfig.enabled && Boolean(req.bgmSource),
    bgmSchedule,
    brandKit: {
      logoEnabled: brandKit.logoEnabled && Boolean(req.logoSource),
      logoPosition: brandKit.logoPosition,
      endCardEnabled: brandKit.endCardEnabled,
      endCardDurationSec: brandKit.endCardDurationSec,
    },
  });
  const header =
    mimeType === 'video/mp4'
      ? new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])
      : new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
  return {
    blob: new Blob([header, descriptor], { type: mimeType }),
    mimeType,
    durationSec,
    width,
    height,
  };
}

function pickSafeModeMimeType(hasAudio: boolean): string | null {
  if (!isRecordingSupported()) return null;
  const safeOrder = ['video/webm;codecs=vp8,opus', 'video/webm'];
  const matched = safeOrder.find((candidate) => MediaRecorder.isTypeSupported(candidate));
  return matched ?? pickRecorderMimeType('webm', { hasAudio });
}

function createHiddenRenderHost(): HTMLDivElement | null {
  if (
    typeof document === 'undefined' ||
    !document.body ||
    typeof document.body.appendChild !== 'function' ||
    typeof document.createElement !== 'function'
  ) {
    return null;
  }
  const host = document.createElement('div');
  if (!host || typeof host.appendChild !== 'function') return null;
  if (host.style) {
    host.style.position = 'fixed';
    host.style.left = '-9999px';
    host.style.top = '0';
    host.style.width = '2px';
    host.style.height = '2px';
    host.style.opacity = '0.001';
    host.style.pointerEvents = 'none';
    host.style.overflow = 'hidden';
    host.style.zIndex = '-1';
  }
  document.body.appendChild(host);
  return host;
}

function createDeckVideoElement(renderHost: HTMLDivElement | null): HTMLVideoElement {
  const video = document.createElement('video');
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.muted = true;
  if (renderHost && typeof renderHost.appendChild === 'function') {
    try {
      renderHost.appendChild(video);
    } catch {
      /* ignore mock DOM append failures */
    }
  }
  return video;
}

function requestTrackFrame(track: MediaStreamTrack | undefined): void {
  const captureTrack = track as CanvasCaptureVideoTrack | undefined;
  if (captureTrack && typeof captureTrack.requestFrame === 'function') {
    try {
      captureTrack.requestFrame();
    } catch {
      /* ignore requestFrame errors */
    }
  }
}

export class ProEditorCanvasAdapter implements VideoRenderAdapter {
  readonly capabilities: AdapterCapabilities = {
    id: PRO_EDITOR_CANVAS_ADAPTER_ID,
    label: PRO_EDITOR_CANVAS_ADAPTER_LABEL,
    kind: 'browser',
    supportedFormats: supportedOutputFormats(),
    supportsTts: true,
    supportsAudioPassthrough: true,
    maxConcurrency: 1,
  };

  private readonly options: {
    fallbackMode: 'auto' | 'always' | 'never';
    mediaTimeoutMs: number;
    videoBitsPerSecond: number;
    ttsFallbackMode?: TtsFallbackMode;
    fetchImpl?: typeof fetch;
    storageOverride?: Storage | null;
    verifyBlob: (blob: Blob) => Promise<RenderedVideoVerificationResult>;
  };

  constructor(options: ProEditorCanvasAdapterOptions = {}) {
    this.options = {
      fallbackMode: options.fallbackMode ?? 'auto',
      mediaTimeoutMs: options.mediaTimeoutMs ?? 15_000,
      videoBitsPerSecond: options.videoBitsPerSecond ?? DEFAULT_VIDEO_BITS_PER_SECOND,
      ttsFallbackMode: options.ttsFallbackMode,
      fetchImpl: options.fetchImpl,
      storageOverride: options.storageOverride,
      verifyBlob: options.verifyBlob ?? verifyRenderedVideoBlob,
    };
  }

  private shouldUseFallback(): boolean {
    if (this.options.fallbackMode === 'always') return true;
    if (this.options.fallbackMode === 'never') return false;
    return !isRecordingSupported() && isJsdomOrTestEnvironment();
  }

  async isAvailable(): Promise<boolean> {
    return this.shouldUseFallback() || pickRecorderMimeType('webm') !== null;
  }

  async render(req: RenderRequest): Promise<RenderResult> {
    const { manifest, slot, source, signal, onProgress } = req;
    throwIfAborted(signal);
    if (
      manifest.source.mimeType !== 'video/mp4' ||
      !manifest.source.fileName.toLowerCase().endsWith('.mp4') ||
      source.type.toLowerCase() !== 'video/mp4'
    ) {
      throw new RenderAdapterError('Pro Auto-Editor chỉ chấp nhận video nguồn .mp4 (video/mp4).', {
        retryable: false,
      });
    }
    if (manifest.sourceAssets) {
      for (const asset of manifest.sourceAssets) {
        if (asset.mimeType !== 'video/mp4' || !asset.fileName.toLowerCase().endsWith('.mp4')) {
          throw new RenderAdapterError(
            `Video nguồn "${asset.fileName}" không phải định dạng .mp4 (video/mp4).`,
            { retryable: false },
          );
        }
      }
    }
    if (req.sourceBlobsById) {
      for (const [assetId, blob] of Object.entries(req.sourceBlobsById)) {
        if (blob.type && blob.type.toLowerCase() !== 'video/mp4') {
          throw new RenderAdapterError(
            `Dữ liệu nguồn "${assetId}" chỉ chấp nhận video/mp4 (nhận ${blob.type}).`,
            { retryable: false },
          );
        }
      }
    }

    const plan = planForRequest(req);
    const durationSec = plan.shots.reduce((sum, shot) => sum + shot.durationSec, 0);
    if (Math.abs(durationSec - slot.targetDurationSec) > 0.001) {
      throw new RenderAdapterError('Tổng thời lượng kế hoạch cảnh không khớp thời lượng video.', {
        retryable: false,
      });
    }
    const { width, height } = resolveOutputSize(manifest.config.aspectRatio);
    onProgress(0.02, 'Đang phân tích nội dung & lập cảnh');

    if (this.shouldUseFallback()) {
      for (let step = 1; step <= 8; step += 1) {
        throwIfAborted(signal);
        const ratio = 0.05 + step * 0.1;
        const shotIndex = Math.min(plan.shots.length, Math.ceil((ratio * plan.shots.length) / 0.9));
        onProgress(ratio, `Đang dựng cảnh ${shotIndex}/${plan.shots.length} & chuyển cảnh`);
        await Promise.resolve();
      }
      throwIfAborted(signal);
      onProgress(0.95, 'Đang hoàn thiện file video');
      const result = createFallbackResult(req, plan, width, height);
      onProgress(1, 'Hoàn tất');
      return result;
    }

    if (!pickRecorderMimeType(manifest.config.outputFormat, { hasAudio: true })) {
      throw new RenderAdapterError('Trình duyệt không hỗ trợ MediaRecorder cho video.', {
        retryable: false,
      });
    }

    // Synthesize TTS once outside the retry loop so Safe Mode retry reuses audio without extra HTTP calls.
    const voiceConfig = { ...DEFAULT_VOICE_CONFIG, ...manifest.config.voiceConfig };
    let cachedTts: TtsSynthesizeResult | null = null;
    if (voiceConfig.enabled && slot.contentText.trim()) {
      const effectiveVoice = slot.voiceOverride ?? voiceConfig.voice;
      onProgress(0.08, `Đang tổng hợp giọng đọc AI (${effectiveVoice})`);
      try {
        cachedTts = await synthesizeSpeechWithTtsAdapter({
          input: slot.contentText,
          model: voiceConfig.ttsModel,
          voice: effectiveVoice,
          speed: voiceConfig.speechRate,
          providerMode: voiceConfig.providerMode,
          localBaseUrl: voiceConfig.localBaseUrl,
          cloudBaseUrl: voiceConfig.cloudBaseUrl,
          storageOverride: this.options.storageOverride,
          fetchImpl: this.options.fetchImpl,
          fallbackMode: this.options.ttsFallbackMode,
          signal,
        });
      } catch (ttsErr) {
        if (
          signal.aborted ||
          ttsErr instanceof RenderAbortedError ||
          (ttsErr instanceof TtsAdapterError && ttsErr.code === 'aborted')
        ) {
          throw new RenderAbortedError();
        }
        const msg = ttsErr instanceof Error ? ttsErr.message : String(ttsErr);
        if (voiceConfig.fallbackToNoVoiceOnError) {
          cachedTts = null;
          onProgress(0.09, `Cảnh báo TTS (${msg}) — tiếp tục dựng không giọng AI`);
        } else if (ttsErr instanceof RenderAdapterError) {
          throw ttsErr;
        } else if (ttsErr instanceof TtsAdapterError) {
          throw new RenderAdapterError(msg, { retryable: ttsErr.retryable, cause: ttsErr });
        } else {
          throw new RenderAdapterError(`Lỗi tổng hợp giọng đọc AI: ${msg}`, {
            retryable: false,
            cause: ttsErr,
          });
        }
      }
    }

    const firstResult = await this.renderOnce({
      req,
      plan,
      durationSec,
      width,
      height,
      cachedTts,
      safeMode: false,
    });

    onProgress(0.97, 'Đang kiểm định chất lượng hình ảnh');
    const firstVerification = await this.options.verifyBlob(firstResult.blob);
    if (firstVerification.valid) {
      onProgress(1, 'Hoàn tất');
      return firstResult;
    }

    throwIfAborted(signal);
    onProgress(
      0.12,
      `Phát hiện lỗi khung hình (${firstVerification.reason ?? 'khung đen'}) — dựng lại Safe Mode…`,
    );

    const safeResult = await this.renderOnce({
      req,
      plan,
      durationSec,
      width,
      height,
      cachedTts,
      safeMode: true,
    });

    onProgress(0.98, 'Đang kiểm định lại video Safe Mode');
    const safeVerification = await this.options.verifyBlob(safeResult.blob);
    if (!safeVerification.valid) {
      throw new RenderAdapterError(
        `Video thành phẩm không đạt kiểm định chống màn hình đen sau Safe Mode (${safeVerification.reason ?? 'khung hình đen'}).`,
        { retryable: true },
      );
    }

    onProgress(1, 'Hoàn tất (Safe Mode)');
    return safeResult;
  }

  private async renderOnce(params: {
    req: RenderRequest;
    plan: VideoEditPlanContract;
    durationSec: number;
    width: number;
    height: number;
    cachedTts: TtsSynthesizeResult | null;
    safeMode: boolean;
  }): Promise<RenderResult> {
    const { req, plan, durationSec, width, height, cachedTts, safeMode } = params;
    const { manifest, slot, source, signal, onProgress } = req;
    const voiceConfig = { ...DEFAULT_VOICE_CONFIG, ...manifest.config.voiceConfig };
    const bgmConfig = resolveEffectiveBgmConfig(manifest.config.bgmConfig ?? DEFAULT_BGM_CONFIG);
    const brandKit: BrandKitContract = { ...DEFAULT_BRAND_KIT, ...manifest.config.brandKit };

    const objectUrls: string[] = [];
    const streams: MediaStream[] = [];
    const tracks: MediaStreamTrack[] = [];
    const videos: HTMLVideoElement[] = [];
    const audioNodes: Array<{ disconnect?: () => void }> = [];
    const extraDisposers: Array<() => void> = [];
    let renderHost: HTMLDivElement | null = null;
    let audioContext: AudioContext | null = null;
    let masteringGraph: MasteringAudioGraphHandle | null = null;
    let recorder: MediaRecorder | null = null;

    try {
      throwIfAborted(signal);

      // 1. Hidden DOM host prevents Chrome from throttling offscreen <video>/<canvas> decoding.
      renderHost = createHiddenRenderHost();

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      if (renderHost && typeof renderHost.appendChild === 'function') {
        try {
          renderHost.appendChild(canvas);
        } catch {
          /* ignore mock DOM append */
        }
      }
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new RenderAdapterError('Không khởi tạo được Canvas 2D context.', {
          retryable: false,
        });
      }

      const outgoingFrameCanvas = document.createElement('canvas');
      outgoingFrameCanvas.width = width;
      outgoingFrameCanvas.height = height;
      const outgoingFrameCtx = outgoingFrameCanvas.getContext('2d');
      if (!outgoingFrameCtx) {
        throw new RenderAdapterError('Không khởi tạo được bộ đệm khung hình chuyển cảnh.', {
          retryable: false,
        });
      }

      const lastGoodFrameCanvas = document.createElement('canvas');
      lastGoodFrameCanvas.width = width;
      lastGoodFrameCanvas.height = height;

      // 2. Map every unique sourceAssetId to a temporary ObjectURL owned by this job.
      const neededSourceIds = resolveUniqueShotSourceIds(plan, manifest.source.id);
      const sourceUrlByAssetId = new Map<string, string>();
      for (const sourceId of neededSourceIds) {
        const blob = req.sourceBlobsById?.[sourceId] ?? source;
        const url = URL.createObjectURL(blob);
        sourceUrlByAssetId.set(sourceId, url);
        objectUrls.push(url);
      }

      // 3. Allocate EXACTLY 2 reusable Broadcast A/B video decks regardless of source file count.
      const deckA: BroadcastDeck = {
        id: 'deckA',
        video: createDeckVideoElement(renderHost),
        loadedSourceId: null,
        loadedUrl: null,
        preparedShotIndex: null,
        preparePromise: null,
      };
      const deckB: BroadcastDeck = {
        id: 'deckB',
        video: createDeckVideoElement(renderHost),
        loadedSourceId: null,
        loadedUrl: null,
        preparedShotIndex: null,
        preparePromise: null,
      };
      videos.push(deckA.video, deckB.video);

      // 4. Decode TTS & BGM audio buffers.
      let ttsBuffer: AudioBuffer | null = null;
      let timedSubtitleGroups: TimedSubtitleGroup[] = [];
      let bgmBuffer: AudioBuffer | null = null;

      if (cachedTts) {
        let rawWordTimings = cachedTts.wordTimings ?? [];
        if (typeof AudioContext !== 'undefined') {
          audioContext = new AudioContext();
          const decodable = ensureDecodableAudioBuffer(cachedTts.audioData, cachedTts.mimeType);
          try {
            ttsBuffer = await audioContext.decodeAudioData(decodable.audioData.slice(0));
          } catch (decodeErr) {
            throw new RenderAdapterError(
              `Lỗi giải mã âm thanh TTS (decodeAudioData — ${decodable.mimeType}): ${decodeErr instanceof Error ? decodeErr.message : String(decodeErr)}`,
              { retryable: false, cause: decodeErr },
            );
          }
        }
        if (rawWordTimings.length > 0) {
          if (ttsBuffer && Number.isFinite(ttsBuffer.duration) && ttsBuffer.duration > 0) {
            rawWordTimings = calibrateWordTimingsToAudioDuration(
              rawWordTimings,
              ttsBuffer.duration,
            );
          }
          timedSubtitleGroups = buildWordTimedSubtitleGroups(rawWordTimings, 3, 5);
        }
      }

      if (bgmConfig.enabled && req.bgmSource && typeof AudioContext !== 'undefined') {
        onProgress(0.09, 'Đang giải mã nhạc nền & lập lịch Auto-Ducking');
        audioContext ??= new AudioContext();
        const decodedBgm = await decodeBgmBlob(req.bgmSource, audioContext);
        bgmBuffer = decodedBgm.buffer;
      }

      // Synchronize output duration & shot pacing with actual decoded TTS length.
      const effectiveDurationSec =
        voiceConfig.enabled &&
        voiceConfig.syncDurationToVoice &&
        ttsBuffer &&
        Number.isFinite(ttsBuffer.duration) &&
        ttsBuffer.duration > 0
          ? round3(
              Math.max(
                LIMITS.minClipDurationSec,
                Math.min(LIMITS.maxClipDurationSec, ttsBuffer.duration),
              ),
            )
          : durationSec;
      const effectiveShots = normalizeShotsToDuration(plan.shots, effectiveDurationSec);
      const effectivePlan: VideoEditPlanContract = {
        ...plan,
        shots: effectiveShots,
        captions: normalizeCaptionsToDuration(plan.captions, durationSec, effectiveDurationSec),
      };

      // 5. Capture canvas stream at steady broadcast FPS (24–30fps; 24fps in Safe Mode).
      const renderFps = safeMode
        ? 24
        : Math.min(30, Math.max(24, manifest.config.fps || DEFAULT_BATCH_RENDER_FPS));
      const canvasStream = canvas.captureStream(renderFps);
      streams.push(canvasStream);
      const videoTracks = canvasStream.getVideoTracks();
      const primaryVideoTrack = videoTracks[0];
      tracks.push(...videoTracks);
      const audioTracks: MediaStreamTrack[] = [];

      // 6. Audio graph: skip createMediaElementSource completely when original audio volume <= 0.001.
      const effectiveOriginalVolume =
        voiceConfig.enabled && Boolean(ttsBuffer) ? voiceConfig.sourceAudioVolume : 1;
      const needOriginalVideoAudio = effectiveOriginalVolume > 0.001;
      const sourceGainsById = new Map<string, GainNode>();

      if (
        typeof AudioContext !== 'undefined' &&
        (voiceConfig.enabled ||
          Boolean(bgmBuffer) ||
          needOriginalVideoAudio ||
          videoTracks.length > 0)
      ) {
        try {
          audioContext ??= new AudioContext();
          const audioDest = audioContext.createMediaStreamDestination();
          streams.push(audioDest.stream);

          let sourceMixBus: GainNode | null = null;
          if (needOriginalVideoAudio) {
            sourceMixBus = audioContext.createGain();
            sourceMixBus.gain.value = 1;
            audioNodes.push(sourceMixBus);
            for (const deck of [deckA, deckB]) {
              try {
                const mediaSource = audioContext.createMediaElementSource(deck.video);
                const perDeckGain = audioContext.createGain();
                perDeckGain.gain.value = 0;
                mediaSource.connect(perDeckGain);
                perDeckGain.connect(sourceMixBus);
                audioNodes.push(mediaSource, perDeckGain);
                sourceGainsById.set(deck.id, perDeckGain);
                deck.video.muted = false;
              } catch {
                deck.video.muted = true;
              }
            }
          } else {
            // Default AI TTS mode: mute decks directly and skip createMediaElementSource.
            deckA.video.muted = true;
            deckB.video.muted = true;
          }

          const duckingWindows = detectSpeechDuckingWindows({
            targetDurationSec: effectiveDurationSec,
            hasTtsVoice: Boolean(ttsBuffer),
            ttsDurationSec: ttsBuffer?.duration,
            captions: effectivePlan.captions,
            shots: effectiveShots,
            sourceAnalysis: req.sourceAnalysis,
          });
          masteringGraph = createMasteringAudioGraph({
            audioContext,
            destination: audioDest,
            targetDurationSec: effectiveDurationSec,
            bgmConfig,
            bgmBuffer,
            duckingWindows,
            sourceAudioNode: sourceGainsById.size > 0 ? sourceMixBus : null,
            sourceVolume: 1,
            ttsBuffer,
            ttsPlaybackRate: 1,
          });
          audioNodes.push(masteringGraph.compressor);
          if (masteringGraph.ttsGain) audioNodes.push(masteringGraph.ttsGain);
          if (masteringGraph.bgmGain) audioNodes.push(masteringGraph.bgmGain);

          const destAudioTracks = audioDest.stream.getAudioTracks();
          audioTracks.push(...destAudioTracks);
          tracks.push(...destAudioTracks);
        } catch (error) {
          throw new RenderAdapterError(
            'Không thể trộn âm thanh nguồn, nhạc nền và giọng đọc TTS.',
            { cause: error, retryable: false },
          );
        }
      } else {
        deckA.video.muted = true;
        deckB.video.muted = true;
      }

      let logoImage: (CanvasImageSource & { width: number; height: number }) | null = null;
      if (brandKit.logoEnabled && req.logoSource) {
        const loadedLogo = await loadLogoBitmap(req.logoSource);
        if (loadedLogo) {
          logoImage = loadedLogo.image;
          extraDisposers.push(loadedLogo.dispose);
        }
      }

      const recorderMimeType = safeMode
        ? pickSafeModeMimeType(audioTracks.length > 0)
        : pickRecorderMimeType(manifest.config.outputFormat, {
            hasAudio: audioTracks.length > 0,
          });
      if (!recorderMimeType) {
        throw new RenderAdapterError('Trình duyệt không hỗ trợ MediaRecorder cho video.', {
          retryable: false,
        });
      }

      const combinedStream = new MediaStream([...videoTracks, ...audioTracks]);
      streams.push(combinedStream);
      const activeRecorder = new MediaRecorder(combinedStream, {
        mimeType: recorderMimeType,
        videoBitsPerSecond: safeMode
          ? Math.min(this.options.videoBitsPerSecond, 2_500_000)
          : this.options.videoBitsPerSecond,
      });
      recorder = activeRecorder;
      const chunks: Blob[] = [];
      activeRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };

      const resolveShotSource = (shot: SceneShotContract): { sourceId: string; url: string } => {
        const sourceId = shot.sourceAssetId ?? manifest.source.id;
        const url = sourceUrlByAssetId.get(sourceId) ?? sourceUrlByAssetId.get(manifest.source.id)!;
        return { sourceId, url };
      };

      // 7. Pre-load & pre-seek Shot #0 on Deck A, then paint Keyframe 0 BEFORE MediaRecorder.start().
      let activeDeck: BroadcastDeck = deckA;
      let standbyDeck: BroadcastDeck = deckB;
      const firstShot = effectiveShots[0];
      if (firstShot) {
        const { sourceId, url } = resolveShotSource(firstShot);
        await prepareDeckForShot({
          deck: activeDeck,
          shot: firstShot,
          shotIndex: 0,
          sourceId,
          sourceUrl: url,
          signal,
          timeoutMs: Math.min(this.options.mediaTimeoutMs, DECK_PREPARE_TIMEOUT_MS),
        });
        if (sourceGainsById.size > 0) {
          switchActiveSourceAudio(sourceGainsById, activeDeck.id, effectiveOriginalVolume);
        }

        // Paint Keyframe 0 (video + color grade + Hook/Overlay + Watermark) before starting recorder.
        drawVideoBaseLayer({
          ctx,
          video: activeDeck.video,
          lastGoodFrame: lastGoodFrameCanvas,
          width,
          height,
          shot: firstShot,
          elapsedSec: 0,
          plan: effectivePlan,
          safeMode,
        });
        drawOverlaysAndBranding({
          ctx,
          width,
          height,
          timelineSec: 0,
          totalDurationSec: effectiveDurationSec,
          plan: effectivePlan,
          overlay: slot.overlay,
          brandKit,
          logoImage,
          timedSubtitleGroups,
          subtitleClockSec: 0,
          safeMode,
        });
        requestTrackFrame(primaryVideoTrack);
      }

      if (audioContext && audioContext.state === 'suspended') {
        await audioContext.resume();
      }
      activeRecorder.start(250);

      let ttsStartAudioTime: number | null = null;
      if (audioContext && masteringGraph) {
        if (audioContext.state === 'suspended') {
          await audioContext.resume();
        }
        ttsStartAudioTime = audioContext.currentTime + 0.05;
        masteringGraph.start(ttsStartAudioTime);
      }

      // 8. Execute shot timeline with strict single-playing-video discipline (Broadcast A/B Switcher).
      const stallDetector = new StallDetector();
      const frameIntervalMs = 1000 / renderFps;
      let outputElapsed = 0;

      for (let shotIndex = 0; shotIndex < effectiveShots.length; shotIndex += 1) {
        throwIfAborted(signal);
        const shot = effectiveShots[shotIndex]!;
        const nextShot = effectiveShots[shotIndex + 1] ?? null;

        if (shotIndex > 0) {
          // Swap standby (already pre-seeked) into active deck.
          const prevDeck = activeDeck;
          activeDeck = standbyDeck;
          standbyDeck = prevDeck;
          standbyDeck.video.pause();

          if (activeDeck.preparePromise) {
            await activeDeck.preparePromise.catch(() => undefined);
            activeDeck.preparePromise = null;
          }
          if (activeDeck.preparedShotIndex !== shotIndex) {
            const { sourceId, url } = resolveShotSource(shot);
            await prepareDeckForShot({
              deck: activeDeck,
              shot,
              shotIndex,
              sourceId,
              sourceUrl: url,
              signal,
              timeoutMs: Math.min(this.options.mediaTimeoutMs, DECK_PREPARE_TIMEOUT_MS),
            });
          }
          if (sourceGainsById.size > 0) {
            switchActiveSourceAudio(sourceGainsById, activeDeck.id, effectiveOriginalVolume);
          }
        }

        const effectiveRate = Math.max(
          LIMITS.minShotPlaybackRate,
          Math.min(LIMITS.maxShotPlaybackRate, shot.playbackRate),
        );
        activeDeck.video.playbackRate = effectiveRate;
        await activeDeck.video.play().catch(async () => {
          activeDeck.video.muted = true;
          await activeDeck.video.play().catch(() => undefined);
        });

        // Immediately begin background pre-load & pre-seek of Shot k+1 on standbyDeck (remains paused).
        if (nextShot) {
          const { sourceId: nextSourceId, url: nextSourceUrl } = resolveShotSource(nextShot);
          standbyDeck.preparedShotIndex = null;
          standbyDeck.preparePromise = prepareDeckForShot({
            deck: standbyDeck,
            shot: nextShot,
            shotIndex: shotIndex + 1,
            sourceId: nextSourceId,
            sourceUrl: nextSourceUrl,
            signal,
            timeoutMs: Math.min(this.options.mediaTimeoutMs, DECK_PREPARE_TIMEOUT_MS),
          }).catch(() => undefined);
        }

        const shotStartPerf = performance.now();
        const shotStartAudio =
          audioContext && audioContext.state === 'running' ? audioContext.currentTime : null;
        stallDetector.reset(shotStartPerf, activeDeck.video.currentTime);

        await new Promise<void>((resolve, reject) => {
          let rafId = 0;
          let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
          let finished = false;
          let lastDrawnPerfMs = -Infinity;

          const clearScheduled = () => {
            if (rafId) {
              cancelAnimationFrame(rafId);
              rafId = 0;
            }
            if (fallbackTimer !== null) {
              clearTimeout(fallbackTimer);
              fallbackTimer = null;
            }
          };

          const cleanupAndResolve = () => {
            if (finished) return;
            finished = true;
            clearScheduled();
            signal.removeEventListener('abort', onAbort);
            resolve();
          };

          const onAbort = () => {
            if (finished) return;
            finished = true;
            clearScheduled();
            reject(new RenderAbortedError());
          };

          const scheduleNextFrame = () => {
            if (finished) return;
            clearScheduled();
            rafId = requestAnimationFrame((now) => {
              rafId = 0;
              if (fallbackTimer !== null) {
                clearTimeout(fallbackTimer);
                fallbackTimer = null;
              }
              tick(now);
            });
            fallbackTimer = setTimeout(
              () => {
                fallbackTimer = null;
                if (rafId) {
                  cancelAnimationFrame(rafId);
                  rafId = 0;
                }
                tick(performance.now());
              },
              Math.max(36, Math.round(frameIntervalMs * 1.6)),
            );
          };

          const tick = (now: number) => {
            if (finished) return;
            if (signal.aborted) {
              onAbort();
              return;
            }

            const audioElapsed =
              audioContext && audioContext.state === 'running' && shotStartAudio !== null
                ? audioContext.currentTime - shotStartAudio
                : 0;
            const perfElapsed = (now - shotStartPerf) / 1000;
            const rawElapsed = audioElapsed > 0.001 ? audioElapsed : perfElapsed;
            const elapsed = Math.min(shot.durationSec, Math.max(0, rawElapsed));
            const isFinalFrame = elapsed >= shot.durationSec;

            // Stable frame pacing: skip redundant vsync draws on 60/144Hz monitors without skipping final frame.
            if (
              !isFinalFrame &&
              lastDrawnPerfMs !== -Infinity &&
              now - lastDrawnPerfMs < frameIntervalMs * 0.85
            ) {
              scheduleNextFrame();
              return;
            }
            lastDrawnPerfMs = now;

            const timelineSec = Math.min(effectiveDurationSec, outputElapsed + elapsed);
            const ttsElapsedSec =
              audioContext && audioContext.state === 'running' && ttsStartAudioTime !== null
                ? Math.max(0, audioContext.currentTime - ttsStartAudioTime)
                : timelineSec;

            // No-Seek-Storm Stall Guard: never interrupts smoothly progressing video.
            stallDetector.check(activeDeck.video, shot, elapsed, now);

            drawVideoBaseLayer({
              ctx,
              video: activeDeck.video,
              lastGoodFrame: lastGoodFrameCanvas,
              width,
              height,
              shot,
              elapsedSec: elapsed,
              plan: effectivePlan,
              safeMode,
            });

            // Transition blends static outgoingFrameCanvas onto live activeDeck (never 2 playing videos!).
            if (!safeMode && shotIndex > 0 && elapsed < TRANSITION_DURATION_SEC) {
              drawTransition(
                ctx,
                outgoingFrameCanvas,
                shot.transitionIn,
                elapsed / TRANSITION_DURATION_SEC,
                width,
                height,
              );
            }

            drawOverlaysAndBranding({
              ctx,
              width,
              height,
              timelineSec,
              totalDurationSec: effectiveDurationSec,
              plan: effectivePlan,
              overlay: slot.overlay,
              brandKit,
              logoImage,
              timedSubtitleGroups,
              subtitleClockSec: ttsElapsedSec,
              safeMode,
            });

            requestTrackFrame(primaryVideoTrack);

            const ratio = Math.min(
              1,
              Math.max(0, timelineSec / Math.max(0.1, effectiveDurationSec)),
            );
            onProgress(
              0.1 + ratio * 0.82,
              `Đang dựng cảnh ${shotIndex + 1}/${effectiveShots.length}${safeMode ? ' (Safe Mode)' : ' & chuyển cảnh'}`,
            );

            if (isFinalFrame) {
              cleanupAndResolve();
              return;
            }
            scheduleNextFrame();
          };

          signal.addEventListener('abort', onAbort, { once: true });
          scheduleNextFrame();
        });

        // Snapshot final clean video frame of activeDeck into outgoingFrameCanvas, then pause immediately!
        drawVideoBaseLayer({
          ctx: outgoingFrameCtx,
          video: activeDeck.video,
          lastGoodFrame: lastGoodFrameCanvas,
          width,
          height,
          shot,
          elapsedSec: shot.durationSec,
          plan: effectivePlan,
          safeMode,
        });
        activeDeck.video.pause();
        outputElapsed += shot.durationSec;
      }

      onProgress(0.95, 'Đang hoàn thiện file video');
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => {
            reject(new RenderAdapterError('MediaRecorder không hoàn tất trong thời gian chờ.'));
          },
          Math.max(10_000, effectiveDurationSec * 1000),
        );
        activeRecorder.onstop = () => {
          clearTimeout(timeout);
          resolve();
        };
        activeRecorder.onerror = () => {
          clearTimeout(timeout);
          reject(new RenderAdapterError('MediaRecorder gặp lỗi khi ghi video.'));
        };
        activeRecorder.stop();
      });
      throwIfAborted(signal);

      const blob = new Blob(chunks, { type: recorderMimeType.split(';')[0] ?? 'video/webm' });
      if (blob.size === 0) {
        throw new RenderAdapterError('MediaRecorder tạo file video rỗng.', { retryable: false });
      }
      return {
        blob,
        mimeType: blob.type || recorderMimeType,
        durationSec: effectiveDurationSec,
        width,
        height,
      };
    } catch (error) {
      if (signal.aborted || error instanceof RenderAbortedError) throw new RenderAbortedError();
      if (error instanceof RenderAdapterError) throw error;
      throw new RenderAdapterError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    } finally {
      await teardownRenderResources({
        recorder,
        streams,
        tracks,
        videos,
        objectUrls,
        audioNodes,
        masteringGraph,
        audioContext,
        renderHost,
        extraDisposers,
      });
    }
  }
}
