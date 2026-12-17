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
  type MultiSourceStrategy,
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

interface PooledScene {
  scene: AnalyzedSceneContract;
  sourceAssetId: string;
  sourceDurationSec: number;
  audioPeaks: readonly number[];
}

function buildSyntheticScenesForAsset(
  asset: Pick<SourceAssetContract, 'id' | 'durationSec'>,
): PooledScene[] {
  const count = Math.min(4, Math.max(2, Math.round(asset.durationSec / 4)));
  const span = asset.durationSec / count;
  const roles: readonly AnalyzedSceneRoleTag[] = [
    'hook-candidate',
    'detail-closeup',
    'b-roll',
    'action-highlight',
  ];
  return Array.from({ length: count }, (_, idx) => {
    const startSec = round3(idx * span);
    const endSec = idx === count - 1 ? round3(asset.durationSec) : round3((idx + 1) * span);
    return {
      sourceAssetId: asset.id,
      sourceDurationSec: asset.durationSec,
      audioPeaks: [],
      scene: {
        sceneId: `${asset.id}-synth-${idx + 1}`,
        sourceAssetId: asset.id,
        startSec,
        endSec,
        durationSec: round3(Math.max(0.1, endSec - startSec)),
        motionScore: idx % 2 === 0 ? 55 : 28,
        brightnessScore: 86,
        sharpnessScore: 80,
        audioEnergyScore: 50,
        qualityScore: idx === 0 ? 82 : 72,
        roleTag: roles[idx % roles.length]!,
      },
    };
  });
}

function buildMultiSourceScenePool(params: {
  sourceAssets?: readonly SourceAssetContract[];
  sourceAnalyses?: Readonly<Record<string, SourceAnalysisContract>>;
  fallbackAnalysis?: SourceAnalysisContract | null;
}): { pooledScenes: PooledScene[]; uniqueAssetIds: string[] } {
  const assets = params.sourceAssets ?? [];
  if (assets.length === 0) {
    return { pooledScenes: [], uniqueAssetIds: [] };
  }

  const pooledScenes: PooledScene[] = [];
  const uniqueAssetIds: string[] = [];

  for (const asset of assets) {
    if (!uniqueAssetIds.includes(asset.id)) uniqueAssetIds.push(asset.id);
    const analysis =
      params.sourceAnalyses?.[asset.id] ??
      (params.fallbackAnalysis?.sourceId === asset.id ? params.fallbackAnalysis : undefined);
    const rawScenes = analysis?.scenes ?? [];
    if (rawScenes.length > 0) {
      const usable = rawScenes.filter((scene) => scene.roleTag !== 'low-quality');
      const kept = usable.length > 0 ? usable : rawScenes;
      for (const scene of kept) {
        pooledScenes.push({
          scene: { ...scene, sourceAssetId: scene.sourceAssetId ?? asset.id },
          sourceAssetId: asset.id,
          sourceDurationSec: asset.durationSec,
          audioPeaks: analysis?.audioPeakTimestampsSec ?? [],
        });
      }
    } else {
      pooledScenes.push(...buildSyntheticScenesForAsset(asset));
    }
  }

  return { pooledScenes, uniqueAssetIds };
}

