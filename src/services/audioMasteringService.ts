/**
 * TASK-014: Local Background Music (BGM) & Auto-Ducking Audio Mastering Service.
 *
 * Pure/browser service (zero React / Ant Design):
 *  - Decodes local `.mp3` / `.wav` BGM files via `AudioContext.decodeAudioData()`
 *    with safe deterministic fallback for Node / jsdom test environments.
 *  - Computes seamless loop tiling (`computeBgmLoopSegments`) when output clips
 *    exceed the BGM duration.
 *  - Detects speech / loud source-audio ducking windows (`detectSpeechDuckingWindows`)
 *    and compiles a gain automation schedule (`buildBgmGainSchedule`) with:
 *      • 0.25s smooth ducking ramps down to `duckedVolume` during speech/TTS
 *      • breathing lift back to `baseVolume` during shot transitions
 *      • `linearRampToValueAtTime(0)` across the final `fadeOutSec`
 *  - Builds a Web Audio mastering graph with `DynamicsCompressorNode` to prevent
 *    clipping when mixing source audio + AI TTS voiceover + BGM.
 */
import {
  DEFAULT_BGM_CONFIG,
  type BgmConfigContract,
  type PlannedCaptionContract,
  type SceneShotContract,
  type SourceAnalysisContract,
} from '../domain/contracts';

export const BGM_DUCK_RAMP_SEC = 0.25;
export const SUPPORTED_BGM_EXTENSIONS = ['.mp3', '.wav'] as const;
export const SUPPORTED_BGM_MIME_TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
] as const;

export interface DuckingWindow {
  startSec: number;
  endSec: number;
  reason: 'tts' | 'source-audio';
}

export interface GainAutomationPoint {
  timeSec: number;
  targetGain: number;
  mode: 'set' | 'linearRamp';
}

export interface BgmLoopSegment {
  /** Timeline start position in the output clip (seconds). */
  startAtSec: number;
  /** Offset into the BGM audio buffer (seconds). */
  offsetSec: number;
  /** Playback duration of this tiled segment (seconds). */
  durationSec: number;
}

export interface DecodedBgmResult {
  buffer: AudioBuffer | null;
  durationSec: number;
  fallback: boolean;
}

