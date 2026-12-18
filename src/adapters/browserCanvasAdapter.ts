/**
 * Phase-1 Local Renderer: 100% in-browser, zero upload.
 *
 * Pipeline:
 *   source Blob ─► hidden <video> (seek to [segment.startSec, segment.endSec])
 *               ─► <canvas> (fit/blur-fill + timed Hook / Subtitle / Caption-CTA overlay)
 *               ─► canvas.captureStream(fps) [+ silent WebAudio passthrough]
 *               ─► MediaRecorder ─► previewable & downloadable .webm / .mp4 Blob
 *
 * Safe Test / jsdom Fallback:
 *   In jsdom or headless Node test environments where `MediaRecorder` /
 *   `canvas.captureStream` do not exist, the adapter falls back gracefully
 *   (`fallbackMode: 'auto'`), respecting `AbortSignal` and reporting progress
 *   while returning a deterministic non-empty video `Blob`.
 */
import {
  DEFAULT_OVERLAY_STYLE,
  LIMITS,
  type OutputFormat,
  type OverlayBackdropStyle,
  type OverlayStyle,
  type TtsWordTimingContract,
} from '../domain/contracts';
import {
  activeCues,
  buildOverlayTimeline,
  isAbortError,
  RenderAbortedError,
  RenderAdapterError,
  resolveOutputSize,
  throwIfAborted,
  type AdapterCapabilities,
  type OverlayCue,
  type RenderRequest,
  type RenderResult,
  type VideoRenderAdapter,
} from './videoRenderAdapter';

export const BROWSER_CANVAS_ADAPTER_ID = 'browser-canvas';
export const DEFAULT_BATCH_RENDER_FPS = 25;
export const DEFAULT_VIDEO_BITS_PER_SECOND = 3_500_000;

const MIME_CANDIDATES: Record<OutputFormat, readonly string[]> = {
  mp4: ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4'],
  webm: [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
  ],
};

const AUDIO_VIDEO_MIME_CANDIDATES: Record<OutputFormat, readonly string[]> = {
  webm: [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
  ],
  mp4: [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
    'video/mp4',
  ],
};

export type FitMode = 'cover' | 'blur-fill';
export type FallbackMode = 'auto' | 'always' | 'never';

export interface BrowserCanvasAdapterOptions {
  /** `blur-fill` keeps the full frame centered on top of a blurred background. */
  fitMode?: FitMode;
  /** Best-effort silent passthrough of the source audio track. */
  includeAudio?: boolean;
  videoBitsPerSecond?: number;
  /** Timeout for media metadata/seek events in real browsers. */
  mediaTimeoutMs?: number;
  /**
   * Controls safe fallback when MediaRecorder/captureStream are unavailable:
   * - `'auto'` (default): enabled automatically in jsdom / headless Node test envs.
   * - `'always'`: always use the synthetic fallback (useful in unit tests).
   * - `'never'`: always require native browser MediaRecorder.
   */
  fallbackMode?: FallbackMode;
}

// ─── Feature & Environment Detection ──────────────────────────────────────────

export function isJsdomOrTestEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return true;
  }
  return /jsdom|happy-dom/i.test(navigator.userAgent);
}

export function isRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function'
  );
}

export function pickRecorderMimeType(
  format: OutputFormat,
  options: { hasAudio?: boolean } = {},
): string | null {
  if (!isRecordingSupported()) return null;
  const order = options.hasAudio
    ? AUDIO_VIDEO_MIME_CANDIDATES[format]
    : format === 'mp4'
      ? [...MIME_CANDIDATES.mp4, ...MIME_CANDIDATES.webm]
      : [...MIME_CANDIDATES.webm, ...MIME_CANDIDATES.mp4];
  return order.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? null;
}

export function supportedOutputFormats(): OutputFormat[] {
  if (!isRecordingSupported()) return ['webm'];
  const supported = (Object.keys(MIME_CANDIDATES) as OutputFormat[]).filter((format) =>
    MIME_CANDIDATES[format].some((mime) => MediaRecorder.isTypeSupported(mime)),
  );
  return supported.length > 0 ? supported : ['webm'];
}

// ─── Hidden <video> Helpers ───────────────────────────────────────────────────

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

// ─── Canvas Rendering (Video Frame + Hook / Subtitle / Caption-CTA Overlay) ───