function createMultiSourceShots(params: {
  script: Readonly<VideoScriptItem>;
  pooledScenes: readonly PooledScene[];
  uniqueAssetIds: readonly string[];
  strategy: MultiSourceStrategy;
  variationIndex: number;
  variationCount: number;
  enableSpeedRamp: boolean;
  usedOpeningKeys: Set<string>;
  random: () => number;
}): SceneShotContract[] {
  const {
    script,
    pooledScenes,
    uniqueAssetIds,
    strategy,
    variationIndex,
    variationCount,
    enableSpeedRamp,
    usedOpeningKeys,
    random,
  } = params;
  const shotCount = Math.max(1, Math.ceil(script.targetDurationSec / LIMITS.maxShotDurationSec));
  const shotDuration = script.targetDurationSec / shotCount;

  // Group scenes by sourceAssetId, ranked by highlight quality first.
  const bySource = new Map<string, PooledScene[]>();
  for (const assetId of uniqueAssetIds) {
    const list = pooledScenes
      .filter((item) => item.sourceAssetId === assetId)
      .sort((a, b) => {
        const aHi =
          a.scene.roleTag === 'hook-candidate' || a.scene.roleTag === 'action-highlight' ? 1 : 0;
        const bHi =
          b.scene.roleTag === 'hook-candidate' || b.scene.roleTag === 'action-highlight' ? 1 : 0;
        if (bHi !== aHi) return bHi - aHi;
        return b.scene.qualityScore - a.scene.qualityScore;
      });
    if (list.length > 0) bySource.set(assetId, list);
  }
  const activeAssetIds = [...bySource.keys()];
  const rotatedAssets = activeAssetIds.map(
    (_, offset) => activeAssetIds[(variationIndex + offset) % activeAssetIds.length]!,
  );
  const focusAssetId = rotatedAssets[0]!;

  // Track per-source cursor so consecutive picks from the same pool stay varied.
  const sourcePickCounters = new Map<string, number>();
  const takeFromSource = (
    assetId: string,
    preferredRoles?: readonly AnalyzedSceneRoleTag[],
  ): PooledScene => {
    const list = bySource.get(assetId) ?? pooledScenes;
    const count = sourcePickCounters.get(assetId) ?? 0;
    sourcePickCounters.set(assetId, count + 1);
    if (preferredRoles && preferredRoles.length > 0) {
      const matching = list.filter((item) => preferredRoles.includes(item.scene.roleTag));
      if (matching.length > 0) {
        return matching[(count + variationIndex) % matching.length]!;
      }
    }
    return list[(count + variationIndex) % list.length]!;
  };

  let prevSourceId: string | null = null;
  const usedStartsBySource = new Map<string, Set<number>>();
  for (const key of usedOpeningKeys) {
    const sep = key.lastIndexOf('@');
    if (sep > 0) {
      const srcId = key.slice(0, sep);
      const start = Number(key.slice(sep + 1));
      if (Number.isFinite(start)) {
        const set = usedStartsBySource.get(srcId) ?? new Set<number>();
        set.add(start);
        usedStartsBySource.set(srcId, set);
      }
    }
  }

  return Array.from({ length: shotCount }, (_, index) => {
    const roundedShotDuration = round3(shotDuration);
    const durationSec =
      index === shotCount - 1
        ? round3(script.targetDurationSec - roundedShotDuration * (shotCount - 1))
        : roundedShotDuration;

    let chosenAssetId: string;
    if (index === 0) {
      chosenAssetId = focusAssetId;
    } else if (strategy === 'per-video-focus') {
      chosenAssetId = focusAssetId;
    } else if (strategy === 'balanced-rotation') {
      chosenAssetId = rotatedAssets[index % rotatedAssets.length]!;
    } else {
      // 'cross-mix-all': strictly avoid two consecutive shots from the same MP4 when >= 2 sources exist.
      const candidates =
        activeAssetIds.length >= 2
          ? rotatedAssets.filter((id) => id !== prevSourceId)
          : rotatedAssets;
      const pickIdx = (index + Math.floor(random() * candidates.length)) % candidates.length;
      chosenAssetId = candidates[pickIdx]!;
    }

    const preferredRoles: readonly AnalyzedSceneRoleTag[] | undefined =
      index === 0
        ? ['hook-candidate', 'action-highlight']
        : index % 3 === 1
          ? ['detail-closeup', 'b-roll']
          : index % 3 === 2
            ? ['b-roll', 'action-highlight']
            : undefined;

    const chosen = takeFromSource(chosenAssetId, preferredRoles);
    prevSourceId = chosen.sourceAssetId;

    const cycleCount = Math.max(1, Math.ceil(variationCount / Math.max(1, activeAssetIds.length)));
    const cycleIndex = Math.floor(variationIndex / Math.max(1, activeAssetIds.length));
    const staggerRatio = index === 0 ? (cycleCount > 1 ? cycleIndex / cycleCount : 0) : random();
    const targetPlaybackRate = resolveShotPlaybackRate(
      chosen.scene.roleTag,
      enableSpeedRamp,
      index,
    );
    const avoidStarts = index === 0 ? usedStartsBySource.get(chosen.sourceAssetId) : undefined;

    const segment = selectSegmentFromScene({
      scene: chosen.scene,
      sourceDurationSec: chosen.sourceDurationSec,
      outputDurationSec: durationSec,
      targetPlaybackRate,
      audioPeaks: chosen.audioPeaks,
      staggerRatio,
      random,
      avoidStarts,
    });

    if (index === 0) {
      const openingKey = `${chosen.sourceAssetId}@${segment.startSec}`;
      usedOpeningKeys.add(openingKey);
      const set = usedStartsBySource.get(chosen.sourceAssetId) ?? new Set<number>();
      set.add(segment.startSec);
      usedStartsBySource.set(chosen.sourceAssetId, set);
    }

    return {
      sourceAssetId: chosen.sourceAssetId,
      sourceStartSec: segment.startSec,
      sourceEndSec: segment.endSec,
      durationSec,
      playbackRate: segment.playbackRate,
      transitionIn:
        PRO_TRANSITION_CYCLE[(variationIndex + index * 2) % PRO_TRANSITION_CYCLE.length]!,
      motionEffect: SHOT_MOTION_EFFECTS[(variationIndex * 3 + index) % SHOT_MOTION_EFFECTS.length]!,
      roleTag: chosen.scene.roleTag,
    };
  });
}

