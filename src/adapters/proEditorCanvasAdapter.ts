import {
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_VOICE_CONFIG,
  type OverlayStyle,
  type PlannedCaptionContract,
  type SceneShotContract,
  type VideoEditPlanContract,
} from '../domain/contracts';
import {
  drawBottomKaraokeSubtitle,
  drawTextBlock,
  isJsdomOrTestEnvironment,
  isRecordingSupported,
  pickRecorderMimeType,
  supportedOutputFormats,
  type BottomKaraokeSubtitleLayout,
} from './browserCanvasAdapter';
import { synthesizeSpeechWithTtsAdapter } from './ttsAdapter';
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

export interface ProEditorCanvasAdapterOptions {
  fallbackMode?: 'auto' | 'always' | 'never';
  mediaTimeoutMs?: number;
  videoBitsPerSecond?: number;
}

function waitForMediaEvent(
  target: EventTarget,
  eventName: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      target.removeEventListener(eventName, onReady);
      target.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new RenderAdapterError('Không đọc được dữ liệu video MP4.', { retryable: false }));
    };
    const onAbort = () => {
      cleanup();
      reject(new RenderAbortedError());
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new RenderAdapterError('Hết thời gian chờ tải video MP4.'));
    }, timeoutMs);
    target.addEventListener(eventName, onReady, { once: true });
    target.addEventListener('error', onError, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function seekVideo(
  video: HTMLVideoElement,
  timeSec: number,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<void> {
  if (Math.abs(video.currentTime - timeSec) < 0.01) return;
  const seeked = waitForMediaEvent(video, 'seeked', signal, timeoutMs);
  video.currentTime = timeSec;
  await seeked;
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
        playbackRate: Math.max(0.5, Math.min(2, sourceSpan / durationSec)),
        transitionIn: 'crossfade',
        motionEffect: 'static-punch',
      },
    ],
    captions: [],
  };
}

function drawShot(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  width: number,
  height: number,
  shot: SceneShotContract,
  elapsedSec: number,
  timelineSec: number,
  plan: VideoEditPlanContract,
  overlay: Readonly<OverlayStyle>,
): void {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (sourceWidth === 0 || sourceHeight === 0) return;
  const cover = Math.max(width / sourceWidth, height / sourceHeight);
  const progress = Math.min(1, Math.max(0, elapsedSec / shot.durationSec));
  const zoom =
    shot.motionEffect === 'ken-burns-in'
      ? 1 + progress * 0.12
      : shot.motionEffect === 'ken-burns-out'
        ? 1.12 - progress * 0.12
        : shot.motionEffect === 'static-punch'
          ? 1.035
          : 1;
  const pan =
    shot.motionEffect === 'pan-left'
      ? (0.5 - progress) * width * 0.1
      : shot.motionEffect === 'pan-right'
        ? (progress - 0.5) * width * 0.1
        : 0;
  const drawnWidth = sourceWidth * cover * zoom;
  const drawnHeight = sourceHeight * cover * zoom;
  ctx.save();
  const toneShift =
    plan.colorFilter.tone === 'warm'
      ? 'hue-rotate(-6deg)'
      : plan.colorFilter.tone === 'cool'
        ? 'hue-rotate(7deg)'
        : '';
  ctx.filter = `contrast(${plan.colorFilter.contrast}) saturate(${plan.colorFilter.saturate}) brightness(${plan.colorFilter.brightness}) sepia(${plan.colorFilter.sepia}) ${toneShift}`;
  ctx.drawImage(
    video,
    (width - drawnWidth) / 2 + pan,
    (height - drawnHeight) / 2,
    drawnWidth,
    drawnHeight,
  );
  ctx.restore();

  const activeCaptions = plan.captions.filter(
    (caption) => timelineSec >= caption.startSec && timelineSec < caption.endSec,
  );
  activeCaptions.forEach((caption) =>
    drawPlannedCaption(ctx, caption, width, height, timelineSec, overlay),
  );

  const vignette = ctx.createRadialGradient(
    width / 2,
    height / 2,
    Math.min(width, height) * 0.2,
    width / 2,
    height / 2,
    Math.max(width, height) * 0.72,
  );
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, 'rgba(0,0,0,0.28)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);
}

/**
 * Renders one planned caption cue (TASK-012):
 *  - Hook titles only appear in the first 2.5s with a bold top-safe pop-in, then clear
 *    so the center product frame remains completely unobstructed.
 *  - All body/CTA subtitles lock to the bottom (`textBaseline = 'bottom'`) at
 *    `height * (1 - bottomMarginPct / 100)`, max 2 lines, with optional word-by-word karaoke.
 */