export function drawFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  width: number,
  height: number,
  fitMode: FitMode,
): void {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;

  const cover = Math.max(width / vw, height / vh);
  if (fitMode === 'blur-fill') {
    const contain = Math.min(width / vw, height / vh);
    ctx.save();
    ctx.filter = 'blur(28px) brightness(0.55)';
    ctx.drawImage(
      video,
      (width - vw * cover) / 2,
      (height - vh * cover) / 2,
      vw * cover,
      vh * cover,
    );
    ctx.restore();
    ctx.drawImage(
      video,
      (width - vw * contain) / 2,
      (height - vh * contain) / 2,
      vw * contain,
      vh * contain,
    );
  } else {
    ctx.drawImage(
      video,
      (width - vw * cover) / 2,
      (height - vh * cover) / 2,
      vw * cover,
      vh * cover,
    );
  }
}

export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/u).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      let rest = word;
      while (ctx.measureText(rest).width > maxWidth && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > maxWidth) cut--;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    if (line) lines.push(line);
  }
  return lines;
}

export type Anchor = 'top' | 'center' | 'bottom';

export interface TextBlockOptions {
  anchorY: number;
  anchor: Anchor;
  backdropStyle: OverlayBackdropStyle;
  fontPx: number;
  bold: boolean;
  color: string;
  backgroundOpacity: number;
  alpha: number;
}

export interface BottomKaraokeSubtitleOptions {
  bottomMarginPct: number;
  backdropStyle: OverlayBackdropStyle;
  fontPx: number;
  bold?: boolean;
  textColor: string;
  highlightColor: string;
  karaokeHighlight: boolean;
  backgroundOpacity: number;
  alpha: number;
  elapsedInCueSec: number;
  cueDurationSec: number;
  maxLines?: number;
  maxWordsPerPhrase?: number;
}

export interface BottomKaraokeSubtitleLayout {
  anchorY: number;
  topY: number;
  lines: string[];
  phrase: string;
  activeWordIndex: number;
  textBaseline: 'bottom';
}

export function computeBottomSubtitleAnchorY(
  canvasHeight: number,
  bottomMarginPct: number,
): number {
  const clampedPct = Math.min(
    LIMITS.maxBottomMarginPct,
    Math.max(LIMITS.minBottomMarginPct, bottomMarginPct),
  );
  return canvasHeight * (1 - clampedPct / 100);
}

export function splitSubtitlePhrases(text: string, maxWords = 7): string[] {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [];
  const limit = Math.max(4, Math.min(8, maxWords));
  if (words.length <= limit + 1) return [words.join(' ')];
  const phrases: string[] = [];
  for (let i = 0; i < words.length; i += limit) {
    phrases.push(words.slice(i, i + limit).join(' '));
  }
  return phrases;
}

export function selectActiveSubtitlePhrase(
  text: string,
  elapsedInCueSec: number,
  cueDurationSec: number,
  maxWords = 7,
): { phrase: string; phraseElapsedSec: number; phraseDurationSec: number } {
  const phrases = splitSubtitlePhrases(text, maxWords);
  if (phrases.length === 0) {
    return { phrase: '', phraseElapsedSec: 0, phraseDurationSec: Math.max(0.1, cueDurationSec) };
  }
  const safeDuration = Math.max(0.1, cueDurationSec);
  const clampedElapsed = Math.min(safeDuration, Math.max(0, elapsedInCueSec));
  const phraseDurationSec = safeDuration / phrases.length;
  const phraseIndex = Math.min(
    phrases.length - 1,
    Math.max(0, Math.floor(clampedElapsed / phraseDurationSec)),
  );
  return {
    phrase: phrases[phraseIndex]!,
    phraseElapsedSec: Math.max(0, clampedElapsed - phraseIndex * phraseDurationSec),
    phraseDurationSec,
  };
}

export function computeKaraokeWordIndex(
  words: readonly string[],
  elapsedSec: number,
  durationSec: number,
): number {
  if (words.length <= 1) return 0;
  const progress = Math.min(0.9999, Math.max(0, elapsedSec / Math.max(0.05, durationSec)));
  return Math.min(words.length - 1, Math.floor(progress * words.length));
}

export interface TimedSubtitleGroup {
  words: TtsWordTimingContract[];
  text: string;
  startSec: number;
  endSec: number;
}

/**
 * Balanced 2-line subtitle wrapper (TASK-021):
 *  - Keeps short text on 1 line when it fits comfortably inside `maxWidth`.
 *  - When wrapping to 2 lines, splits words by balanced character & pixel length
 *    so a single orphan word (e.g. `"ôm"`, `"khi"`) NEVER drops alone onto line 2
 *    whenever there are >= 4 words.
 */
