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
export const TRANSITION_DURATION_SEC = 0.32;
export const SHOT_READY_WAIT_MS = 250;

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

export interface VideoStallGuardResult {
  safeTargetTime: number;
  recoveredPlay: boolean;
  recoveredSeek: boolean;
}

/**
 * Zero-Freeze Video Playback Guard & Stall Recovery (TASK-023):
 *  - Clamps target playback time safely inside `[0, videoDuration - 0.15s]`.
 *  - Automatically calls `video.play()` if the element paused or ended mid-shot.
 *  - Re-syncs `video.currentTime` if the decoder drifts/stalls > `0.45s` behind schedule.
 */
export function ensureVideoPlaybackProgress(
  video: Pick<
    HTMLVideoElement,
    'paused' | 'ended' | 'readyState' | 'seeking' | 'currentTime' | 'duration' | 'play'
  >,
  shot: Pick<SceneShotContract, 'sourceStartSec' | 'sourceEndSec' | 'playbackRate'>,
  shotLocalElapsedSec: number,
  options: { allowSeekRecovery?: boolean } = {},
): VideoStallGuardResult {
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

  if (readyOk && (video.paused || video.ended)) {
    recoveredPlay = true;
    try {
      void Promise.resolve(video.play()).catch(() => undefined);
    } catch {
      /* ignore synchronous play rejection */
    }
  }

  const allowSeek = options.allowSeekRecovery ?? true;
  if (
    allowSeek &&
    readyOk &&
    video.seeking !== true &&
    Math.abs(video.currentTime - safeTargetTime) > 0.45
  ) {
    video.currentTime = safeTargetTime;
    recoveredSeek = true;
  }

  return { safeTargetTime, recoveredPlay, recoveredSeek };
}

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

/** Smooth cubic easing used for Ken Burns motion & transitions (TASK-020). */
export function easeInOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped < 0.5 ? 4 * clamped * clamped * clamped : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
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
 * Gates multi-source `<video>` audio channels so ONLY the active shot's source
 * emits sound while all other loaded source videos stay muted at gain `0` (TASK-017).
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

  // Dark frosted luxury backdrop + subtle radial spotlight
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

  // Optional centered brand logo above CTA headline
  let cursorY = canvasHeight * 0.38;
  if (logoImage && brandKit.logoEnabled) {
    const logoW = Math.round(canvasWidth * 0.22);
    const ratio = logoImage.width > 0 ? logoImage.height / logoImage.width : 1;
    const logoH = Math.max(24, Math.round(logoW * ratio));
    ctx.drawImage(logoImage, (canvasWidth - logoW) / 2, cursorY - logoH - 28, logoW, logoH);
    cursorY += 16;
  }

  // Bold CTA Headline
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

  // Subtext below headline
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

  // Highlighted CTA Pill Button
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