export interface MasteringAudioGraphHandle {
  compressor: DynamicsCompressorNode;
  ttsGain: GainNode | null;
  bgmGain: GainNode | null;
  schedule: GainAutomationPoint[];
  loopSegments: BgmLoopSegment[];
  start: (startTimeSec?: number) => void;
  stop: () => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function isHeadlessOrTestEnv(): boolean {
  if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return true;
  if (typeof navigator !== 'undefined' && /jsdom|happy-dom/i.test(navigator.userAgent)) return true;
  return false;
}

/** Checks whether a local audio file is a supported `.mp3` or `.wav` BGM track. */
export function isSupportedBgmFile(file: { name: string; type: string }): boolean {
  const lowerName = file.name.toLowerCase();
  const hasExt = SUPPORTED_BGM_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  if (!hasExt) return false;
  const lowerType = file.type.trim().toLowerCase();
  if (!lowerType) return true;
  return (SUPPORTED_BGM_MIME_TYPES as readonly string[]).includes(lowerType);
}

export function resolveEffectiveBgmConfig(
  config?: Partial<BgmConfigContract> | null,
): BgmConfigContract {
  const baseVolume = clamp(config?.baseVolume ?? DEFAULT_BGM_CONFIG.baseVolume, 0, 1);
  const rawDucked = clamp(config?.duckedVolume ?? DEFAULT_BGM_CONFIG.duckedVolume, 0, 1);
  return {
    enabled: config?.enabled ?? DEFAULT_BGM_CONFIG.enabled,
    fileName: config?.fileName ?? DEFAULT_BGM_CONFIG.fileName,
    baseVolume: round3(baseVolume),
    duckedVolume: round3(Math.min(baseVolume, rawDucked)),
    fadeOutSec: round3(Math.max(0, config?.fadeOutSec ?? DEFAULT_BGM_CONFIG.fadeOutSec)),
  };
}

/**
 * Tiles a BGM track of length `bgmDurationSec` seamlessly across `targetDurationSec`
 * so longer output clips loop smoothly without silence gaps.
 */
export function computeBgmLoopSegments(
  bgmDurationSec: number,
  targetDurationSec: number,
): BgmLoopSegment[] {
  const safeTarget = Math.max(0, round3(targetDurationSec));
  const safeBgm = Math.max(0.1, round3(bgmDurationSec));
  if (safeTarget === 0) return [];

  const segments: BgmLoopSegment[] = [];
  let cursor = 0;
  while (cursor < safeTarget - 0.001) {
    const remaining = round3(safeTarget - cursor);
    const segDuration = round3(Math.min(safeBgm, remaining));
    segments.push({
      startAtSec: round3(cursor),
      offsetSec: 0,
      durationSec: segDuration,
    });
    cursor = round3(cursor + segDuration);
  }
  return segments;
}

/**
 * Computes ducking windows where BGM should dip smoothly to `duckedVolume`:
 *  - When AI TTS voiceover is active: ducks across narration spans (leaving brief
 *    breathing room on non-spoken transition boundaries when captions exist).
 *  - When `sourceAnalysis` is provided: ducks shots backed by high source audio energy
 *    or audio peaks, leaving 0.35s transition breaths at shot cuts.
 */
export function detectSpeechDuckingWindows(params: {
  targetDurationSec: number;
  hasTtsVoice: boolean;
  ttsDurationSec?: number;
  captions?: readonly PlannedCaptionContract[];
  shots?: readonly SceneShotContract[];
  sourceAnalysis?: SourceAnalysisContract | null;
}): DuckingWindow[] {
  const {
    targetDurationSec,
    hasTtsVoice,
    ttsDurationSec,
    captions = [],
    shots = [],
    sourceAnalysis,
  } = params;
  if (targetDurationSec <= 0) return [];

  const rawWindows: DuckingWindow[] = [];

  if (hasTtsVoice) {
    const effectiveTtsEnd = Math.min(
      targetDurationSec,
      ttsDurationSec && ttsDurationSec > 0 ? ttsDurationSec : targetDurationSec,
    );
    const speechCaptions = captions.filter(
      (caption) => caption.endSec > caption.startSec && caption.startSec < effectiveTtsEnd,
    );
    if (speechCaptions.length > 0) {
      for (const caption of speechCaptions) {
        const startSec = round3(Math.max(0, caption.startSec));
        const endSec = round3(Math.min(effectiveTtsEnd, caption.endSec));
        if (endSec > startSec + 0.05) {
          rawWindows.push({ startSec, endSec, reason: 'tts' });
        }
      }
    } else if (effectiveTtsEnd > 0.05) {
      rawWindows.push({ startSec: 0, endSec: round3(effectiveTtsEnd), reason: 'tts' });
    }
  }

  if (sourceAnalysis && sourceAnalysis.scenes.length > 0 && shots.length > 0) {
    let timelineCursor = 0;
    for (let shotIdx = 0; shotIdx < shots.length; shotIdx += 1) {
      const shot = shots[shotIdx]!;
      const shotStart = timelineCursor;
      const shotEnd = Math.min(targetDurationSec, timelineCursor + shot.durationSec);
      timelineCursor += shot.durationSec;

      const matchingScene = sourceAnalysis.scenes.find(
        (scene) =>
          shot.sourceStartSec < scene.endSec - 0.01 && shot.sourceEndSec > scene.startSec + 0.01,
      );
      const hasAudioPeak = sourceAnalysis.audioPeakTimestampsSec.some(
        (peak) => peak >= shot.sourceStartSec && peak <= shot.sourceEndSec,
      );

      if ((matchingScene && matchingScene.audioEnergyScore >= 55) || hasAudioPeak) {
        // Leave 0.35s transition breath on cut-in shots so BGM lifts cleanly at scene cuts.
        const leadInBreath = shotIdx > 0 ? Math.min(0.35, shot.durationSec * 0.2) : 0;
        const winStart = round3(shotStart + leadInBreath);
        const winEnd = round3(shotEnd);
        if (winEnd > winStart + 0.1) {
          rawWindows.push({ startSec: winStart, endSec: winEnd, reason: 'source-audio' });
        }
      }
    }
  }

  if (rawWindows.length === 0) return [];

  // Sort and merge overlapping/nearly-touching windows (< 0.18s gap).
  const sorted = [...rawWindows].sort((a, b) => a.startSec - b.startSec);
  const merged: DuckingWindow[] = [sorted[0]!];
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]!;
    const current = merged[merged.length - 1]!;
    if (next.startSec <= current.endSec + 0.18) {
      current.endSec = Math.max(current.endSec, next.endSec);
      if (next.reason === 'tts') current.reason = 'tts';
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
}

/**
 * Compiles a deterministic gain automation curve for BGM with:
 *  - 0.25s smooth ducking down to `duckedVolume` during speech/loud audio
 *  - 0.25s smooth lift back to `baseVolume` during transitions/gaps
 *  - smooth linear fade-out to `0` across the last `fadeOutSec`
 */
export function buildBgmGainSchedule(params: {
  targetDurationSec: number;
  bgmConfig: Partial<BgmConfigContract>;
  duckingWindows: readonly DuckingWindow[];
  rampSec?: number;
}): GainAutomationPoint[] {
  const { targetDurationSec, duckingWindows } = params;
  const rampSec = Math.max(0.05, params.rampSec ?? BGM_DUCK_RAMP_SEC);
  const cfg = resolveEffectiveBgmConfig(params.bgmConfig);
  const duration = Math.max(0.1, round3(targetDurationSec));
  const fadeOutSec = Math.min(duration, cfg.fadeOutSec);
  const fadeStartSec = round3(Math.max(0, duration - fadeOutSec));

  const points: GainAutomationPoint[] = [];
  const startsDucked = duckingWindows.some((w) => w.startSec <= 0.05 && w.endSec > 0.05);
  let currentGain = startsDucked ? cfg.duckedVolume : cfg.baseVolume;

  points.push({ timeSec: 0, targetGain: currentGain, mode: 'set' });

  for (const win of duckingWindows) {
    if (win.startSec >= fadeStartSec) break;
    const duckStart = round3(Math.max(0, win.startSec));
    const duckReached = round3(Math.min(fadeStartSec, duckStart + rampSec));

    if (duckStart > 0 && currentGain !== cfg.duckedVolume) {
      points.push({ timeSec: duckStart, targetGain: currentGain, mode: 'set' });
      points.push({ timeSec: duckReached, targetGain: cfg.duckedVolume, mode: 'linearRamp' });
      currentGain = cfg.duckedVolume;
    }

    const releaseStart = round3(Math.min(fadeStartSec, win.endSec));
    const releaseEnd = round3(Math.min(fadeStartSec, releaseStart + rampSec));
    if (releaseStart < fadeStartSec && releaseEnd > releaseStart) {
      points.push({ timeSec: releaseStart, targetGain: currentGain, mode: 'set' });
      points.push({ timeSec: releaseEnd, targetGain: cfg.baseVolume, mode: 'linearRamp' });
      currentGain = cfg.baseVolume;
    }
  }

  // Final smooth fade-out to silence over `fadeOutSec`.
  if (fadeOutSec > 0.01) {
    const lastPoint = points[points.length - 1];
    if (!lastPoint || lastPoint.timeSec < fadeStartSec) {
      points.push({ timeSec: fadeStartSec, targetGain: currentGain, mode: 'set' });
    }
    points.push({ timeSec: duration, targetGain: 0, mode: 'linearRamp' });
  }

  return points;
}

/**
 * Decodes a local `.mp3`/`.wav` BGM `Blob` using `AudioContext.decodeAudioData()`,
 * falling back safely in headless Node/jsdom environments.
 */
export async function decodeBgmBlob(
  blob: Blob,
  audioContext?: AudioContext | null,
  options: { fallbackDurationSec?: number } = {},
): Promise<DecodedBgmResult> {
  const fallbackDurationSec =
    options.fallbackDurationSec ?? Math.max(4, round3(blob.size / 16_000));

  if (isHeadlessOrTestEnv()) {
    return {
      buffer: null,
      durationSec: fallbackDurationSec,
      fallback: true,
    };
  }

  const ownsContext = !audioContext;
  const ctx = audioContext ?? new AudioContext();
  try {
    const rawBuffer = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(rawBuffer.slice(0));
    return {
      buffer: decoded,
      durationSec: round3(Math.max(0.1, decoded.duration)),
      fallback: false,
    };
  } catch {
    return {
      buffer: null,
      durationSec: fallbackDurationSec,
      fallback: true,
    };
  } finally {
    if (ownsContext) {
      await ctx.close().catch(() => undefined);
    }
  }
}

/**
 * Constructs a Web Audio mastering bus with:
 *  - `DynamicsCompressorNode` preventing clipping across mixed tracks
 *  - Source video audio stem (`sourceVolume`)
 *  - Optional AI TTS voiceover stem (100% gain)
 *  - Optional looping BGM stem with scheduled auto-ducking & end fade-out
 */
export function createMasteringAudioGraph(params: {
  audioContext: AudioContext;
  destination: AudioNode;
  targetDurationSec: number;
  bgmConfig?: Partial<BgmConfigContract> | null;
  bgmBuffer?: AudioBuffer | null;
  duckingWindows?: readonly DuckingWindow[];
  sourceAudioNode?: AudioNode | null;
  sourceVolume: number;
  ttsBuffer?: AudioBuffer | null;
  ttsPlaybackRate?: number;
}): MasteringAudioGraphHandle {
  const {
    audioContext,
    destination,
    targetDurationSec,
    bgmBuffer = null,
    duckingWindows = [],
    sourceAudioNode = null,
    sourceVolume,
    ttsBuffer = null,
    ttsPlaybackRate = 1,
  } = params;

  const cfg = resolveEffectiveBgmConfig(params.bgmConfig);
  const compressor = audioContext.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 18;
  compressor.ratio.value = 4;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.15;
  compressor.connect(destination);

  if (sourceAudioNode) {
    const sourceGain = audioContext.createGain();
    sourceGain.gain.value = clamp(sourceVolume, 0, 1);
    sourceAudioNode.connect(sourceGain);
    sourceGain.connect(compressor);
  }

  let ttsSource: AudioBufferSourceNode | null = null;
  let ttsGain: GainNode | null = null;
  if (ttsBuffer) {
    ttsSource = audioContext.createBufferSource();
    ttsSource.buffer = ttsBuffer;
    ttsSource.playbackRate.value = clamp(ttsPlaybackRate, 0.5, 2);
    ttsGain = audioContext.createGain();
    ttsGain.gain.value = 1;
    ttsSource.connect(ttsGain);
    ttsGain.connect(compressor);
  }

  let bgmGain: GainNode | null = null;
  const bgmSources: AudioBufferSourceNode[] = [];
  const schedule =
    cfg.enabled && bgmBuffer
      ? buildBgmGainSchedule({
          targetDurationSec,
          bgmConfig: cfg,
          duckingWindows,
        })
      : [];
  const loopSegments =
    cfg.enabled && bgmBuffer ? computeBgmLoopSegments(bgmBuffer.duration, targetDurationSec) : [];

  if (cfg.enabled && bgmBuffer) {
    bgmGain = audioContext.createGain();
    bgmGain.connect(compressor);
  }

  const start = (startTimeSec = audioContext.currentTime) => {
    if (ttsSource) {
      ttsSource.start(startTimeSec);
    }
    if (cfg.enabled && bgmBuffer && bgmGain) {
      for (const point of schedule) {
        const at = startTimeSec + point.timeSec;
        if (point.mode === 'set') {
          bgmGain.gain.setValueAtTime(point.targetGain, at);
        } else {
          bgmGain.gain.linearRampToValueAtTime(point.targetGain, at);
        }
      }
      for (const segment of loopSegments) {
        const src = audioContext.createBufferSource();
        src.buffer = bgmBuffer;
        src.connect(bgmGain);
        src.start(startTimeSec + segment.startAtSec, segment.offsetSec, segment.durationSec);
        bgmSources.push(src);
      }
    }
  };

  const stop = () => {
    try {
      ttsSource?.stop();
    } catch {
      /* already stopped */
    }
    for (const src of bgmSources) {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
    }
  };

  return {
    compressor,
    ttsGain,
    bgmGain,
    schedule,
    loopSegments,
    start,
    stop,
  };
}
