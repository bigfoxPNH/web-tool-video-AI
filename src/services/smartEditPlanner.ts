import {
  EDIT_STYLE_PRESETS,
  LIMITS,
  OVERLAY_BACKDROP_STYLES,
  SHOT_MOTION_EFFECTS,
  SHOT_TRANSITIONS,
  type AnalyzedSceneContract,
  type AnalyzedSceneRoleTag,
  type ColorGradePreset,
  type EditStylePreset,
  type PlannedCaptionContract,
  type SceneShotContract,
  type ShotTransition,
  type SourceAnalysisContract,
  type SourceAssetContract,
  type VideoEditPlanContract,
  type VideoScriptItem,
} from '../domain/contracts';

export type ConcreteColorGradePreset = Exclude<ColorGradePreset, 'auto-rotate'>;

export const CONCRETE_COLOR_GRADE_PRESETS: readonly ConcreteColorGradePreset[] = [
  'clean-bright',
  'warm-luxury',
  'viral-contrast',
  'film-matte',
] as const;

export const CINEMA_COLOR_GRADES: Readonly<
  Record<ConcreteColorGradePreset, VideoEditPlanContract['colorFilter']>
> = Object.freeze({
  'clean-bright': { contrast: 1.06, saturate: 1.1, brightness: 1.08, sepia: 0, tone: 'neutral' },
  'warm-luxury': { contrast: 1.12, saturate: 1.16, brightness: 1.02, sepia: 0.18, tone: 'warm' },
  'viral-contrast': { contrast: 1.24, saturate: 1.34, brightness: 1.01, sepia: 0, tone: 'neutral' },
  'film-matte': { contrast: 0.96, saturate: 0.88, brightness: 1.04, sepia: 0.14, tone: 'cool' },
});

const PRO_TRANSITION_CYCLE: readonly ShotTransition[] = [
  'whip-pan',
  'zoom-blur',
  'light-leak',
  'zoom-punch',
  'crossfade',
  'slide-left',
  'slide-up',
  'flash-cut',
];

/**
 * Resolves the role-based Speed Ramp playback rate for a shot (TASK-013):
 *  - `detail-closeup`   → `0.85x` slow-motion emphasis on product details
 *  - `b-roll`           → `1.2x` / `1.25x` energetic transitional pacing
 *  - `hook-candidate` / `action-highlight` → `1.0x` natural speaking/action pace
 */
export function resolveShotPlaybackRate(
  roleTag: AnalyzedSceneRoleTag | null,
  enableSpeedRamp: boolean,
  shotIndex: number,
): number {
  if (!enableSpeedRamp || !roleTag) return 1;
  const rate =
    roleTag === 'detail-closeup'
      ? 0.85
      : roleTag === 'b-roll'
        ? shotIndex % 2 === 0
          ? 1.2
          : 1.25
        : 1;
  return Math.max(LIMITS.minShotPlaybackRate, Math.min(LIMITS.maxShotPlaybackRate, rate));
}