function drawShot(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  lastGoodFrame: HTMLCanvasElement | null,
  width: number,
  height: number,
  shot: SceneShotContract,
  elapsedSec: number,
  timelineSec: number,
  totalDurationSec: number,
  plan: VideoEditPlanContract,
  overlay: Readonly<OverlayStyle>,
  brandKit: Readonly<BrandKitContract>,
  logoImage: (CanvasImageSource & { width: number; height: number }) | null,
  timedSubtitleGroups: readonly TimedSubtitleGroup[] = [],
  subtitleClockSec: number = timelineSec,
): void {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);

  // Frame-Safety Guard (TASK-020): fall back to last valid frame if video is seeking / buffering.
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

  // Sub-pixel smooth Ken Burns motion using easeInOutCubic (no Math.floor -> zero 1px jitter).
  const cover = Math.max(width / sourceWidth, height / sourceHeight);
  const progress = Math.min(1, Math.max(0, elapsedSec / Math.max(0.05, shot.durationSec)));
  const eased = easeInOutCubic(progress);
  const zoom =
    shot.motionEffect === 'ken-burns-in'
      ? 1 + eased * 0.05
      : shot.motionEffect === 'ken-burns-out'
        ? 1.05 - eased * 0.05
        : shot.motionEffect === 'static-punch'
          ? 1.03
          : 1;
  const pan =
    shot.motionEffect === 'pan-left'
      ? (0.5 - eased) * width * 0.05
      : shot.motionEffect === 'pan-right'
        ? (eased - 0.5) * width * 0.05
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
    drawableSource,
    (width - drawnWidth) / 2 + pan,
    (height - drawnHeight) / 2,
    drawnWidth,
    drawnHeight,
  );
  ctx.restore();

  const hasWordTimings = timedSubtitleGroups.length > 0;
  const activeCaptions = plan.captions.filter((caption) => {
    if (hasWordTimings && caption.kind !== 'hook') return false;
    const effectiveEnd = caption.kind === 'hook' ? Math.min(caption.endSec, 2.8) : caption.endSec;
    return timelineSec >= caption.startSec && timelineSec < effectiveEnd;
  });
  activeCaptions.forEach((caption) =>
    drawPlannedCaption(ctx, caption, width, height, timelineSec, overlay),
  );

  // TASK-021 & TASK-023: When real TTS word timings exist, render precision karaoke phrases locked to ttsElapsedSec.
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
 *  - Broadcast Hook (0s – 2.8s): positioned cleanly in the top 1/3 safe zone (~17.5% height,
 *    inside 16%–22%), compact font, max 2 balanced lines (orphan-free), rounded pill &
 *    smooth `easeInOutCubic` reveal/exit so the center subject/product stays unobstructed.
 *  - Body/CTA subtitles lock to the bottom (`textBaseline = 'bottom'`) at
 *    `height * (1 - bottomMarginPct / 100)` (default 78% TikTok/Reels safe zone), max 2
 *    balanced lines, with per-word karaoke highlight.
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
 * Draws a smooth cinema transition between shots (TASK-013 & TASK-020):
 * supports `crossfade`, `zoom-punch`, `slide-left`, `slide-up`, `flash-cut`,
 * plus pro FX `whip-pan`, `zoom-blur`, and `light-leak`.
 *
 * GPU optimization (TASK-020): when `quarterBlurCanvas` (1/4-scale offscreen canvas) is supplied,
 * blur passes run at 1/16th pixel area on the scratch canvas instead of applying `ctx.filter = blur`
 * directly on the full-HD output canvas every frame.
 */