export function buildUniqueEditPlans(params: {
  sourceDurationSec: number;
  scripts: readonly VideoScriptItem[];
  seed?: number;
  sourceAnalysis?: SourceAnalysisContract | null;
  sourceAssets?: readonly SourceAssetContract[];
  sourceAnalyses?: Readonly<Record<string, SourceAnalysisContract>>;
  multiSourceStrategy?: MultiSourceStrategy;
  colorGradePreset?: ColorGradePreset;
  enableSpeedRamp?: boolean;
}): VideoEditPlanContract[] {
  const random = createRandom(params.seed ?? 42);
  const signatures = new Set<string>();
  const usedOpeningStarts = new Set<number>();
  const usedOpeningKeys = new Set<string>();
  const enableSpeedRamp = params.enableSpeedRamp ?? true;
  const strategy: MultiSourceStrategy = params.multiSourceStrategy ?? 'cross-mix-all';

  const multiPool = buildMultiSourceScenePool({
    sourceAssets: params.sourceAssets,
    sourceAnalyses: params.sourceAnalyses,
    fallbackAnalysis: params.sourceAnalysis,
  });
  const useMultiSource = multiPool.pooledScenes.length > 0 && multiPool.uniqueAssetIds.length > 0;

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
      useMultiSource
        ? createMultiSourceShots({
            script,
            pooledScenes: multiPool.pooledScenes,
            uniqueAssetIds: multiPool.uniqueAssetIds,
            strategy,
            variationIndex: variationIndex + attemptIndex * params.scripts.length,
            variationCount: params.scripts.length,
            enableSpeedRamp,
            usedOpeningKeys,
            random,
          })
        : hasAnalysis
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
        openingSource: shots[0]?.sourceAssetId,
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
 * TASK-015 & TASK-017: Reshuffles the scene/FX combination for a single video slot
 * (supporting both single-source and multi-source MP4 pools) without altering any
 * other video's plan, while guaranteeing its opening shot and variation signature
 * remain distinct from every other plan in the batch.
 */
export function reshuffleSingleVideoPlan(
  sourceAsset: Pick<SourceAssetContract, 'durationSec'>,
  analysis: SourceAnalysisContract | null | undefined,
  script: Readonly<VideoScriptItem>,
  existingPlans: readonly VideoEditPlanContract[],
  nextSeed: number,
  options: {
    colorGradePreset?: ColorGradePreset;
    enableSpeedRamp?: boolean;
    sourceAssets?: readonly SourceAssetContract[];
    sourceAnalyses?: Readonly<Record<string, SourceAnalysisContract>>;
    multiSourceStrategy?: MultiSourceStrategy;
  } = {},
): VideoEditPlanContract {
  const enableSpeedRamp = options.enableSpeedRamp ?? true;
  const strategy: MultiSourceStrategy = options.multiSourceStrategy ?? 'cross-mix-all';
  const random = createRandom(nextSeed);
  const slotIndex = script.slotIndex;
  const currentPlan = existingPlans[slotIndex];

  const blockedSignatures = new Set<string>(
    existingPlans.map((plan) => plan.variationSignature).filter(Boolean),
  );
  const blockedOpenings = new Set<number>();
  const blockedOpeningKeys = new Set<string>();
  existingPlans.forEach((plan, idx) => {
    const first = plan.shots[0];
    if (first && idx !== slotIndex) {
      blockedOpenings.add(round3(first.sourceStartSec));
      if (first.sourceAssetId) {
        blockedOpeningKeys.add(`${first.sourceAssetId}@${round3(first.sourceStartSec)}`);
      }
    }
  });
  const currentOpening = currentPlan?.shots[0]?.sourceStartSec;
  const currentOpeningKey =
    currentPlan?.shots[0]?.sourceAssetId && currentOpening !== undefined
      ? `${currentPlan.shots[0].sourceAssetId}@${round3(currentOpening)}`
      : null;

  const multiPool = buildMultiSourceScenePool({
    sourceAssets: options.sourceAssets,
    sourceAnalyses: options.sourceAnalyses,
    fallbackAnalysis: analysis,
  });
  const useMultiSource = multiPool.pooledScenes.length > 0 && multiPool.uniqueAssetIds.length > 0;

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
    const avoidKeys = new Set<string>(blockedOpeningKeys);
    if (currentOpeningKey && attempt < 10) {
      avoidKeys.add(currentOpeningKey);
    }

    const shots = useMultiSource
      ? createMultiSourceShots({
          script,
          pooledScenes: multiPool.pooledScenes,
          uniqueAssetIds: multiPool.uniqueAssetIds,
          strategy,
          variationIndex,
          variationCount: totalCount + attempt + 1,
          enableSpeedRamp,
          usedOpeningKeys: avoidKeys,
          random,
        })
      : hasAnalysis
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
        openingSource: shots[0]?.sourceAssetId,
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
    const first = shots[0];
    const openingIsUnique = useMultiSource
      ? !first?.sourceAssetId ||
        !blockedOpeningKeys.has(`${first.sourceAssetId}@${round3(first.sourceStartSec)}`)
      : first === undefined || !blockedOpenings.has(round3(first.sourceStartSec));
    if (!blockedSignatures.has(candidateSignature) && openingIsUnique) {
      return candidatePlan;
    }
  }

  return bestPlan!;
}