export function balanceSubtitleLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2,
): string[] {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [];
  if (words.length === 1 || maxLines <= 1) {
    return [words.join(' ')];
  }

  const fullText = words.join(' ');
  const fullWidth = ctx.measureText(fullText).width;
  if (fullWidth <= maxWidth) {
    return [fullText];
  }

  // Evaluate candidate 2-line splits; enforce >= 2 words per line when words.length >= 4.
  const minSplit = words.length >= 4 ? 2 : 1;
  const maxSplit = words.length >= 4 ? words.length - 2 : words.length - 1;

  let bestFitting: { lines: [string, string]; cost: number } | null = null;
  let bestFallback: { lines: [string, string]; cost: number } | null = null;

  for (let split = minSplit; split <= maxSplit; split += 1) {
    const line1 = words.slice(0, split).join(' ');
    const line2 = words.slice(split).join(' ');
    const w1 = ctx.measureText(line1).width;
    const w2 = ctx.measureText(line2).width;
    const charDiff = Math.abs(line1.length - line2.length);
    const widthDiff = Math.abs(w1 - w2) / Math.max(1, maxWidth);
    // Slight preference for balanced top-heavy pyramid (e.g. 4 + 3 words).
    const pyramidPenalty = line2.length > line1.length + 3 ? 1.2 : 0;
    const overflow = Math.max(0, w1 - maxWidth) + Math.max(0, w2 - maxWidth);
    const cost = charDiff * 1.4 + widthDiff * 8 + pyramidPenalty + overflow * 0.2;

    if (w1 <= maxWidth && w2 <= maxWidth) {
      if (!bestFitting || cost < bestFitting.cost) {
        bestFitting = { lines: [line1, line2], cost };
      }
    }
    if (!bestFallback || cost < bestFallback.cost) {
      bestFallback = { lines: [line1, line2], cost };
    }
  }

  const chosen = bestFitting?.lines ?? bestFallback?.lines;
  if (!chosen) {
    return wrapText(ctx, fullText, maxWidth).slice(0, maxLines);
  }

  // Ellipsize only if an extreme font/phrase still exceeds maxWidth on line 2.
  const [first, second] = chosen;
  if (ctx.measureText(second).width > maxWidth) {
    let trimmed = second;
    while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
      trimmed = trimmed.slice(0, -1).trimEnd();
    }
    return [first, `${trimmed}…`];
  }
  return [first, second];
}

export function clampToTwoSubtitleLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2,
): string[] {
  return balanceSubtitleLines(ctx, text, maxWidth, maxLines);
}

/**
 * Groups real TTS word timings into snappy, readable 3–5 word karaoke phrases (TASK-023)
 * using exact spoken `startSec` and `endSec` bounds without trailing 1-word orphans.
 */
export function buildWordTimedSubtitleGroups(
  wordTimings: readonly TtsWordTimingContract[],
  minWords = 3,
  maxWords = 5,
): TimedSubtitleGroup[] {
  const valid = wordTimings.filter(
    (w) =>
      w.text.trim().length > 0 &&
      Number.isFinite(w.startSec) &&
      Number.isFinite(w.endSec) &&
      w.endSec > w.startSec,
  );
  if (valid.length === 0) return [];

  const safeMin = Math.max(2, Math.min(minWords, maxWords));
  const safeMax = Math.max(safeMin, maxWords);
  const rawGroups: TtsWordTimingContract[][] = [];
  let current: TtsWordTimingContract[] = [];

  for (let i = 0; i < valid.length; i += 1) {
    const word = valid[i]!;
    current.push(word);
    const next = valid[i + 1];
    const hasSentenceEnd = /[.!?…;]$/u.test(word.text);
    const hasClauseEnd = /[,:]$/u.test(word.text);
    const hasPauseAfter = next !== undefined && next.startSec - word.endSec >= 0.28;

    const shouldFlush =
      current.length >= safeMax ||
      (hasSentenceEnd && current.length >= 2) ||
      (hasClauseEnd && current.length >= safeMin) ||
      (hasPauseAfter && current.length >= safeMin);

    if (shouldFlush) {
      rawGroups.push(current);
      current = [];
    }
  }
  if (current.length > 0) {
    rawGroups.push(current);
  }

  // Rebalance trailing 1-word orphan group with its predecessor.
  if (rawGroups.length >= 2) {
    const last = rawGroups[rawGroups.length - 1]!;
    const prev = rawGroups[rawGroups.length - 2]!;
    if (last.length === 1 || (last.length === 2 && prev.length >= safeMax)) {
      if (prev.length + last.length <= safeMax + 1) {
        prev.push(...last);
        rawGroups.pop();
      } else if (prev.length >= 4) {
        const combined = [...prev, ...last];
        const mid = Math.ceil(combined.length / 2);
        rawGroups[rawGroups.length - 2] = combined.slice(0, mid);
        rawGroups[rawGroups.length - 1] = combined.slice(mid);
      }
    }
  }

  return rawGroups.map((words) => ({
    words,
    text: words.map((w) => w.text).join(' '),
    startSec: words[0]!.startSec,
    endSec: words[words.length - 1]!.endSec,
  }));
}