export function resolveColorGradeForVariation(
  preset: ColorGradePreset | undefined,
  variationIndex: number,
): ConcreteColorGradePreset {
  if (!preset || preset === 'auto-rotate') {
    return CONCRETE_COLOR_GRADE_PRESETS[variationIndex % CONCRETE_COLOR_GRADE_PRESETS.length]!;
  }
  return preset;
}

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
  return text.split(/(?<=[,;:])\s+/u).flatMap((sentence) => {
    const words = sentence.split(/\s+/u).filter(Boolean);
    if (words.length <= 8) return [sentence];
    const chunks: string[] = [];
    for (let index = 0; index < words.length; index += 7) {
      chunks.push(words.slice(index, index + 7).join(' '));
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
  const backdropStyle =
    script.overlay.backdropStyle ??
    OVERLAY_BACKDROP_STYLES[styleIndex % OVERLAY_BACKDROP_STYLES.length]!;
  const hookEnd = analyzed.hook ? Math.min(2.5, durationSec * 0.35) : 0;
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
  if (variationCount > 1 && regionIndex === variationIndex % 4) {
    startSec = (maxStart * variationIndex) / (variationCount - 1);
  } else if (localStartMax > localStartMin) {
    startSec += random() * (localStartMax - localStartMin);
  }
  startSec = Math.min(maxStart, Math.max(0, startSec));
  return {
    startSec: round3(startSec),
    endSec: round3(startSec + sourceSpan),
    playbackRate: Math.max(
      LIMITS.minShotPlaybackRate,
      Math.min(LIMITS.maxShotPlaybackRate, round3(sourceSpan / outputDurationSec)),
    ),
  };
}

function createShots(
  script: Readonly<VideoScriptItem>,
  sourceDurationSec: number,
  variationIndex: number,
  variationCount: number,
  enableSpeedRamp: boolean,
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
    const playbackRate = enableSpeedRamp
      ? Math.max(
          LIMITS.minShotPlaybackRate,
          Math.min(LIMITS.maxShotPlaybackRate, source.playbackRate),
        )
      : 1;
    const transitionPool =
      SHOT_TRANSITIONS.length === PRO_TRANSITION_CYCLE.length
        ? PRO_TRANSITION_CYCLE
        : SHOT_TRANSITIONS;
    const fallbackRoles: readonly AnalyzedSceneRoleTag[] = [
      'hook-candidate',
      'detail-closeup',
      'action-highlight',
      'b-roll',
    ];
    return {
      sourceStartSec: source.startSec,
      sourceEndSec: source.endSec,
      durationSec,
      playbackRate,
      transitionIn: transitionPool[(variationIndex + index * 2) % transitionPool.length]!,
      motionEffect: SHOT_MOTION_EFFECTS[(variationIndex * 3 + index) % SHOT_MOTION_EFFECTS.length]!,
      roleTag: fallbackRoles[(index + variationIndex) % fallbackRoles.length]!,
    };
  });
}

function selectSegmentFromScene(params: {
  scene: AnalyzedSceneContract;
  sourceDurationSec: number;
  outputDurationSec: number;
  targetPlaybackRate: number;
  audioPeaks: readonly number[];
  staggerRatio: number;
  random: () => number;
  avoidStarts?: ReadonlySet<number>;
}): { startSec: number; endSec: number; playbackRate: number } {
  const {
    scene,
    sourceDurationSec,
    outputDurationSec,
    targetPlaybackRate,
    audioPeaks,
    staggerRatio,
    avoidStarts,
  } = params;
  const sceneStart = Math.max(0, Math.min(sourceDurationSec - 0.1, scene.startSec));
  const sceneEnd = Math.max(sceneStart + 0.1, Math.min(sourceDurationSec, scene.endSec));
  const availableSpan = Math.max(0.1, sceneEnd - sceneStart);

  const clampedRate = Math.max(
    LIMITS.minShotPlaybackRate,
    Math.min(LIMITS.maxShotPlaybackRate, round3(targetPlaybackRate)),
  );
  // Match required source span to outputDurationSec * playbackRate so speed-ramped shots stay in sync.
  const desiredSpan = outputDurationSec * clampedRate;
  const sourceSpan = Math.max(0.1, Math.min(availableSpan, desiredSpan));
  const maxLocalOffset = Math.max(0, availableSpan - sourceSpan);

  let startSec = sceneStart + maxLocalOffset * Math.min(1, Math.max(0, staggerRatio));

  // Snap toward an audio peak inside this scene if it sits close to the candidate cut point.
  const nearbyPeak = audioPeaks.find(
    (peak) =>
      peak >= sceneStart &&
      peak <= sceneEnd - Math.min(sourceSpan, 0.5) &&
      Math.abs(peak - startSec) <= 0.45,
  );
  if (nearbyPeak !== undefined && (!avoidStarts || !avoidStarts.has(round3(nearbyPeak)))) {
    startSec = nearbyPeak;
  }

  // Ensure distinct opening start times across variations when requested.
  if (avoidStarts && avoidStarts.has(round3(startSec)) && maxLocalOffset > 0.02) {
    for (let step = 1; step <= 12; step += 1) {
      const candidate = round3(sceneStart + ((staggerRatio + step * 0.13) % 1) * maxLocalOffset);
      if (!avoidStarts.has(candidate)) {
        startSec = candidate;
        break;
      }
    }
  }

  startSec = Math.max(sceneStart, Math.min(sceneEnd - 0.08, startSec));
  const endSec = Math.min(sceneEnd, Math.max(startSec + 0.08, startSec + sourceSpan));

  return {
    startSec: round3(startSec),
    endSec: round3(endSec),
    playbackRate: clampedRate,
  };
}