export function drawTransition(
  ctx: CanvasRenderingContext2D,
  previous: HTMLCanvasElement,
  transition: SceneShotContract['transitionIn'],
  progress: number,
  width: number,
  height: number,
  quarterBlurCanvas?: HTMLCanvasElement | null,
): void {
  const clamped = Math.min(1, Math.max(0, progress));
  const eased = easeInOutCubic(clamped);

  const renderBlurredSource = (blurPx: number): HTMLCanvasElement => {
    if (!quarterBlurCanvas) return previous;
    const qCtx = quarterBlurCanvas.getContext('2d');
    if (!qCtx) return previous;
    const qw = quarterBlurCanvas.width;
    const qh = quarterBlurCanvas.height;
    qCtx.save();
    qCtx.clearRect(0, 0, qw, qh);
    const scaledBlur = Math.max(1, Math.round(blurPx / 4));
    qCtx.filter = `blur(${scaledBlur}px)`;
    qCtx.drawImage(previous, 0, 0, qw, qh);
    qCtx.restore();
    return quarterBlurCanvas;
  };

  ctx.save();
  if (transition === 'crossfade') {
    ctx.globalAlpha = 1 - eased;
    ctx.drawImage(previous, 0, 0, width, height);
  } else if (transition === 'zoom-punch') {
    const scale = 1 + eased * 0.24;
    ctx.globalAlpha = 1 - eased;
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
    const blurPx = Math.round(Math.sin(clamped * Math.PI) * 14);
    const drawTarget = quarterBlurCanvas ? renderBlurredSource(blurPx) : previous;
    if (!quarterBlurCanvas) {
      ctx.filter = blurPx > 0 ? `blur(${blurPx}px)` : 'none';
    }
    ctx.globalAlpha = Math.max(0, 1 - eased * 0.92);
    ctx.drawImage(drawTarget, offset, 0, width, height);
    // Multi-layer directional motion trail without taxing main-canvas blur.
    ctx.globalAlpha = Math.sin(clamped * Math.PI) * 0.36;
    ctx.drawImage(drawTarget, offset - width * 0.08, 0, width, height);
    ctx.drawImage(drawTarget, offset + width * 0.06, 0, width, height);
  } else if (transition === 'zoom-blur') {
    const scale = 1 + eased * 0.42;
    const blurPx = Math.round(Math.sin(clamped * Math.PI) * 16);
    const drawTarget = quarterBlurCanvas ? renderBlurredSource(blurPx) : previous;
    if (!quarterBlurCanvas) {
      ctx.filter = blurPx > 0 ? `blur(${blurPx}px)` : 'none';
    }
    ctx.globalAlpha = Math.max(0, 1 - eased);
    ctx.drawImage(
      drawTarget,
      (width - width * scale) / 2,
      (height - height * scale) / 2,
      width * scale,
      height * scale,
    );
    // Secondary outer radial halo for smooth zoom-blur depth.
    const haloScale = 1 + eased * 0.56;
    ctx.globalAlpha = Math.sin(clamped * Math.PI) * 0.28;
    ctx.drawImage(
      drawTarget,
      (width - width * haloScale) / 2,
      (height - height * haloScale) / 2,
      width * haloScale,
      height * haloScale,
    );
  } else if (transition === 'light-leak') {
    ctx.globalAlpha = Math.max(0, 1 - eased);
    ctx.drawImage(previous, 0, 0, width, height);

    const intensity = Math.sin(clamped * Math.PI);
    const sweepX = width * (clamped * 1.4 - 0.2);
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = Math.min(1, intensity * 0.92);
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
  };

  constructor(options: ProEditorCanvasAdapterOptions = {}) {
    this.options = {
      fallbackMode: options.fallbackMode ?? 'auto',
      mediaTimeoutMs: options.mediaTimeoutMs ?? 15_000,
      videoBitsPerSecond: options.videoBitsPerSecond ?? 5_000_000,
      ttsFallbackMode: options.ttsFallbackMode,
      fetchImpl: options.fetchImpl,
      storageOverride: options.storageOverride,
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

    const disposers: Array<() => void> = [];
    let recorder: MediaRecorder | null = null;
    try {
      // Pre-Seek Lookahead Dual Deck (TASK-020 & TASK-023):
      // Allocate 2 independent A/B <video> elements for ANY source referenced more than once
      // across the plan so pre-seeking shot k+1 NEVER disturbs shot k or outgoing transition k-1.
      const neededSourceIds = resolveUniqueShotSourceIds(plan, manifest.source.id);
      const sourceUsageCounts = new Map<string, number>();
      for (const shot of plan.shots) {
        const sid = shot.sourceAssetId ?? manifest.source.id;
        sourceUsageCounts.set(sid, (sourceUsageCounts.get(sid) ?? 0) + 1);
      }

      interface DeckChannel {
        channelId: string;
        sourceId: string;
        video: HTMLVideoElement;
        lastGoodFrame: HTMLCanvasElement;
      }

      const channelsBySource = new Map<string, DeckChannel[]>();
      const allChannels: DeckChannel[] = [];

      for (const sourceId of neededSourceIds) {
        throwIfAborted(signal);
        const blob = req.sourceBlobsById?.[sourceId] ?? source;
        const sourceUrl = URL.createObjectURL(blob);
        disposers.push(() => URL.revokeObjectURL(sourceUrl));
        const slotCount = (sourceUsageCounts.get(sourceId) ?? 0) > 1 ? 2 : 1;
        const slots: DeckChannel[] = [];

        for (let slotIdx = 0; slotIdx < slotCount; slotIdx += 1) {
          throwIfAborted(signal);
          const video = document.createElement('video');
          disposers.push(() => {
            video.pause();
            video.removeAttribute('src');
            video.load();
          });
          video.preload = 'auto';
          video.playsInline = true;
          video.muted = true;
          const metadata = waitForMediaEvent(
            video,
            'loadeddata',
            signal,
            this.options.mediaTimeoutMs,
          );
          video.src = sourceUrl;
          await metadata;

          const lastGoodFrame = document.createElement('canvas');
          lastGoodFrame.width = width;
          lastGoodFrame.height = height;

          const channel: DeckChannel = {
            channelId: `${sourceId}#${slotIdx}`,
            sourceId,
            video,
            lastGoodFrame,
          };
          slots.push(channel);
          allChannels.push(channel);
        }
        channelsBySource.set(sourceId, slots);
      }

      // Assign a concrete deck channel per shot so consecutive shots ALWAYS use distinct <video> elements.
      const shotChannels: DeckChannel[] = [];
      let prevAssignedChannelId: string | null = null;
      for (let i = 0; i < plan.shots.length; i += 1) {
        const shotSourceId = plan.shots[i]!.sourceAssetId ?? manifest.source.id;
        const pool = channelsBySource.get(shotSourceId) ?? [allChannels[0]!];
        const picked = pool.find((ch) => ch.channelId !== prevAssignedChannelId) ?? pool[0]!;
        shotChannels.push(picked);
        prevAssignedChannelId = picked.channelId;
      }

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
      // 1/4-scale scratch canvas for GPU-friendly blur transitions (16x fewer pixels than Full-HD).
      const quarterBlurCanvas = document.createElement('canvas');
      quarterBlurCanvas.width = Math.max(64, Math.round(width / 4));
      quarterBlurCanvas.height = Math.max(64, Math.round(height / 4));

      const canvasStream = canvas.captureStream(manifest.config.fps);
      const videoTracks = canvasStream.getVideoTracks();
      const audioTracks: MediaStreamTrack[] = [];
      disposers.push(() => {
        videoTracks.forEach((track) => track.stop());
        audioTracks.forEach((track) => track.stop());
      });
      let audioContext: AudioContext | null = null;
      let audioContextCleanupAdded = false;
      const addAudioContextCleanup = () => {
        if (audioContext && !audioContextCleanupAdded) {
          audioContextCleanupAdded = true;
          disposers.push(() => void audioContext?.close());
        }
      };
      let ttsBuffer: AudioBuffer | null = null;
      let timedSubtitleGroups: TimedSubtitleGroup[] = [];
      let bgmBuffer: AudioBuffer | null = null;
      let masteringGraph: MasteringAudioGraphHandle | null = null;
      const voiceConfig = { ...DEFAULT_VOICE_CONFIG, ...manifest.config.voiceConfig };
      const bgmConfig = resolveEffectiveBgmConfig(manifest.config.bgmConfig ?? DEFAULT_BGM_CONFIG);

      if (voiceConfig.enabled && slot.contentText.trim()) {
        const effectiveVoice = slot.voiceOverride ?? voiceConfig.voice;
        onProgress(0.08, `Đang tổng hợp giọng đọc AI (${effectiveVoice})`);
        try {
          const tts = await synthesizeSpeechWithTtsAdapter({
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
          let rawWordTimings = tts.wordTimings ?? [];
          if (typeof AudioContext !== 'undefined') {
            audioContext = new AudioContext();
            addAudioContextCleanup();
            const decodable = ensureDecodableAudioBuffer(tts.audioData, tts.mimeType);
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
            // TASK-023: Snappy 3–5 word karaoke groups for responsive real-time Vietnamese reading.
            timedSubtitleGroups = buildWordTimedSubtitleGroups(rawWordTimings, 3, 5);
          }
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
            ttsBuffer = null;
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

      if (bgmConfig.enabled && req.bgmSource && typeof AudioContext !== 'undefined') {
        onProgress(0.09, 'Đang giải mã nhạc nền & lập lịch Auto-Ducking');
        audioContext ??= new AudioContext();
        addAudioContextCleanup();
        const decodedBgm = await decodeBgmBlob(req.bgmSource, audioContext);
        bgmBuffer = decodedBgm.buffer;
      }

      // TASK-023: Sync effectiveDurationSec and normalize shots proportionally so shot k/N and % progress never desync.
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

      const sourceGainsById = new Map<string, GainNode>();
      const activeSourceVolume =
        voiceConfig.enabled && Boolean(ttsBuffer) ? voiceConfig.sourceAudioVolume : 1;

      if (
        typeof AudioContext !== 'undefined' &&
        (voiceConfig.enabled || Boolean(bgmBuffer) || videoTracks.length > 0)
      ) {
        try {
          audioContext ??= new AudioContext();
          addAudioContextCleanup();
          const audioDest = audioContext.createMediaStreamDestination();
          const sourceMixBus = audioContext.createGain();
          sourceMixBus.gain.value = 1;

          for (const channel of allChannels) {
            try {
              const mediaSource = audioContext.createMediaElementSource(channel.video);
              const perSourceGain = audioContext.createGain();
              perSourceGain.gain.value = 0;
              mediaSource.connect(perSourceGain);
              perSourceGain.connect(sourceMixBus);
              sourceGainsById.set(channel.channelId, perSourceGain);
              channel.video.muted = false;
            } catch {
              // Some headless/muted elements cannot attach MediaElementAudioSourceNode; keep TTS & BGM alive.
              channel.video.muted = true;
            }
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
          disposers.push(() => masteringGraph?.stop());
          audioTracks.push(...audioDest.stream.getAudioTracks());
        } catch (error) {
          throw new RenderAdapterError(
            'Không thể trộn âm thanh nguồn, nhạc nền và giọng đọc TTS.',
            {
              cause: error,
              retryable: false,
            },
          );
        }
      }
      const brandKit: BrandKitContract = { ...DEFAULT_BRAND_KIT, ...manifest.config.brandKit };
      let logoImage: (CanvasImageSource & { width: number; height: number }) | null = null;
      if (brandKit.logoEnabled && req.logoSource) {
        const loadedLogo = await loadLogoBitmap(req.logoSource);
        if (loadedLogo) {
          logoImage = loadedLogo.image;
          disposers.push(loadedLogo.dispose);
        }
      }

      const recorderMimeType = pickRecorderMimeType(manifest.config.outputFormat, {
        hasAudio: audioTracks.length > 0,
      });
      if (!recorderMimeType) {
        throw new RenderAdapterError('Trình duyệt không hỗ trợ MediaRecorder cho video.', {
          retryable: false,
        });
      }

      const combinedStream = new MediaStream([...videoTracks, ...audioTracks]);
      const activeRecorder = new MediaRecorder(combinedStream, {
        mimeType: recorderMimeType,
        videoBitsPerSecond: this.options.videoBitsPerSecond,
      });
      recorder = activeRecorder;
      const chunks: Blob[] = [];
      activeRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };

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
        // Start TTS & BGM strictly after MediaRecorder has started (+50ms lead-in) to avoid clipping the first word.
        masteringGraph.start(ttsStartAudioTime);
      }

      // Pre-seek Shot #0 before entering the frame loop.
      const firstShot = effectiveShots[0];
      const firstChannel = shotChannels[0];
      if (firstShot && firstChannel) {
        await seekVideo(
          firstChannel.video,
          firstShot.sourceStartSec,
          signal,
          this.options.mediaTimeoutMs,
        );
      }

      const preSeekedShotIndices = new Set<number>([0]);
      let prevLiveChannel: DeckChannel | null = null;
      let prevLiveShot: SceneShotContract | null = null;
      let prevShotStartOutputSec = 0;
      let outputElapsed = 0;

      for (let shotIndex = 0; shotIndex < effectiveShots.length; shotIndex += 1) {
        throwIfAborted(signal);
        const shot = effectiveShots[shotIndex]!;
        const activeChannel = shotChannels[shotIndex]!;
        const activeVideo = activeChannel.video;
        const nextShot = effectiveShots[shotIndex + 1] ?? null;
        const nextChannel = shotChannels[shotIndex + 1] ?? null;

        // Pause channels other than the active shot and the outgoing live transition channel.
        for (const ch of allChannels) {
          if (
            ch.channelId !== activeChannel.channelId &&
            ch.channelId !== prevLiveChannel?.channelId
          ) {
            ch.video.pause();
          }
        }
        switchActiveSourceAudio(sourceGainsById, activeChannel.channelId, activeSourceVolume);

        const effectiveRate = Math.max(
          LIMITS.minShotPlaybackRate,
          Math.min(LIMITS.maxShotPlaybackRate, shot.playbackRate),
        );
        const alreadyReady =
          preSeekedShotIndices.has(shotIndex) &&
          Math.abs(activeVideo.currentTime - shot.sourceStartSec) < 0.15 &&
          isVideoFrameReady(activeVideo);
        if (!alreadyReady) {
          await seekVideo(activeVideo, shot.sourceStartSec, signal, this.options.mediaTimeoutMs);
        }
        // TASK-023: Bounded readiness wait (<= 250ms) so incoming shot never drops into black/frozen frame.
        if (!isVideoFrameReady(activeVideo)) {
          await waitUntilVideoPlayable(activeVideo, signal, SHOT_READY_WAIT_MS);
        }
        activeVideo.playbackRate = effectiveRate;
        await activeVideo.play().catch(async () => {
          activeVideo.muted = true;
          await activeVideo.play().catch(() => undefined);
        });

        const shotStartPerf = performance.now();
        const shotStartAudio =
          audioContext && audioContext.state === 'running' ? audioContext.currentTime : null;
        let preSeekTriggered = false;
        let prevChannelPaused = false;
        let lastRecoverySeekMs = shotStartPerf;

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
            // Prefer AudioContext hardware clock when advancing for tight A/V sync; fall back to performance.now().
            const audioElapsed =
              audioContext && audioContext.state === 'running' && shotStartAudio !== null
                ? audioContext.currentTime - shotStartAudio
                : 0;
            const perfElapsed = (now - shotStartPerf) / 1000;
            const rawElapsed = audioElapsed > 0.001 ? audioElapsed : perfElapsed;
            const elapsed = Math.min(shot.durationSec, Math.max(0, rawElapsed));
            const timelineSec = Math.min(effectiveDurationSec, outputElapsed + elapsed);
            // TASK-023: Lock real-time karaoke subtitle clock strictly to actual TTS playback start.
            const ttsElapsedSec =
              audioContext && audioContext.state === 'running' && ttsStartAudioTime !== null
                ? Math.max(0, audioContext.currentTime - ttsStartAudioTime)
                : timelineSec;

            // Pre-Seek Lookahead (TASK-020): prepare shot k+1 in background when <= 0.9s remains.
            if (
              !preSeekTriggered &&
              nextShot &&
              nextChannel &&
              nextChannel.channelId !== activeChannel.channelId &&
              shot.durationSec - elapsed <= PRE_SEEK_LOOKAHEAD_SEC
            ) {
              preSeekTriggered = true;
              preSeekedShotIndices.add(shotIndex + 1);
              const nextRate = Math.max(
                LIMITS.minShotPlaybackRate,
                Math.min(LIMITS.maxShotPlaybackRate, nextShot.playbackRate),
              );
              nextChannel.video.playbackRate = nextRate;
              if (Math.abs(nextChannel.video.currentTime - nextShot.sourceStartSec) >= 0.02) {
                nextChannel.video.currentTime = nextShot.sourceStartSec;
              }
            }

            // TASK-023: Zero-Freeze Stall Recovery + safe bounds guard on activeVideo before drawing.
            const guard = ensureVideoPlaybackProgress(activeVideo, shot, elapsed, {
              allowSeekRecovery: now - lastRecoverySeekMs >= 350,
            });
            if (guard.recoveredSeek) {
              lastRecoverySeekMs = now;
            }

            drawShot(
              ctx,
              activeVideo,
              activeChannel.lastGoodFrame,
              width,
              height,
              shot,
              elapsed,
              timelineSec,
              effectiveDurationSec,
              effectivePlan,
              slot.overlay,
              brandKit,
              logoImage,
              timedSubtitleGroups,
              ttsElapsedSec,
            );

            // Live dual-video transition: keep previous video running smoothly across TRANSITION_DURATION_SEC.
            if (shotIndex > 0 && elapsed < TRANSITION_DURATION_SEC) {
              if (prevLiveChannel && prevLiveShot && isVideoFrameReady(prevLiveChannel.video)) {
                const prevElapsed = Math.min(
                  prevLiveShot.durationSec,
                  Math.max(0, timelineSec - prevShotStartOutputSec),
                );
                drawShot(
                  previousContext,
                  prevLiveChannel.video,
                  prevLiveChannel.lastGoodFrame,
                  width,
                  height,
                  prevLiveShot,
                  prevElapsed,
                  timelineSec,
                  effectiveDurationSec,
                  effectivePlan,
                  slot.overlay,
                  brandKit,
                  logoImage,
                  timedSubtitleGroups,
                  ttsElapsedSec,
                );
              }
              drawTransition(
                ctx,
                previousFrame,
                shot.transitionIn,
                elapsed / TRANSITION_DURATION_SEC,
                width,
                height,
                quarterBlurCanvas,
              );
            } else if (prevLiveChannel && !prevChannelPaused) {
              prevChannelPaused = true;
              prevLiveChannel.video.pause();
            }

            // Synchronize progress % strictly to normalized timelineSec so % and shot k/N never diverge.
            const ratio = Math.min(
              1,
              Math.max(0, timelineSec / Math.max(0.1, effectiveDurationSec)),
            );
            onProgress(
              0.1 + ratio * 0.82,
              `Đang dựng cảnh ${shotIndex + 1}/${effectiveShots.length} & chuyển cảnh`,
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

        // Snapshot current frame as fallback & keep activeChannel live for the next shot's transition.
        previousContext.drawImage(canvas, 0, 0, width, height);
        if (prevLiveChannel && prevLiveChannel.channelId !== activeChannel.channelId) {
          prevLiveChannel.video.pause();
        }
        prevLiveChannel = activeChannel;
        prevLiveShot = shot;
        prevShotStartOutputSec = outputElapsed;
        if (!nextShot) {
          activeVideo.pause();
        }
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
      onProgress(1, 'Hoàn tất');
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