/** Finds the active word-timed subtitle group for `timelineSec`. */
export function findActiveTimedSubtitleGroup(
  groups: readonly TimedSubtitleGroup[],
  timelineSec: number,
): TimedSubtitleGroup | null {
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]!;
    const next = groups[i + 1];
    const effectiveEnd = next ? Math.min(group.endSec + 0.05, next.startSec) : group.endSec + 0.12;
    if (timelineSec >= group.startSec - 0.015 && timelineSec <= effectiveEnd) {
      return group;
    }
  }
  return null;
}

/**
 * Renders one precision word-timed karaoke subtitle group using real TTS word
 * timestamps (`word.startSec <= ttsElapsedSec <= word.endSec`) and orphan-free
 * balanced 2-line wrapping (TASK-021 & TASK-023).
 */
export function drawWordTimedKaraokeSubtitle(
  ctx: CanvasRenderingContext2D,
  group: Readonly<TimedSubtitleGroup>,
  timelineSec: number,
  canvasWidth: number,
  canvasHeight: number,
  opts: Omit<BottomKaraokeSubtitleOptions, 'elapsedInCueSec' | 'cueDurationSec'>,
): BottomKaraokeSubtitleLayout {
  const groupDuration = Math.max(0.08, group.endSec - group.startSec);
  let activeWordIdx = 0;
  for (let i = 0; i < group.words.length; i += 1) {
    const w = group.words[i]!;
    if (timelineSec >= w.startSec - 0.01 && timelineSec <= w.endSec) {
      activeWordIdx = i;
      break;
    }
    if (timelineSec >= w.startSec - 0.01) {
      activeWordIdx = i;
    } else {
      break;
    }
  }

  // Compute exact synthetic elapsed/duration that maps directly onto `activeWordIdx`.
  const syntheticElapsed =
    group.words.length > 0
      ? ((activeWordIdx + 0.5) / group.words.length) * groupDuration
      : Math.max(0, timelineSec - group.startSec);

  return drawBottomKaraokeSubtitle(ctx, group.text, canvasWidth, canvasHeight, {
    ...opts,
    elapsedInCueSec: syntheticElapsed,
    cueDurationSec: groupDuration,
    maxWordsPerPhrase: Math.max(5, group.words.length),
  });
}

/**
 * CapCut-style bottom-locked subtitle renderer (TASK-012):
 *  - Anchors bottom-up (`textBaseline = 'bottom'`) at `canvasHeight * (1 - bottomMarginPct / 100)`.
 *  - Restricts text to short 4–8 word phrases & max 2 lines so center product area stays clear.
 *  - Highlights active spoken word in `highlightColor` with subtle 1.06x pop-in + dark stroke.
 */
export function drawBottomKaraokeSubtitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  canvasWidth: number,
  canvasHeight: number,
  opts: BottomKaraokeSubtitleOptions,
): BottomKaraokeSubtitleLayout {
  const anchorY = computeBottomSubtitleAnchorY(canvasHeight, opts.bottomMarginPct);
  const { phrase, phraseElapsedSec, phraseDurationSec } = selectActiveSubtitlePhrase(
    text,
    opts.elapsedInCueSec,
    opts.cueDurationSec,
    opts.maxWordsPerPhrase ?? 7,
  );

  if (!phrase) {
    return {
      anchorY,
      topY: anchorY,
      lines: [],
      phrase: '',
      activeWordIndex: -1,
      textBaseline: 'bottom',
    };
  }

  ctx.save();
  ctx.globalAlpha = Math.min(1, Math.max(0, opts.alpha));
  ctx.font = `${opts.bold === false ? 700 : 800} ${opts.fontPx}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'center';

  const maxWidth = canvasWidth * 0.84;
  const lines = clampToTwoSubtitleLines(ctx, phrase, maxWidth, opts.maxLines ?? 2);
  const lineHeight = opts.fontPx * 1.26;
  const padX = opts.fontPx * 0.56;
  const padY = opts.fontPx * 0.36;
  const blockHeight = lines.length * lineHeight + padY * 2;
  const topY = anchorY - blockHeight;
  const widestLine = Math.max(...lines.map((line) => ctx.measureText(line).width), 0);
  const blockWidth = Math.min(maxWidth + padX * 2, widestLine + padX * 2);
  const left = (canvasWidth - blockWidth) / 2;

  if (opts.backdropStyle === 'solid-pill' && opts.backgroundOpacity > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${opts.backgroundOpacity})`;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(left, topY, blockWidth, blockHeight, opts.fontPx * 0.42);
    } else {
      ctx.rect(left, topY, blockWidth, blockHeight);
    }
    ctx.fill();
  } else if (opts.backdropStyle === 'subtitle-bar' && opts.backgroundOpacity > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, opts.backgroundOpacity + 0.12)})`;
    ctx.fillRect(0, topY, canvasWidth, blockHeight);
  }

  const allWords = lines.flatMap((line) => line.split(/\s+/u).filter(Boolean));
  const activeWordIndex = opts.karaokeHighlight
    ? computeKaraokeWordIndex(allWords, phraseElapsedSec, phraseDurationSec)
    : -1;

  ctx.lineWidth = Math.max(3, opts.fontPx * 0.15);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.94)';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
  ctx.shadowBlur = opts.fontPx * 0.28;
  ctx.shadowOffsetY = opts.fontPx * 0.06;

  let runningWordIdx = 0;
  const spaceWidth = ctx.measureText(' ').width;

  lines.forEach((line, lineIdx) => {
    // Anchor bottom-up: last line sits directly above `anchorY - padY`.
    const lineBottomY = anchorY - padY - (lines.length - 1 - lineIdx) * lineHeight;
    if (!opts.karaokeHighlight) {
      ctx.textAlign = 'center';
      ctx.fillStyle = opts.textColor;
      ctx.strokeText(line, canvasWidth / 2, lineBottomY);
      ctx.fillText(line, canvasWidth / 2, lineBottomY);
      return;
    }

    const words = line.split(/\s+/u).filter(Boolean);
    const widths = words.map((word) => ctx.measureText(word).width);
    const totalLineWidth =
      widths.reduce((sum, w) => sum + w, 0) + Math.max(0, words.length - 1) * spaceWidth;
    let cursorX = (canvasWidth - totalLineWidth) / 2;

    words.forEach((word, idx) => {
      const wordWidth = widths[idx]!;
      const centerX = cursorX + wordWidth / 2;
      const isActive = runningWordIdx === activeWordIndex;

      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      if (isActive) {
        const popCenterY = lineBottomY - opts.fontPx * 0.4;
        ctx.translate(centerX, popCenterY);
        ctx.scale(1.06, 1.06);
        ctx.fillStyle = opts.highlightColor;
        ctx.strokeText(word, 0, opts.fontPx * 0.4);
        ctx.fillText(word, 0, opts.fontPx * 0.4);
      } else {
        ctx.fillStyle = opts.textColor;
        ctx.strokeText(word, centerX, lineBottomY);
        ctx.fillText(word, centerX, lineBottomY);
      }
      ctx.restore();

      cursorX += wordWidth + spaceWidth;
      runningWordIdx += 1;
    });
  });

  ctx.restore();

  return {
    anchorY,
    topY,
    lines,
    phrase,
    activeWordIndex,
    textBaseline: 'bottom',
  };
}

export function drawTextBlock(
  ctx: CanvasRenderingContext2D,
  text: string,
  canvasWidth: number,
  opts: TextBlockOptions,
): void {
  ctx.save();
  ctx.globalAlpha = opts.alpha;
  ctx.font = `${opts.bold ? 800 : 600} ${opts.fontPx}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const maxWidth = canvasWidth * 0.84;
  const lines = wrapText(ctx, text, maxWidth);
  if (lines.length === 0) {
    ctx.restore();
    return;
  }

  const lineHeight = opts.fontPx * 1.28;
  const padX = opts.fontPx * 0.6;
  const padY = opts.fontPx * 0.45;
  const blockHeight = lines.length * lineHeight + padY * 2;
  const blockWidth = Math.min(
    maxWidth + padX * 2,
    Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2,
  );
  const top =
    opts.anchor === 'top'
      ? opts.anchorY
      : opts.anchor === 'bottom'
        ? opts.anchorY - blockHeight
        : opts.anchorY - blockHeight / 2;
  const left = (canvasWidth - blockWidth) / 2;

  if (opts.backdropStyle === 'solid-pill' && opts.backgroundOpacity > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${opts.backgroundOpacity})`;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(left, top, blockWidth, blockHeight, opts.fontPx * 0.42);
    } else {
      ctx.rect(left, top, blockWidth, blockHeight);
    }
    ctx.fill();
  } else if (opts.backdropStyle === 'subtitle-bar' && opts.backgroundOpacity > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, opts.backgroundOpacity + 0.1)})`;
    ctx.fillRect(0, top, canvasWidth, blockHeight);
  }

  ctx.fillStyle = opts.color;
  ctx.shadowColor =
    opts.backdropStyle === 'outline-shadow' ? 'rgba(0, 0, 0, 0.92)' : 'rgba(0, 0, 0, 0.6)';
  ctx.shadowBlur =
    opts.backdropStyle === 'outline-shadow' ? opts.fontPx * 0.35 : opts.fontPx * 0.15;
  ctx.shadowOffsetY = opts.backdropStyle === 'outline-shadow' ? opts.fontPx * 0.08 : 0;

  lines.forEach((line, index) => {
    const y = top + padY + lineHeight * (index + 0.5);
    if (opts.backdropStyle === 'outline-shadow') {
      ctx.lineWidth = Math.max(3, opts.fontPx * 0.14);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.strokeText(line, canvasWidth / 2, y);
    }
    ctx.fillText(line, canvasWidth / 2, y);
  });
  ctx.restore();
}