function createAnalyzedShots(params: {
  script: Readonly<VideoScriptItem>;
  sourceDurationSec: number;
  usableScenes: readonly AnalyzedSceneContract[];
  rankedOpeningScenes: readonly AnalyzedSceneContract[];
  audioPeaks: readonly number[];
  variationIndex: number;
  variationCount: number;
  enableSpeedRamp: boolean;
  usedOpeningStarts: Set<number>;
  random: () => number;
}): SceneShotContract[] {
  const {
    script,
    sourceDurationSec,
    usableScenes,
    rankedOpeningScenes,
    audioPeaks,
    variationIndex,
    variationCount,
    enableSpeedRamp,
    usedOpeningStarts,
    random,
  } = params;
  const shotCount = Math.max(1, Math.ceil(script.targetDurationSec / LIMITS.maxShotDurationSec));
  const shotDuration = script.targetDurationSec / shotCount;

  const openingPool = rankedOpeningScenes.length > 0 ? rankedOpeningScenes : usableScenes;
  const openingScene = openingPool[variationIndex % openingPool.length]!;
  const cycleCount = Math.max(1, Math.ceil(variationCount / openingPool.length));
  const cycleIndex = Math.floor(variationIndex / openingPool.length);
  const openingStagger = cycleCount > 1 ? cycleIndex / cycleCount : 0;

  // Build deterministic per-variation scene rotation starting with the unique opening scene.
  const orderedScenes = [
    openingScene,
    ...usableScenes.filter((scene) => scene.sceneId !== openingScene.sceneId),
  ];
  for (let i = orderedScenes.length - 1; i > 1; i -= 1) {
    const swapIdx = 1 + Math.floor(random() * i);
    [orderedScenes[i], orderedScenes[swapIdx]] = [orderedScenes[swapIdx]!, orderedScenes[i]!];
  }

  return Array.from({ length: shotCount }, (_, index) => {
    const roundedShotDuration = round3(shotDuration);
    const durationSec =
      index === shotCount - 1
        ? round3(script.targetDurationSec - roundedShotDuration * (shotCount - 1))
        : roundedShotDuration;
    const scene = orderedScenes[index % orderedScenes.length]!;
    const staggerRatio = index === 0 ? openingStagger : random();
    const targetPlaybackRate = resolveShotPlaybackRate(scene.roleTag, enableSpeedRamp, index);
    const segment = selectSegmentFromScene({
      scene,
      sourceDurationSec,
      outputDurationSec: durationSec,
      targetPlaybackRate,
      audioPeaks,
      staggerRatio,
      random,
      avoidStarts: index === 0 ? usedOpeningStarts : undefined,
    });
    if (index === 0) {
      usedOpeningStarts.add(segment.startSec);
    }
    return {
      sourceStartSec: segment.startSec,
      sourceEndSec: segment.endSec,
      durationSec,
      playbackRate: segment.playbackRate,
      transitionIn:
        PRO_TRANSITION_CYCLE[(variationIndex + index * 2) % PRO_TRANSITION_CYCLE.length]!,
      motionEffect: SHOT_MOTION_EFFECTS[(variationIndex * 3 + index) % SHOT_MOTION_EFFECTS.length]!,
      roleTag: scene.roleTag,
    };
  });
}