export function drawPlannedCaption(
  ctx: CanvasRenderingContext2D,
  caption: PlannedCaptionContract,
  width: number,
  height: number,
  elapsedSec: number,
  overlay: Readonly<OverlayStyle> = DEFAULT_OVERLAY_STYLE,
): BottomKaraokeSubtitleLayout | null {
  const effectiveEndSec = caption.kind === 'hook' ? Math.min(caption.endSec, 2.5) : caption.endSec;
  if (elapsedSec < caption.startSec || elapsedSec >= effectiveEndSec) {
    return null;
  }

  const fadeIn = Math.min(1, Math.max(0, (elapsedSec - caption.startSec) / 0.16));
  const fadeOut = Math.min(1, Math.max(0, (effectiveEndSec - elapsedSec) / 0.2));
  const alpha = Math.min(fadeIn, fadeOut);
  const fontScale = overlay.fontScale ?? DEFAULT_OVERLAY_STYLE.fontScale;

  if (caption.kind === 'hook') {
    const popScale = 0.94 + 0.06 * fadeIn;
    ctx.save();
    ctx.translate(width / 2, height * 0.17);
    ctx.scale(popScale, popScale);
    ctx.translate(-width / 2, -(height * 0.17));
    drawTextBlock(ctx, caption.text, width, {
      anchor: 'top',
      anchorY: height * 0.17,
      backdropStyle: overlay.backdropStyle ?? caption.backdropStyle,
      fontPx: height * 0.04 * fontScale,
      bold: true,
      color: overlay.highlightColor ?? DEFAULT_OVERLAY_STYLE.highlightColor,
      backgroundOpacity: Math.max(0.62, overlay.backgroundOpacity),
      alpha,
    });
    ctx.restore();
    return null;
  }

  return drawBottomKaraokeSubtitle(ctx, caption.text, width, height, {
    bottomMarginPct: overlay.bottomMarginPct ?? DEFAULT_OVERLAY_STYLE.bottomMarginPct,
    backdropStyle: overlay.backdropStyle ?? caption.backdropStyle,
    fontPx: height * 0.035 * fontScale,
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

function drawTransition(
  ctx: CanvasRenderingContext2D,
  previous: HTMLCanvasElement,
  transition: SceneShotContract['transitionIn'],
  progress: number,
  width: number,
  height: number,
): void {
  const clamped = Math.min(1, Math.max(0, progress));
  ctx.save();
  if (transition === 'crossfade') {
    ctx.globalAlpha = 1 - clamped;
    ctx.drawImage(previous, 0, 0, width, height);
  } else if (transition === 'zoom-punch') {
    const scale = 1 + clamped * 0.24;
    ctx.globalAlpha = 1 - clamped;
    ctx.drawImage(
      previous,
      (width - width * scale) / 2,
      (height - height * scale) / 2,
      width * scale,
      height * scale,
    );
  } else if (transition === 'slide-left') {
    ctx.drawImage(previous, -width * clamped, 0, width, height);
  } else if (transition === 'slide-up') {
    ctx.drawImage(previous, 0, -height * clamped, width, height);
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
  const descriptor = JSON.stringify({
    fallback: true,
    adapter: PRO_EDITOR_CANVAS_ADAPTER_ID,
    jobId: req.jobId,
    variationId: plan.variationId,
    variationSignature: plan.variationSignature,
    shots: plan.shots,
    captions: plan.captions,
    durationSec,
    sourceBytes: req.source.size,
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

  private readonly options: Required<ProEditorCanvasAdapterOptions>;

  constructor(options: ProEditorCanvasAdapterOptions = {}) {
    this.options = {
      fallbackMode: options.fallbackMode ?? 'auto',
      mediaTimeoutMs: options.mediaTimeoutMs ?? 15_000,
      videoBitsPerSecond: options.videoBitsPerSecond ?? 5_000_000,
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

    const mimeType = pickRecorderMimeType(manifest.config.outputFormat);
    if (!mimeType) {
      throw new RenderAdapterError('Trình duyệt không hỗ trợ MediaRecorder cho video.', {
        retryable: false,
      });
    }

    const disposers: Array<() => void> = [];
    let recorder: MediaRecorder | null = null;
    try {
      const sourceUrl = URL.createObjectURL(source);
      disposers.push(() => URL.revokeObjectURL(sourceUrl));
      const video = document.createElement('video');
      disposers.push(() => {
        video.pause();
        video.removeAttribute('src');
        video.load();
      });
      video.preload = 'auto';
      video.playsInline = true;
      video.muted = true;
      const metadata = waitForMediaEvent(video, 'loadeddata', signal, this.options.mediaTimeoutMs);
      video.src = sourceUrl;
      await metadata;

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new RenderAdapterError('Không khởi tạo được Canvas 2D context.', {
          retryable: false,
        });
      }
      const previousFrame = document.createElement('canvas');
      previousFrame.width = width;
      previousFrame.height = height;
      const previousContext = previousFrame.getContext('2d');
      if (!previousContext) {
        throw new RenderAdapterError('Không khởi tạo được bộ đệm chuyển cảnh.', {
          retryable: false,
        });
      }

      const stream = canvas.captureStream(manifest.config.fps);
      const tracks = stream.getTracks();
      disposers.push(() => tracks.forEach((track) => track.stop()));
      let audioContext: AudioContext | null = null;
      let audioContextCleanupAdded = false;
      const addAudioContextCleanup = () => {
        if (audioContext && !audioContextCleanupAdded) {
          audioContextCleanupAdded = true;
          disposers.push(() => void audioContext?.close());
        }
      };
      let ttsBuffer: AudioBuffer | null = null;
      const voiceConfig = { ...DEFAULT_VOICE_CONFIG, ...manifest.config.voiceConfig };
      if (voiceConfig.enabled && slot.contentText.trim()) {
        onProgress(0.08, 'Đang tổng hợp giọng đọc AI');
        const tts = await synthesizeSpeechWithTtsAdapter({
          input: slot.contentText,
          model: voiceConfig.ttsModel,
          voice: voiceConfig.voice,
          speed: voiceConfig.speechRate,
          signal,
        });
        if (typeof AudioContext !== 'undefined') {
          audioContext = new AudioContext();
          addAudioContextCleanup();
          ttsBuffer = await audioContext.decodeAudioData(tts.audioData.slice(0));
        }
      }
      if (typeof AudioContext !== 'undefined' && (voiceConfig.enabled || tracks.length > 0)) {
        try {
          audioContext ??= new AudioContext();
          addAudioContextCleanup();
          const destination = audioContext.createMediaStreamDestination();
          const sourceAudio = audioContext.createMediaElementSource(video);
          const sourceGain = audioContext.createGain();
          sourceGain.gain.value = voiceConfig.enabled ? voiceConfig.sourceAudioVolume : 1;
          sourceAudio.connect(sourceGain).connect(destination);
          tracks.push(...destination.stream.getAudioTracks());
          video.muted = false;
          if (ttsBuffer) {
            const voiceSource = audioContext.createBufferSource();
            voiceSource.buffer = ttsBuffer;
            voiceSource.playbackRate.value = voiceConfig.speechRate;
            voiceSource.connect(destination);
            voiceSource.start();
          }
          await audioContext.resume();
        } catch (error) {
          throw new RenderAdapterError('Không thể trộn âm thanh nguồn và giọng đọc TTS.', {
            cause: error,
            retryable: false,
          });
        }
      }
      const activeRecorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: this.options.videoBitsPerSecond,
      });
      recorder = activeRecorder;
      const chunks: Blob[] = [];
      activeRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      activeRecorder.start(250);

      let outputElapsed = 0;
      for (let shotIndex = 0; shotIndex < plan.shots.length; shotIndex += 1) {
        throwIfAborted(signal);
        const shot = plan.shots[shotIndex]!;
        await seekVideo(video, shot.sourceStartSec, signal, this.options.mediaTimeoutMs);
        video.playbackRate = shot.playbackRate;
        await video.play();
        const shotStart = performance.now();
        await new Promise<void>((resolve, reject) => {
          let rafId = 0;
          const onAbort = () => {
            cancelAnimationFrame(rafId);
            reject(new RenderAbortedError());
          };
          const frame = (now: number) => {
            if (signal.aborted) {
              onAbort();
              return;
            }
            const elapsed = Math.min(shot.durationSec, (now - shotStart) / 1000);
            drawShot(
              ctx,
              video,
              width,
              height,
              shot,
              elapsed,
              outputElapsed + elapsed,
              plan,
              slot.overlay,
            );
            if (shotIndex > 0 && elapsed < 0.35) {
              drawTransition(ctx, previousFrame, shot.transitionIn, elapsed / 0.35, width, height);
            }
            const ratio = Math.min(1, (outputElapsed + elapsed) / durationSec);
            onProgress(
              0.1 + ratio * 0.82,
              `Đang dựng cảnh ${shotIndex + 1}/${plan.shots.length} & chuyển cảnh`,
            );
            if (elapsed >= shot.durationSec) {
              signal.removeEventListener('abort', onAbort);
              resolve();
              return;
            }
            rafId = requestAnimationFrame(frame);
          };
          signal.addEventListener('abort', onAbort, { once: true });
          rafId = requestAnimationFrame(frame);
        });
        video.pause();
        previousContext.drawImage(canvas, 0, 0, width, height);
        outputElapsed += shot.durationSec;
      }

      onProgress(0.95, 'Đang hoàn thiện file video');
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => {
            reject(new RenderAdapterError('MediaRecorder không hoàn tất trong thời gian chờ.'));
          },
          Math.max(10_000, durationSec * 1000),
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
      onProgress(1, 'Hoàn tất');
      const blob = new Blob(chunks, { type: mimeType.split(';')[0] ?? 'video/webm' });
      if (blob.size === 0) {
        throw new RenderAdapterError('MediaRecorder tạo file video rỗng.', { retryable: false });
      }
      return { blob, mimeType: blob.type || mimeType, durationSec, width, height };
    } catch (error) {
      if (signal.aborted || error instanceof RenderAbortedError) throw new RenderAbortedError();
      if (error instanceof RenderAdapterError) throw error;
      throw new RenderAdapterError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    } finally {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch {
          // Resource cleanup should not mask the render error.
        }
      }
    }
  }
}