function drawOverlays(
  ctx: CanvasRenderingContext2D,
  cues: readonly OverlayCue[],
  clipTimeSec: number,
  style: Readonly<OverlayStyle>,
  width: number,
  height: number,
): void {
  const base = height * 0.034 * style.fontScale;
  const bottomMarginPct = style.bottomMarginPct ?? DEFAULT_OVERLAY_STYLE.bottomMarginPct;
  const karaokeHighlight = style.karaokeHighlight ?? DEFAULT_OVERLAY_STYLE.karaokeHighlight;
  const highlightColor = style.highlightColor ?? DEFAULT_OVERLAY_STYLE.highlightColor;

  for (const cue of activeCues(cues, clipTimeSec)) {
    const fadeOut = Math.min(1, Math.max(0, (cue.endSec - clipTimeSec) / 0.25));
    const fadeIn = Math.min(1, Math.max(0, (clipTimeSec - cue.startSec) / 0.18));
    if (cue.kind === 'hook') {
      if (clipTimeSec > 2.5) continue;
      drawTextBlock(ctx, cue.text, width, {
        anchorY: height * 0.17,
        anchor: 'top',
        backdropStyle: style.backdropStyle,
        fontPx: base * 1.25,
        bold: true,
        color: style.textColor,
        backgroundOpacity: style.backgroundOpacity,
        alpha: Math.min(fadeIn, fadeOut),
      });
    } else {
      drawBottomKaraokeSubtitle(ctx, cue.text, width, height, {
        bottomMarginPct,
        backdropStyle: style.backdropStyle,
        fontPx: cue.kind === 'caption' ? base * 0.92 : base,
        bold: true,
        textColor: style.textColor,
        highlightColor,
        karaokeHighlight,
        backgroundOpacity: style.backgroundOpacity,
        alpha: Math.min(fadeIn, fadeOut),
        elapsedInCueSec: Math.max(0, clipTimeSec - cue.startSec),
        cueDurationSec: Math.max(0.1, cue.endSec - cue.startSec),
      });
    }
  }
}

// ─── Safe jsdom / Headless Fallback ───────────────────────────────────────────

function createFallbackVideoBlob(req: RenderRequest, width: number, height: number): RenderResult {
  const durationSec = Math.max(0.1, req.segment.endSec - req.segment.startSec);
  const mimeType = req.manifest.config.outputFormat === 'mp4' ? 'video/mp4' : 'video/webm';
  const cues = buildOverlayTimeline(req.slot, durationSec);
  const descriptor = JSON.stringify({
    fallback: true,
    adapter: BROWSER_CANVAS_ADAPTER_ID,
    jobId: req.jobId,
    slotIndex: req.slot.slotIndex,
    segment: req.segment,
    width,
    height,
    cues,
    sourceBytes: req.source.size,
  });
  // Prefix with EBML magic bytes for WebM or ISO-BMFF ftyp marker for MP4 so tests can inspect the Blob.
  const header =
    mimeType === 'video/mp4'
      ? new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
      : new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
  const blob = new Blob([header, descriptor], { type: mimeType });
  return { blob, mimeType, durationSec, width, height };
}

