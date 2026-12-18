/**
 * TASK-009: AI Voiceover + Canvas Renderer Adapter.
 *
 * Implements `VideoRenderAdapter` (`supportsTts: true`) and registers under
 * label `"AI Voiceover + Canvas Renderer"` in `AdapterRegistry`.
 *
 * Pipeline:
 *   1. Synthesize narration (`slot.body`) via `ttsAdapter` (OpenAI-compatible BYOK
 *      TTS in `sessionStorage`, or safe offline / Node / jsdom fallback).
 *   2. Measure `audioDurationSec` and compute safe render duration:
 *      - When `voiceConfig.syncDurationToVoice` is enabled, align clip duration to
 *        `audioDurationSec`, looping the source clip smoothly if voiceover is longer
 *        than the base segment while clamping safely to `<= source.durationSec`.
 *   3. Split `body` narration into short phrases and distribute contiguous subtitle
 *      cues evenly across `audioDurationSec` (reusing `buildOverlayTimeline` /
 *      `activeCues` and rendering the selected `backdropStyle`).
 *   4. Mix AI voiceover (100% gain) + original source video audio (`sourceAudioVolume`,
 *      default `0.15`) inside `AudioContext` -> `MediaStreamAudioDestinationNode` and
 *      record the composite video+audio stream via `MediaRecorder`.
 */
import {
  DEFAULT_VOICE_CONFIG,
  LIMITS,
  type OverlayStyle,
  type VideoScriptItem,
  type VoiceConfigContract,
} from '../domain/contracts';
import {
  DEFAULT_VIDEO_BITS_PER_SECOND,
  drawFrame,
  drawTextBlock,
  isJsdomOrTestEnvironment,
  isRecordingSupported,
  pickRecorderMimeType,
  supportedOutputFormats,
  type Anchor,
  type FallbackMode,
  type FitMode,
} from './browserCanvasAdapter';
import type { AiProviderConfig } from './scriptGeneratorAdapter';
import {
  TtsAdapterError,
  createSilentWavBuffer,
  ensureDecodableAudioBuffer,
  synthesizeSpeechWithTtsAdapter,
  type TtsFallbackMode,
  type TtsSynthesizeRequest,
  type TtsSynthesizeResult,
} from './ttsAdapter';
import {
  RenderAbortedError,
  RenderAdapterError,
  activeCues,
  buildOverlayTimeline,
  isAbortError,
  resolveOutputSize,
  throwIfAborted,
  type AdapterCapabilities,
  type OverlayCue,
  type RenderRequest,
  type RenderResult,
  type VideoRenderAdapter,
} from './videoRenderAdapter';

export const AI_VOICE_CANVAS_ADAPTER_ID = 'ai-voice-canvas';
export const AI_VOICE_CANVAS_ADAPTER_LABEL = 'AI Voiceover + Canvas Renderer';

export type TtsSynthesizerFn = (req: TtsSynthesizeRequest) => Promise<TtsSynthesizeResult>;

export interface AiVoiceCanvasAdapterOptions {
  fitMode?: FitMode;
  videoBitsPerSecond?: number;
  mediaTimeoutMs?: number;
  /** Controls Canvas/MediaRecorder fallback in jsdom/Node environments. */
  fallbackMode?: FallbackMode;
  /** Controls TTS API fallback in offline/jsdom/Node environments. */
  ttsFallbackMode?: TtsFallbackMode;
  /** Optional BYOK provider override (defaults to `sessionStorage` BYOK config). */
  provider?: Partial<AiProviderConfig>;
  /** Optional sessionStorage override for deterministic tests. */
  storageOverride?: Storage | null;
  /** Optional fetch implementation forwarded to `ttsAdapter`. */
  fetchImpl?: typeof fetch;
  /** Optional custom TTS synthesizer for unit tests. */
  ttsSynthesizer?: TtsSynthesizerFn;
}