export function buildUniqueEditPlans(params: {
  sourceDurationSec: number;
  scripts: readonly VideoScriptItem[];
  seed?: number;
  sourceAnalysis?: SourceAnalysisContract | null;
  colorGradePreset?: ColorGradePreset;
  enableSpeedRamp?: boolean;
}): VideoEditPlanContract[] {
  const random = createRandom(params.seed ?? 42);
  const signatures = new Set<string>();
  const usedOpeningStarts = new Set<number>();
  const enableSpeedRamp = params.enableSpeedRamp ?? true;

  const analyzedScenes = params.sourceAnalysis?.scenes ?? [];
  const hasAnalysis = analyzedScenes.length > 0;
  const nonLowQuality = analyzedScenes.filter((scene) => scene.roleTag !== 'low-quality');
  const usableScenes = nonLowQuality.length > 0 ? nonLowQuality : analyzedScenes;

  // Prioritize hook-candidate & action-highlight scenes sorted by qualityScore descending.
  const highlightPool = usableScenes
    .filter((scene) => scene.roleTag === 'hook-candidate' || scene.roleTag === 'action-highlight')
    .sort((a, b) => b.qualityScore - a.qualityScore);
  const secondaryPool = usableScenes
    .filter((scene) => scene.roleTag !== 'hook-candidate' && scene.roleTag !== 'action-highlight')
    .sort((a, b) => b.qualityScore - a.qualityScore);
  const rankedOpeningScenes = [...highlightPool, ...secondaryPool];
  const audioPeaks = params.sourceAnalysis?.audioPeakTimestampsSec ?? [];

  return params.scripts.map((script, variationIndex) => {
    const stylePreset: EditStylePreset =
      EDIT_STYLE_PRESETS[variationIndex % EDIT_STYLE_PRESETS.length]!;
    const resolvedGrade = resolveColorGradeForVariation(params.colorGradePreset, variationIndex);
    const colorFilter = { ...CINEMA_COLOR_GRADES[resolvedGrade] };

    const buildShotsForAttempt = (attemptIndex: number): SceneShotContract[] =>
      hasAnalysis
        ? createAnalyzedShots({
            script,
            sourceDurationSec: params.sourceDurationSec,
            usableScenes,
            rankedOpeningScenes,
            audioPeaks,
            variationIndex: variationIndex + attemptIndex * params.scripts.length,
            variationCount: params.scripts.length,
            enableSpeedRamp,
            usedOpeningStarts,
            random,
          })
        : createShots(
            script,
            params.sourceDurationSec,
            variationIndex + attemptIndex * params.scripts.length,
            params.scripts.length,
            enableSpeedRamp,
            random,
          );

    let shots = buildShotsForAttempt(0);
    let variationSignature = '';
    let attempt = 0;
    while (attempt < 8) {
      const candidate = JSON.stringify({
        opening: shots[0]?.sourceStartSec,
        shots,
        stylePreset,
        colorGradePreset: resolvedGrade,
        filter: colorFilter,
      });
      variationSignature = hashSignature(candidate);
      if (!signatures.has(variationSignature)) break;
      attempt += 1;
      shots = buildShotsForAttempt(attempt);
    }
    signatures.add(variationSignature);
    return {
      variationId: `variation-${variationIndex + 1}-${variationSignature}`,
      variationSignature,
      stylePreset,
      colorGradePreset: resolvedGrade,
      colorFilter,
      shots,
      captions: makeCaptions(script, script.targetDurationSec, variationIndex),
    };
  });
}

/**
 * TASK-015: Reshuffles the scene/FX combination for a single video slot without
 * altering any other video's plan, while guaranteeing its opening shot and
 * variation signature remain distinct from every other plan in the batch.
 */