// ─── Adapter Implementation ───────────────────────────────────────────────────

export class BrowserCanvasAdapter implements VideoRenderAdapter {
  readonly capabilities: AdapterCapabilities;
  private readonly options: Required<BrowserCanvasAdapterOptions>;

  constructor(options: BrowserCanvasAdapterOptions = {}) {
    this.options = {
      fitMode: options.fitMode ?? 'blur-fill',
      includeAudio: options.includeAudio ?? true,
      videoBitsPerSecond: options.videoBitsPerSecond ?? DEFAULT_VIDEO_BITS_PER_SECOND,
      mediaTimeoutMs: options.mediaTimeoutMs ?? 15_000,
      fallbackMode: options.fallbackMode ?? 'auto',
    };
    this.capabilities = {
      id: BROWSER_CANVAS_ADAPTER_ID,
      label: 'Trình duyệt (Canvas + MediaRecorder)',
      kind: 'browser',
      supportedFormats: supportedOutputFormats(),
      supportsTts: false,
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
    const durationSec = segment.endSec - segment.startSec;
    if (!Number.isFinite(durationSec) || durationSec <= 0) {
      throw new RenderAdapterError('Khoảng thời gian cắt không hợp lệ (endSec <= startSec).', {
        retryable: false,
      });
    }

    if (this.shouldUseFallback()) {
      for (const step of [0.25, 0.5, 0.75]) {
        throwIfAborted(signal);
        onProgress(step);
        await Promise.resolve();
      }
      throwIfAborted(signal);
      const fallbackResult = createFallbackVideoBlob(req, width, height);
      onProgress(1);
      return fallbackResult;
    }

    const mimeType = pickRecorderMimeType(manifest.config.outputFormat);
    if (!mimeType) {
      throw new RenderAdapterError('Trình duyệt không hỗ trợ MediaRecorder cho video.', {
        retryable: false,
      });
    }

    const fps = manifest.config.fps;
    const cues = buildOverlayTimeline(slot, durationSec);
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
      if (this.options.includeAudio && typeof AudioContext !== 'undefined') {
        try {
          const audioCtx = new AudioContext();
          const sourceNode = audioCtx.createMediaElementSource(video);
          const destination = audioCtx.createMediaStreamDestination();
          sourceNode.connect(destination);
          tracks.push(...destination.stream.getAudioTracks());
          video.muted = false;
          await audioCtx.resume().catch(() => undefined);
          disposers.push(() => void audioCtx.close());
        } catch {
          // Audio passthrough is best-effort; continue with video-only track.
        }
      }
      disposers.push(() => tracks.forEach((track) => track.stop()));

      const drawCurrentFrame = () => {
        drawFrame(ctx, video, width, height, this.options.fitMode);
        drawOverlays(ctx, cues, video.currentTime - segment.startSec, slot.overlay, width, height);
      };
      drawCurrentFrame();

      const blob = await this.recordSegment({
        video,
        tracks,
        mimeType,
        durationSec,
        segment,
        signal,
        draw: drawCurrentFrame,
        onProgress,
      });
      onProgress(1);
      return { blob, mimeType: blob.type || mimeType, durationSec, width, height };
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

  private recordSegment(params: {
    video: HTMLVideoElement;
    tracks: MediaStreamTrack[];
    mimeType: string;
    durationSec: number;
    segment: RenderRequest['segment'];
    signal: AbortSignal;
    draw: () => void;
    onProgress: (ratio: number) => void;
  }): Promise<Blob> {
    const { video, segment, durationSec, signal } = params;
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
      const watchdog = setTimeout(() => finish(), (durationSec + 10) * 1000);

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

      const onAbort = () => finish(new RenderAbortedError());
      const onEnded = () => finish();

      const scheduleNext = () => {
        if ('requestVideoFrameCallback' in video) vfcId = video.requestVideoFrameCallback(tick);
        else rafId = requestAnimationFrame(tick);
      };

      const tick = () => {
        if (finished) return;
        params.draw();
        const elapsed = video.currentTime - segment.startSec;
        params.onProgress(Math.min(1, Math.max(0, elapsed / durationSec)));
        if (elapsed >= durationSec) finish();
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
        .then(scheduleNext)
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

// ─── Procedural Synthetic Source Video (for Demo / Fixture Run) ───────────────

export interface SyntheticSourceSpec {
  fileName: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
}

export async function generateSyntheticSourceVideo(
  spec: SyntheticSourceSpec,
  opts: { signal?: AbortSignal; onProgress?: (ratio: number) => void } = {},
): Promise<File> {
  if (!isRecordingSupported()) {
    if (isJsdomOrTestEnvironment()) {
      opts.onProgress?.(1);
      const stub = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
      return new File([stub], spec.fileName, { type: 'video/mp4', lastModified: Date.now() });
    }
    throw new RenderAdapterError('Trình duyệt không hỗ trợ MediaRecorder.', { retryable: false });
  }

  const mimeType = MIME_CANDIDATES.mp4.find((candidate) =>
    MediaRecorder.isTypeSupported(candidate),
  );
  if (!mimeType) {
    throw new RenderAdapterError(
      'Trình duyệt không hỗ trợ tạo video MP4 mẫu. Hãy chọn một file MP4 từ thiết bị.',
      { retryable: false },
    );
  }

  const canvas = document.createElement('canvas');
  canvas.width = spec.width;
  canvas.height = spec.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new RenderAdapterError('Không khởi tạo được Canvas 2D context.', { retryable: false });
  }

  const tracks: MediaStreamTrack[] = [...canvas.captureStream(spec.fps).getVideoTracks()];
  let audioCtx: AudioContext | null = null;
  try {
    audioCtx = new AudioContext();
    const dest = audioCtx.createMediaStreamDestination();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    gain.gain.value = 0;
    osc.connect(gain).connect(dest);
    osc.start();
    for (let s = 0; s < spec.durationSec; s++) {
      const t = audioCtx.currentTime + s;
      osc.frequency.setValueAtTime(s % 6 === 0 ? 880 : 440, t);
      gain.gain.setValueAtTime(0.12, t);
      gain.gain.setValueAtTime(0, t + 0.12);
    }
    tracks.push(...dest.stream.getAudioTracks());
  } catch {
    audioCtx = null;
  }

  const recorder = new MediaRecorder(new MediaStream(tracks), { mimeType });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const drawAt = (t: number) => {
    const { width: w, height: h } = spec;
    const hue = (t * 20) % 360;
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, `hsl(${hue}, 70%, 35%)`);
    grad.addColorStop(1, `hsl(${(hue + 120) % 360}, 70%, 20%)`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const bars = ['#fff', '#ff0', '#0ff', '#0f0', '#f0f', '#f00', '#00f'];
    bars.forEach((color, idx) => {
      ctx.fillStyle = color;
      ctx.fillRect((w / bars.length) * idx, h * 0.82, w / bars.length, h * 0.06);
    });

    const cx = w / 2 + Math.cos(t * 1.4) * w * 0.32;
    const cy = h * 0.45 + Math.sin(t * 2.1) * h * 0.2;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.arc(cx, cy, h * 0.06, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${h * 0.14}px ui-monospace, Menlo, Consolas, monospace`;
    ctx.fillText(`${t.toFixed(2).padStart(5, '0')}s`, w / 2, h * 0.3);
    ctx.font = `600 ${h * 0.05}px system-ui, sans-serif`;
    ctx.fillText(
      `AI VIDEO BATCH STUDIO · FIXTURE · SEG ${String.fromCharCode(65 + Math.floor(t / 6))}`,
      w / 2,
      h * 0.68,
    );
  };

  return new Promise<File>((resolve, reject) => {
    let rafId = 0;
    let startMs = 0;
    const cleanup = () => {
      tracks.forEach((tr) => tr.stop());
      void audioCtx?.close();
    };
    const finish = (error?: Error) => {
      cancelAnimationFrame(rafId);
      opts.signal?.removeEventListener('abort', onAbort);
      if (error) {
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
        cleanup();
        reject(error);
        return;
      }
      recorder.onstop = () => {
        cleanup();
        const type = mimeType.split(';')[0] ?? 'video/webm';
        const name = spec.fileName.replace(/\.[^.]+$/u, '.mp4');
        resolve(new File(chunks, name, { type, lastModified: Date.now() }));
      };
      recorder.stop();
    };
    const onAbort = () => finish(new RenderAbortedError());
    const loop = (now: number) => {
      if (!startMs) startMs = now;
      const elapsed = (now - startMs) / 1000;
      drawAt(Math.min(elapsed, spec.durationSec));
      opts.onProgress?.(Math.min(1, elapsed / spec.durationSec));
      if (elapsed >= spec.durationSec) finish();
      else rafId = requestAnimationFrame(loop);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    drawAt(0);
    recorder.start(250);
    rafId = requestAnimationFrame(loop);
  });
}