// ─── Pure Timing, Looping & Dynamic Subtitle Helpers ──────────────────────────

const MAX_WORDS_PER_SUBTITLE_PHRASE = 9;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function resolveEffectiveVoiceConfig(
  voiceConfig?: Partial<VoiceConfigContract> | null,
): VoiceConfigContract {
  return {
    enabled: voiceConfig?.enabled ?? DEFAULT_VOICE_CONFIG.enabled,
    providerMode: voiceConfig?.providerMode ?? DEFAULT_VOICE_CONFIG.providerMode,
    localBaseUrl: voiceConfig?.localBaseUrl ?? DEFAULT_VOICE_CONFIG.localBaseUrl,
    cloudBaseUrl: voiceConfig?.cloudBaseUrl ?? DEFAULT_VOICE_CONFIG.cloudBaseUrl,
    ttsModel: voiceConfig?.ttsModel ?? DEFAULT_VOICE_CONFIG.ttsModel,
    voice: voiceConfig?.voice ?? DEFAULT_VOICE_CONFIG.voice,
    speechRate: voiceConfig?.speechRate ?? DEFAULT_VOICE_CONFIG.speechRate,
    sourceAudioVolume: voiceConfig?.sourceAudioVolume ?? DEFAULT_VOICE_CONFIG.sourceAudioVolume,
    syncDurationToVoice:
      voiceConfig?.syncDurationToVoice ?? DEFAULT_VOICE_CONFIG.syncDurationToVoice,
    fallbackToNoVoiceOnError:
      voiceConfig?.fallbackToNoVoiceOnError ??
      DEFAULT_VOICE_CONFIG.fallbackToNoVoiceOnError ??
      false,
  };
}

/** Extracts the narration text fed into TTS (`body` first, falling back to `hook` / `caption`). */
export function extractNarrationText(slot: Readonly<VideoScriptItem>): string {
  return slot.body.trim() || slot.hook.trim() || slot.caption.trim();
}

export interface VoiceRenderDurationPlan {
  targetDurationSec: number;
  baseSegmentDurationSec: number;
  shouldLoopSource: boolean;
  loopCount: number;
  clampedToSource: boolean;
}

/**
 * Computes the final render duration when AI voiceover is active:
 *  - When `syncDurationToVoice` is true and `audioDurationSec > 0`, matches `audioDurationSec`.
 *  - Always clamps safely so output never exceeds `sourceDurationSec` or `LIMITS.maxClipDurationSec`.
 *  - Signals source-segment looping whenever `targetDurationSec > baseSegmentDurationSec`.
 */
export function resolveVoiceRenderDuration(params: {
  segmentDurationSec: number;
  audioDurationSec: number;
  sourceDurationSec: number;
  syncDurationToVoice: boolean;
}): VoiceRenderDurationPlan {
  const safeSource = Math.max(0.1, params.sourceDurationSec);
  const safeBase = Math.max(0.1, Math.min(safeSource, params.segmentDurationSec));
  const maxAllowed = Math.min(safeSource, LIMITS.maxClipDurationSec);

  let desired = safeBase;
  if (
    params.syncDurationToVoice &&
    Number.isFinite(params.audioDurationSec) &&
    params.audioDurationSec > 0
  ) {
    desired = params.audioDurationSec;
  }

  const clampedToSource = desired > maxAllowed + 1e-6;
  const targetDurationSec = round3(Math.max(0.1, Math.min(maxAllowed, desired)));
  const shouldLoopSource = targetDurationSec > safeBase + 0.01;
  const loopCount = shouldLoopSource ? Math.ceil(targetDurationSec / safeBase) : 1;

  return {
    targetDurationSec,
    baseSegmentDurationSec: round3(safeBase),
    shouldLoopSource,
    loopCount,
    clampedToSource,
  };
}

/**
 * Splits `bodyNarration` into concise subtitle phrases suitable for mobile vertical video.
 * Splits on sentence punctuation/newlines first, then breaks long clauses on commas/semicolons
 * or word chunks so each cue stays punchy and readable.
 */