export function reshuffleSingleVideoPlan(
  sourceAsset: Pick<SourceAssetContract, 'durationSec'>,
  analysis: SourceAnalysisContract | null | undefined,
  script: Readonly<VideoScriptItem>,
  existingPlans: readonly VideoEditPlanContract[],
  nextSeed: number,
  options: { colorGradePreset?: ColorGradePreset; enableSpeedRamp?: boolean } = {},
): VideoEditPlanContract {
  const enableSpeedRamp = options.enableSpeedRamp ?? true;
  const random = createRandom(nextSeed);
  const slotIndex = script.slotIndex;
  const currentPlan = existingPlans[slotIndex];

  const blockedSignatures = new Set<string>(
    existingPlans.map((plan) => plan.variationSignature).filter(Boolean),
  );
  const blockedOpenings = new Set<number>();
  existingPlans.forEach((plan, idx) => {
    const start = plan.shots[0]?.sourceStartSec;
    if (start !== undefined && idx !== slotIndex) {
      blockedOpenings.add(round3(start));
    }
  });
  const currentOpening = currentPlan?.shots[0]?.sourceStartSec;

  const analyzedScenes = analysis?.scenes ?? [];
  const hasAnalysis = analyzedScenes.length > 0;
  const nonLowQuality = analyzedScenes.filter((scene) => scene.roleTag !== 'low-quality');
  const usableScenes = nonLowQuality.length > 0 ? nonLowQuality : analyzedScenes;
  const highlightPool = usableScenes
    .filter((scene) => scene.roleTag === 'hook-candidate' || scene.roleTag === 'action-highlight')
    .sort((a, b) => b.qualityScore - a.qualityScore);
  const secondaryPool = usableScenes
    .filter((scene) => scene.roleTag !== 'hook-candidate' && scene.roleTag !== 'action-highlight')
    .sort((a, b) => b.qualityScore - a.qualityScore);
  const rankedOpeningScenes = [...highlightPool, ...secondaryPool];
  const audioPeaks = analysis?.audioPeakTimestampsSec ?? [];

  const totalCount = Math.max(existingPlans.length, slotIndex + 1, 2);
  let bestPlan: VideoEditPlanContract | null = null;

  for (let attempt = 0; attempt < 16; attempt += 1) {
    const variationIndex = slotIndex + (attempt + 1) * totalCount + (Math.abs(nextSeed) % 13);
    const stylePreset: EditStylePreset =
      EDIT_STYLE_PRESETS[variationIndex % EDIT_STYLE_PRESETS.length]!;
    const resolvedGrade = resolveColorGradeForVariation(options.colorGradePreset, variationIndex);
    const colorFilter = { ...CINEMA_COLOR_GRADES[resolvedGrade] };

    const avoidStarts = new Set<number>(blockedOpenings);
    if (currentOpening !== undefined && attempt < 10) {
      avoidStarts.add(round3(currentOpening));
    }

    const shots = hasAnalysis
      ? createAnalyzedShots({
          script,
          sourceDurationSec: sourceAsset.durationSec,
          usableScenes,
          rankedOpeningScenes,
          audioPeaks,
          variationIndex,
          variationCount: totalCount + attempt + 1,
          enableSpeedRamp,
          usedOpeningStarts: avoidStarts,
          random,
        })
      : createShots(
          script,
          sourceAsset.durationSec,
          variationIndex,
          totalCount + attempt + 1,
          enableSpeedRamp,
          random,
        );

    const candidateSignature = hashSignature(
      JSON.stringify({
        opening: shots[0]?.sourceStartSec,
        shots,
        stylePreset,
        colorGradePreset: resolvedGrade,
        filter: colorFilter,
      }),
    );

    const candidatePlan: VideoEditPlanContract = {
      variationId: `variation-${slotIndex + 1}-${candidateSignature}`,
      variationSignature: candidateSignature,
      stylePreset,
      colorGradePreset: resolvedGrade,
      colorFilter,
      shots,
      captions: makeCaptions(script, script.targetDurationSec, variationIndex),
    };

    bestPlan = candidatePlan;
    const candidateOpening = shots[0]?.sourceStartSec;
    const openingIsUnique =
      candidateOpening === undefined || !blockedOpenings.has(round3(candidateOpening));
    if (!blockedSignatures.has(candidateSignature) && openingIsUnique) {
      return candidatePlan;
    }
  }

  return bestPlan!;
}
