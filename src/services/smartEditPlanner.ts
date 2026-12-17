import {
  EDIT_STYLE_PRESETS,
  LIMITS,
  OVERLAY_BACKDROP_STYLES,
  SHOT_MOTION_EFFECTS,
  SHOT_TRANSITIONS,
  type EditStylePreset,
  type PlannedCaptionContract,
  type SceneShotContract,
  type VideoEditPlanContract,
  type VideoScriptItem,
} from '../domain/contracts';

export interface AnalyzedScriptContent {
  hook: string;
  body: string[];
  cta: string;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function splitReadableChunks(text: string): string[] {
  return text
    .split(/(?<=[,;:])\s+/u)
    .flatMap((sentence) => {
      const words = sentence.split(/\s+/u).filter(Boolean);
      if (words.length <= 10) return [sentence];
      const chunks: string[] = [];
      for (let index = 0; index < words.length; index += 10) {
        chunks.push(words.slice(index, index + 10).join(' '));
      }
      return chunks;
    });
}

export function analyzeScriptContent(contentText: string): AnalyzedScriptContent {
  const sentences = splitSentences(contentText.trim());
  if (sentences.length === 0) return { hook: '', body: [], cta: '' };
  if (sentences.length === 1) return { hook: sentences[0] ?? '', body: [], cta: '' };
  return {
    hook: sentences[0] ?? '',
    body: sentences.slice(1, -1).flatMap(splitReadableChunks),
    cta: sentences[sentences.length - 1] ?? '',
  };
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSignature(signature: string): string {
  let hash = 2166136261;
  for (let index = 0; index < signature.length; index += 1) {
    hash ^= signature.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function makeCaptions(
  script: Readonly<VideoScriptItem>,
  durationSec: number,
  styleIndex: number,
): PlannedCaptionContract[] {
  const analyzed = analyzeScriptContent(script.contentText);
  const captions: PlannedCaptionContract[] = [];
  const backdropStyle = OVERLAY_BACKDROP_STYLES[styleIndex % OVERLAY_BACKDROP_STYLES.length]!;
  const hookEnd = analyzed.hook ? Math.min(3, durationSec * 0.35) : 0;
  const ctaStart = analyzed.cta
    ? Math.max(hookEnd, durationSec - Math.min(2, durationSec * 0.3))
    : durationSec;

  if (analyzed.hook) {
    captions.push({
      kind: 'hook',
      text: analyzed.hook,
      startSec: 0,
      endSec: round3(hookEnd),
      backdropStyle,
    });
  }
  if (analyzed.body.length > 0) {
    const span = Math.max(0, ctaStart - hookEnd);
    analyzed.body.forEach((text, index) => {
      const startSec = hookEnd + (span * index) / analyzed.body.length;
      const endSec =
        index === analyzed.body.length - 1
          ? ctaStart
          : hookEnd + (span * (index + 1)) / analyzed.body.length;
      if (endSec > startSec) {
        captions.push({
          kind: 'body',
          text,
          startSec: round3(startSec),
          endSec: round3(endSec),
          backdropStyle,
        });
      }
    });
  }
  if (analyzed.cta) {
    captions.push({
      kind: 'cta',
      text: analyzed.cta,
      startSec: round3(ctaStart),
      endSec: durationSec,
      backdropStyle,
    });
  }
  return captions;
}

function selectSourceRegion(
  sourceDurationSec: number,
  outputDurationSec: number,
  regionIndex: number,
  variationIndex: number,
  variationCount: number,
  random: () => number,
): { startSec: number; endSec: number; playbackRate: number } {
  const sourceSpan = Math.min(
    sourceDurationSec,
    Math.max(LIMITS.minShotDurationSec, outputDurationSec * (0.78 + random() * 0.16)),
  );
  const maxStart = Math.max(0, sourceDurationSec - sourceSpan);
  const regionStart = (sourceDurationSec * regionIndex) / 4;
  const regionEnd = (sourceDurationSec * (regionIndex + 1)) / 4;
  const localStartMax = Math.max(0, Math.min(maxStart, regionEnd - sourceSpan));
  const localStartMin = Math.min(localStartMax, Math.max(0, regionStart));
  let startSec = localStartMin;
  if (variationCount > 1 && regionIndex === (variationIndex % 4)) {
    startSec = (maxStart * variationIndex) / (variationCount - 1);
  } else if (localStartMax > localStartMin) {
    startSec += random() * (localStartMax - localStartMin);
  }
  startSec = Math.min(maxStart, Math.max(0, startSec));
  return {
    startSec: round3(startSec),
    endSec: round3(startSec + sourceSpan),
    playbackRate: round3(sourceSpan / outputDurationSec),
  };
}

function createShots(
  script: Readonly<VideoScriptItem>,
  sourceDurationSec: number,
  variationIndex: number,
  variationCount: number,
  random: () => number,
): SceneShotContract[] {
  const shotCount = Math.max(1, Math.ceil(script.targetDurationSec / LIMITS.maxShotDurationSec));
  const shotDuration = script.targetDurationSec / shotCount;
  const regions = [0, 1, 2, 3];
  for (let index = regions.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [regions[index], regions[swapIndex]] = [regions[swapIndex]!, regions[index]!];
  }
  const firstRegion = variationIndex % 4;
  regions.splice(regions.indexOf(firstRegion), 1);
  regions.unshift(firstRegion);

  return Array.from({ length: shotCount }, (_, index) => {
    const roundedShotDuration = round3(shotDuration);
    const durationSec =
      index === shotCount - 1
        ? round3(script.targetDurationSec - roundedShotDuration * (shotCount - 1))
        : roundedShotDuration;
    const region = regions[index % regions.length]!;
    const source = selectSourceRegion(
      sourceDurationSec,
      durationSec,
      region,
      variationIndex,
      variationCount,
      random,
    );
    return {
      sourceStartSec: source.startSec,
      sourceEndSec: source.endSec,
      durationSec,
      playbackRate: Math.max(0.5, Math.min(2, source.playbackRate)),
      transitionIn:
        SHOT_TRANSITIONS[(variationIndex + index * 2) % SHOT_TRANSITIONS.length]!,
      motionEffect:
        SHOT_MOTION_EFFECTS[(variationIndex * 3 + index) % SHOT_MOTION_EFFECTS.length]!,
    };
  });
}

const STYLE_FILTERS: ReadonlyArray<VideoEditPlanContract['colorFilter']> = [
  { contrast: 1.12, saturate: 1.24, brightness: 1.02, sepia: 0, tone: 'neutral' },
  { contrast: 1.06, saturate: 0.9, brightness: 1.04, sepia: 0.08, tone: 'cool' },
  { contrast: 1.2, saturate: 1.35, brightness: 1, sepia: 0, tone: 'warm' },
  { contrast: 1.02, saturate: 0.92, brightness: 1.03, sepia: 0, tone: 'neutral' },
  { contrast: 1.08, saturate: 1.08, brightness: 1.04, sepia: 0.16, tone: 'warm' },
];

export function buildUniqueEditPlans(params: {
  sourceDurationSec: number;
  scripts: readonly VideoScriptItem[];
  seed?: number;
}): VideoEditPlanContract[] {
  const random = createRandom(params.seed ?? 42);
  const signatures = new Set<string>();

  return params.scripts.map((script, variationIndex) => {
    const stylePreset: EditStylePreset =
      EDIT_STYLE_PRESETS[variationIndex % EDIT_STYLE_PRESETS.length]!;
    let shots = createShots(
      script,
      params.sourceDurationSec,
      variationIndex,
      params.scripts.length,
      random,
    );
    let variationSignature = '';
    let attempt = 0;
    while (attempt < 8) {
      const candidate = JSON.stringify({
        opening: shots[0]?.sourceStartSec,
        shots,
        stylePreset,
        filter: STYLE_FILTERS[variationIndex % STYLE_FILTERS.length],
      });
      variationSignature = hashSignature(candidate);
      if (!signatures.has(variationSignature)) break;
      attempt += 1;
      shots = createShots(
        script,
        params.sourceDurationSec,
        variationIndex + attempt * params.scripts.length,
        params.scripts.length,
        random,
      );
    }
    signatures.add(variationSignature);
    return {
      variationId: `variation-${variationIndex + 1}-${variationSignature}`,
      variationSignature,
      stylePreset,
      colorFilter: { ...STYLE_FILTERS[variationIndex % STYLE_FILTERS.length]! },
      shots,
      captions: makeCaptions(script, script.targetDurationSec, variationIndex),
    };
  });
}