export function splitNarrationPhrases(
  bodyNarration: string,
  maxWordsPerPhrase = MAX_WORDS_PER_SUBTITLE_PHRASE,
): string[] {
  const trimmed = bodyNarration.trim();
  if (!trimmed) return [];

  const sentenceChunks = trimmed
    .split(/(?<=[.!?…])\s+|\n+/u)
    .map((part) => part.trim())
    .filter(Boolean);

  const phrases: string[] = [];
  for (const sentence of sentenceChunks) {
    const words = sentence.split(/\s+/u).filter(Boolean);
    if (words.length <= maxWordsPerPhrase) {
      phrases.push(sentence);
      continue;
    }

    // Break long sentences along clause punctuation (commas, semicolons, colons)
    const clauses = sentence
      .split(/(?<=[,;:])\s+/u)
      .map((clause) => clause.trim())
      .filter(Boolean);

    for (const clause of clauses) {
      const clauseWords = clause.split(/\s+/u).filter(Boolean);
      if (clauseWords.length <= maxWordsPerPhrase) {
        phrases.push(clause);
        continue;
      }
      for (let i = 0; i < clauseWords.length; i += maxWordsPerPhrase) {
        phrases.push(clauseWords.slice(i, i + maxWordsPerPhrase).join(' '));
      }
    }
  }

  return phrases;
}

/**
 * Builds a dynamic overlay timeline synchronized to `audioDurationSec`:
 *  - Reuses `buildOverlayTimeline(slot, totalDurationSec)` for `hook` and `caption` cues.
 *  - Splits `slot.body` into short phrases and divides `[0, subtitleSpanSec]` evenly
 *    into contiguous `subtitle` cues aligned with the AI voiceover pace.
 */
export function buildVoiceOverlayTimeline(
  slot: Readonly<VideoScriptItem>,
  totalDurationSec: number,
  audioDurationSec: number,
): OverlayCue[] {
  const safeTotal = Math.max(0.1, totalDurationSec);
  const baseCues = buildOverlayTimeline(slot, safeTotal);
  const phrases = splitNarrationPhrases(slot.body);

  if (phrases.length === 0) {
    return baseCues;
  }

  const subtitleSpanSec = round3(
    Math.min(
      safeTotal,
      Number.isFinite(audioDurationSec) && audioDurationSec > 0 ? audioDurationSec : safeTotal,
    ),
  );
  const stepSec = subtitleSpanSec / phrases.length;

  const subtitleCues: OverlayCue[] = phrases.map((phrase, index) => ({
    kind: 'subtitle',
    text: phrase,
    startSec: round3(index * stepSec),
    endSec: index === phrases.length - 1 ? subtitleSpanSec : round3((index + 1) * stepSec),
  }));

  const nonSubtitleCues = baseCues.filter((cue) => cue.kind !== 'subtitle');
  return [
    ...nonSubtitleCues.filter((cue) => cue.kind === 'hook'),
    ...subtitleCues,
    ...nonSubtitleCues.filter((cue) => cue.kind === 'caption'),
  ];
}

// ─── Hidden <video> & Canvas Helpers ──────────────────────────────────────────

function waitForEvent(
  target: EventTarget,
  event: string,
  signal: AbortSignal,
  timeoutMs: number,
  errorEvent = 'error',
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(event, onOk);
      target.removeEventListener(errorEvent, onErr);
      signal.removeEventListener('abort', onAbort);
    };
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new RenderAdapterError(`Lỗi media khi chờ sự kiện "${event}".`, { retryable: false }));
    };
    const onAbort = () => {
      cleanup();
      reject(new RenderAbortedError());
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new RenderAdapterError(`Hết thời gian chờ sự kiện "${event}".`));
    }, timeoutMs);

    target.addEventListener(event, onOk, { once: true });
    target.addEventListener(errorEvent, onErr, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function loadVideo(
  url: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<HTMLVideoElement> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const ready = waitForEvent(video, 'loadeddata', signal, timeoutMs);
  video.src = url;
  await ready;
  return video;
}

async function seekTo(
  video: HTMLVideoElement,
  timeSec: number,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<void> {
  if (Math.abs(video.currentTime - timeSec) < 0.01) return;
  const seeked = waitForEvent(video, 'seeked', signal, timeoutMs);
  video.currentTime = timeSec;
  await seeked;
}

function drawVoiceOverlays(
  ctx: CanvasRenderingContext2D,
  cues: readonly OverlayCue[],
  clipTimeSec: number,
  style: Readonly<OverlayStyle>,
  width: number,
  height: number,
): void {
  const base = height * 0.034 * style.fontScale;
  const mainAnchor: Anchor = style.position;
  const mainY =
    mainAnchor === 'top' ? height * 0.17 : mainAnchor === 'bottom' ? height * 0.73 : height * 0.48;
  const captionAtTop = style.position === 'bottom';

  const currentCues = activeCues(cues, clipTimeSec);
  const hasSubtitle = currentCues.some((cue) => cue.kind === 'subtitle');

  for (const cue of currentCues) {
    const fadeOut = Math.min(1, Math.max(0, (cue.endSec - clipTimeSec) / 0.3));
    const fadeIn = Math.min(1, Math.max(0, (clipTimeSec - cue.startSec) / 0.15));

    if (cue.kind === 'caption') {
      drawTextBlock(ctx, cue.text, width, {
        anchorY: captionAtTop ? height * 0.16 : height * 0.74,
        anchor: captionAtTop ? 'top' : 'bottom',
        backdropStyle: style.backdropStyle,
        fontPx: base * 0.8,
        bold: false,
        color: style.textColor,
        backgroundOpacity: style.backgroundOpacity * 0.85,
        alpha: 1,
      });
    } else if (cue.kind === 'hook') {
      // Avoid overlapping with simultaneous voice-synced subtitle at the same vertical anchor.
      const hookAnchor: Anchor = hasSubtitle && mainAnchor !== 'top' ? 'top' : mainAnchor;
      const hookY =
        hasSubtitle && mainAnchor !== 'top'
          ? captionAtTop
            ? height * 0.25
            : height * 0.17
          : hasSubtitle && mainAnchor === 'top'
            ? height * 0.28
            : mainY;
      drawTextBlock(ctx, cue.text, width, {
        anchorY: hookY,
        anchor: hookAnchor,
        backdropStyle: style.backdropStyle,
        fontPx: base * 1.25,
        bold: true,
        color: style.textColor,
        backgroundOpacity: style.backgroundOpacity,
        alpha: Math.min(fadeIn, fadeOut),
      });
    } else {
      drawTextBlock(ctx, cue.text, width, {
        anchorY: mainY,
        anchor: mainAnchor,
        backdropStyle: style.backdropStyle,
        fontPx: base,
        bold: false,
        color: style.textColor,
        backgroundOpacity: style.backgroundOpacity,
        alpha: fadeIn,
      });
    }
  }
}

// ─── Safe jsdom / Headless Fallback ───────────────────────────────────────────

function createFallbackVoiceVideoBlob(params: {
  req: RenderRequest;
  width: number;
  height: number;
  durationPlan: VoiceRenderDurationPlan;
  cues: OverlayCue[];
  ttsResult: TtsSynthesizeResult;
  voiceConfig: VoiceConfigContract;
}): RenderResult {
  const { req, width, height, durationPlan, cues, ttsResult, voiceConfig } = params;
  const mimeType = req.manifest.config.outputFormat === 'mp4' ? 'video/mp4' : 'video/webm';
  const descriptor = JSON.stringify({
    fallback: true,
    adapter: AI_VOICE_CANVAS_ADAPTER_ID,
    jobId: req.jobId,
    slotIndex: req.slot.slotIndex,
    segment: req.segment,
    durationPlan,
    width,
    height,
    cues,
    voiceConfig,
    tts: {
      audioDurationSec: ttsResult.audioDurationSec,
      audioBytes: ttsResult.audioData.byteLength,
      mimeType: ttsResult.mimeType,
      isFallback: ttsResult.isFallback,
      model: ttsResult.model,
      voice: ttsResult.voice,
      speed: ttsResult.speed,
    },
    sourceBytes: req.source.size,
  });
  const header =
    mimeType === 'video/mp4'
      ? new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
      : new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
  const blob = new Blob([header, descriptor], { type: mimeType });
  return {
    blob,
    mimeType,
    durationSec: durationPlan.targetDurationSec,
    width,
    height,
  };
}

// ─── Adapter Implementation ───────────────────────────────────────────────────

export class AiVoiceCanvasAdapter implements VideoRenderAdapter {
  readonly capabilities: AdapterCapabilities;
  private readonly options: {
    fitMode: FitMode;
    videoBitsPerSecond: number;
    mediaTimeoutMs: number;
    fallbackMode: FallbackMode;
    ttsFallbackMode: TtsFallbackMode;
    provider?: Partial<AiProviderConfig>;
    storageOverride?: Storage | null;
    fetchImpl?: typeof fetch;
    ttsSynthesizer: TtsSynthesizerFn;
  };

  constructor(options: AiVoiceCanvasAdapterOptions = {}) {
    this.options = {
      fitMode: options.fitMode ?? 'blur-fill',
      videoBitsPerSecond: options.videoBitsPerSecond ?? DEFAULT_VIDEO_BITS_PER_SECOND,
      mediaTimeoutMs: options.mediaTimeoutMs ?? 15_000,
      fallbackMode: options.fallbackMode ?? 'auto',
      ttsFallbackMode: options.ttsFallbackMode ?? 'auto',
      provider: options.provider,
      storageOverride: options.storageOverride,
      fetchImpl: options.fetchImpl,
      ttsSynthesizer: options.ttsSynthesizer ?? synthesizeSpeechWithTtsAdapter,
    };
    this.capabilities = {
      id: AI_VOICE_CANVAS_ADAPTER_ID,
      label: AI_VOICE_CANVAS_ADAPTER_LABEL,
      kind: 'remote',
      supportedFormats: supportedOutputFormats(),
      supportsTts: true,
      supportsAudioPassthrough: true,
      maxConcurrency: 1,
    };
  }

  private shouldUseFallback(): boolean {
    if (this.options.fallbackMode === 'always') return true;
    if (this.options.fallbackMode === 'never') return false;
    return !isRecordingSupported() && isJsdomOrTestEnvironment();
  }

  async isAvailable(): Promise<boolean> {
    if (this.shouldUseFallback()) return true;
    return pickRecorderMimeType('webm') !== null;
  }

  async render(req: RenderRequest): Promise<RenderResult> {
    const { manifest, slot, segment, source, signal, onProgress } = req;
    throwIfAborted(signal);

    const { width, height } = resolveOutputSize(manifest.config.aspectRatio);
    const baseSegmentDurationSec = segment.endSec - segment.startSec;
    if (!Number.isFinite(baseSegmentDurationSec) || baseSegmentDurationSec <= 0) {
      throw new RenderAdapterError('Khoảng thời gian cắt không hợp lệ (endSec <= startSec).', {
        retryable: false,
      });
    }

    const voiceConfig = resolveEffectiveVoiceConfig(manifest.config.voiceConfig);
    const effectiveVoice = slot.voiceOverride ?? voiceConfig.voice;
    const narrationText = extractNarrationText(slot);

    // Step 1: Synthesize AI voiceover audio (progress 0 -> 0.2)
    let ttsResult: TtsSynthesizeResult;
    let ttsFallbackWarning: string | null = null;
    try {
      ttsResult = await this.options.ttsSynthesizer({
        input: narrationText,
        model: voiceConfig.ttsModel,
        voice: effectiveVoice,
        speed: voiceConfig.speechRate,
        providerMode: voiceConfig.providerMode,
        localBaseUrl: voiceConfig.localBaseUrl,
        cloudBaseUrl: voiceConfig.cloudBaseUrl,
        provider: this.options.provider,
        storageOverride: this.options.storageOverride,
        signal,
        fetchImpl: this.options.fetchImpl,
        fallbackMode: this.options.ttsFallbackMode,
      });
    } catch (err) {
      if (err instanceof TtsAdapterError && err.code === 'aborted') {
        throw new RenderAbortedError(err.message);
      }
      if (isAbortError(err)) throw new RenderAbortedError();

      const errorText = err instanceof Error ? err.message : String(err);
      if (voiceConfig.fallbackToNoVoiceOnError) {
        ttsFallbackWarning = `Cảnh báo TTS (${errorText}) — tiếp tục dựng không giọng AI`;
        onProgress(0.18, ttsFallbackWarning);
        ttsResult = {
          audioData: createSilentWavBuffer(0.25),
          mimeType: 'audio/wav',
          audioDurationSec: 0,
          isFallback: true,
          model: voiceConfig.ttsModel,
          voice: effectiveVoice,
          speed: voiceConfig.speechRate,
        };
      } else if (err instanceof TtsAdapterError) {
        throw new RenderAdapterError(err.message, { retryable: err.retryable, cause: err });
      } else {
        throw new RenderAdapterError(errorText, { cause: err });
      }
    }

    throwIfAborted(signal);
    onProgress(0.2, ttsFallbackWarning ?? undefined);

    // Step 2: Compute synced duration (with safe clamp <= source.durationSec) & dynamic cues
    const durationPlan = resolveVoiceRenderDuration({
      segmentDurationSec: baseSegmentDurationSec,
      audioDurationSec: ttsResult.audioDurationSec,
      sourceDurationSec: manifest.source.durationSec,
      syncDurationToVoice: voiceConfig.syncDurationToVoice,
    });
    const cues = buildVoiceOverlayTimeline(
      slot,
      durationPlan.targetDurationSec,
      ttsResult.audioDurationSec,
    );

    if (this.shouldUseFallback()) {
      for (const step of [0.5, 0.8]) {
        throwIfAborted(signal);
        onProgress(step);
        await Promise.resolve();
      }
      throwIfAborted(signal);
      const fallbackResult = createFallbackVoiceVideoBlob({
        req,
        width,
        height,
        durationPlan,
        cues,
        ttsResult,
        voiceConfig,
      });
      onProgress(1);
      return fallbackResult;
    }

    const mimeType = pickRecorderMimeType(manifest.config.outputFormat, { hasAudio: true });
    if (!mimeType) {
      throw new RenderAdapterError('Trình duyệt không hỗ trợ MediaRecorder cho video.', {
        retryable: false,
      });
    }

    // Step 3: Browser Canvas + WebAudio mixing pipeline
    const fps = manifest.config.fps;
    const disposers: Array<() => void> = [];
    const objectUrl = URL.createObjectURL(source);
    disposers.push(() => URL.revokeObjectURL(objectUrl));

    try {
      const video = await loadVideo(objectUrl, signal, this.options.mediaTimeoutMs);
      disposers.push(() => {
        video.pause();
        video.removeAttribute('src');
        video.load();
      });
      await seekTo(video, segment.startSec, signal, this.options.mediaTimeoutMs);

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new RenderAdapterError('Không khởi tạo được Canvas 2D context.', {
          retryable: false,
        });
      }

      const tracks: MediaStreamTrack[] = [...canvas.captureStream(fps).getVideoTracks()];
      let activeAudioCtx: AudioContext | null = null;
      let startVoiceover: (() => Promise<void>) | null = null;
      let audioClock: (() => number) | null = null;

      if (typeof AudioContext !== 'undefined') {
        try {
          const audioCtx = new AudioContext();
          activeAudioCtx = audioCtx;
          disposers.push(() => void audioCtx.close());
          const destination = audioCtx.createMediaStreamDestination();

          // Source video audio attenuated to `voiceConfig.sourceAudioVolume` (default 0.15)
          const clampedSourceVol = Math.min(1, Math.max(0, voiceConfig.sourceAudioVolume));
          if (clampedSourceVol > 0) {
            try {
              const sourceNode = audioCtx.createMediaElementSource(video);
              const sourceGain = audioCtx.createGain();
              sourceGain.gain.value = clampedSourceVol;
              sourceNode.connect(sourceGain).connect(destination);
              video.muted = false;
            } catch {
              video.muted = true;
            }
          } else {
            video.muted = true;
          }

          // AI voiceover track at 100% volume (gain = 1.0)
          if (ttsResult.audioData.byteLength > 0 && ttsResult.audioDurationSec > 0) {
            try {
              const decodable = ensureDecodableAudioBuffer(ttsResult.audioData, ttsResult.mimeType);
              const decodedBuffer = await audioCtx.decodeAudioData(decodable.audioData.slice(0));
              const voiceSource = audioCtx.createBufferSource();
              voiceSource.buffer = decodedBuffer;
              const voiceGain = audioCtx.createGain();
              voiceGain.gain.value = 1;
              voiceSource.connect(voiceGain).connect(destination);

              let started = false;
              let startedAt = 0;
              startVoiceover = async () => {
                if (started) return;
                started = true;
                if (audioCtx.state === 'suspended') {
                  await audioCtx.resume().catch(() => undefined);
                }
                startedAt = audioCtx.currentTime + 0.05;
                voiceSource.start(startedAt);
              };
              audioClock = () => (started ? Math.max(0, audioCtx.currentTime - startedAt) : 0);

              disposers.push(() => {
                if (started) {
                  try {
                    voiceSource.stop();
                  } catch {
                    /* already stopped */
                  }
                }
                voiceSource.disconnect();
              });
            } catch {
              // If audio bytes cannot be decoded (e.g. unsupported format), continue safely.
            }
          }

          if (audioCtx.state === 'suspended') {
            await audioCtx.resume().catch(() => undefined);
          }
          tracks.push(...destination.stream.getAudioTracks());
        } catch {
          // Best-effort AudioContext; continue with video-only stream if unavailable.
        }
      }
      disposers.push(() => tracks.forEach((track) => track.stop()));

      const drawAtElapsed = (elapsedSec: number) => {
        drawFrame(ctx, video, width, height, this.options.fitMode);
        drawVoiceOverlays(ctx, cues, elapsedSec, slot.overlay, width, height);
      };
      drawAtElapsed(0);

      if (activeAudioCtx && activeAudioCtx.state === 'suspended') {
        await activeAudioCtx.resume().catch(() => undefined);
      }

      const blob = await this.recordSyncedSegment({
        video,
        tracks,
        mimeType,
        segment,
        targetDurationSec: durationPlan.targetDurationSec,
        shouldLoopSource: durationPlan.shouldLoopSource,
        signal,
        startVoiceover,
        audioClock,
        draw: drawAtElapsed,
        onProgress: (ratio) => onProgress(0.2 + ratio * 0.8),
      });

      onProgress(1);
      return {
        blob,
        mimeType: blob.type || mimeType,
        durationSec: durationPlan.targetDurationSec,
        width,
        height,
      };
    } catch (err) {
      if (isAbortError(err)) throw new RenderAbortedError();
      if (err instanceof RenderAdapterError) throw err;
      throw new RenderAdapterError(err instanceof Error ? err.message : String(err), {
        cause: err,
      });
    } finally {
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch {
          /* ignore cleanup failures */
        }
      }
    }
  }

  private recordSyncedSegment(params: {
    video: HTMLVideoElement;
    tracks: MediaStreamTrack[];
    mimeType: string;
    segment: RenderRequest['segment'];
    targetDurationSec: number;
    shouldLoopSource: boolean;
    signal: AbortSignal;
    startVoiceover: (() => Promise<void>) | null;
    audioClock: (() => number) | null;
    draw: (elapsedSec: number) => void;
    onProgress: (ratio: number) => void;
  }): Promise<Blob> {
    const { video, segment, targetDurationSec, shouldLoopSource, signal } = params;
    const recorder = new MediaRecorder(new MediaStream(params.tracks), {
      mimeType: params.mimeType,
      videoBitsPerSecond: this.options.videoBitsPerSecond,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };

    return new Promise<Blob>((resolve, reject) => {
      let finished = false;
      let rafId = 0;
      let vfcId = 0;
      let wallStartMs = 0;
      const watchdog = setTimeout(() => finish(), (targetDurationSec + 12) * 1000);

      const getElapsedSec = (): number => {
        if (params.audioClock) {
          const audioElapsed = params.audioClock();
          if (audioElapsed > 0) return audioElapsed;
        }
        return wallStartMs > 0 ? Math.max(0, (performance.now() - wallStartMs) / 1000) : 0;
      };

      const finish = (error?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(watchdog);
        cancelAnimationFrame(rafId);
        if ('cancelVideoFrameCallback' in video && vfcId) video.cancelVideoFrameCallback(vfcId);
        signal.removeEventListener('abort', onAbort);
        video.removeEventListener('ended', onEnded);
        video.pause();

        if (error) {
          recorder.onstop = null;
          if (recorder.state !== 'inactive') recorder.stop();
          reject(error);
          return;
        }
        const normalizedMime = params.mimeType.split(';')[0] ?? 'video/webm';
        recorder.onstop = () => resolve(new Blob(chunks, { type: normalizedMime }));
        if (recorder.state !== 'inactive') recorder.stop();
        else resolve(new Blob(chunks, { type: normalizedMime }));
      };

      const loopVideoBackToStart = () => {
        video.currentTime = segment.startSec;
        if (video.paused) {
          void video.play().catch(() => undefined);
        }
      };

      const onAbort = () => finish(new RenderAbortedError());
      const onEnded = () => {
        if (shouldLoopSource && getElapsedSec() < targetDurationSec - 0.05) {
          loopVideoBackToStart();
          return;
        }
        finish();
      };

      const scheduleNext = () => {
        if ('requestVideoFrameCallback' in video) vfcId = video.requestVideoFrameCallback(tick);
        else rafId = requestAnimationFrame(tick);
      };

      const tick = () => {
        if (finished) return;
        const elapsed = getElapsedSec();

        // Smoothly loop the source clip when AI voiceover outlasts the original segment window.
        if (
          shouldLoopSource &&
          elapsed < targetDurationSec - 0.05 &&
          video.currentTime >= segment.endSec - 0.04
        ) {
          loopVideoBackToStart();
        }

        params.draw(elapsed);
        params.onProgress(Math.min(1, Math.max(0, elapsed / targetDurationSec)));
        if (elapsed >= targetDurationSec) finish();
        else scheduleNext();
      };

      signal.addEventListener('abort', onAbort, { once: true });
      video.addEventListener('ended', onEnded);
      recorder.onerror = () =>
        finish(new RenderAdapterError('MediaRecorder gặp lỗi khi ghi video.'));
      recorder.start(250);

      video
        .play()
        .catch(async () => {
          video.muted = true;
          await video.play();
        })
        .then(async () => {
          wallStartMs = performance.now();
          await params.startVoiceover?.();
          scheduleNext();
        })
        .catch((err: unknown) =>
          finish(
            new RenderAdapterError('Không phát được video nguồn.', {
              cause: err,
              retryable: false,
            }),
          ),
        );
    });
  }
}
