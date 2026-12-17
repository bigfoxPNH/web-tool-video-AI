import {
  EDIT_STYLE_PRESETS,
  LIMITS,
  OVERLAY_BACKDROP_STYLES,
  SHOT_MOTION_EFFECTS,
  type AnalyzedSceneContract,
  type AnalyzedSceneRoleTag,
  type ColorGradePreset,
  type EditStylePreset,
  type MultiSourceStrategy,
  type NarrativeBeatIntent,
  type PlannedCaptionContract,
  type SceneShotContract,
  type ScriptBeatContract,
  type ShotTransition,
  type SourceAnalysisContract,
  type SourceAssetContract,
  type VideoEditPlanContract,
  type VideoScriptItem,
} from '../domain/contracts';
import { analyzeScriptBeats } from './scriptBeatAnalyzer';
import { computeVisualSignatureSimilarity } from './sourceVideoAnalyzer';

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

const INTENT_LABELS_VI: Record<NarrativeBeatIntent, string> = {
  'hook-impact': 'Hook mở đầu',
  'product-closeup': 'Cận cảnh sản phẩm',
  'action-demo': 'Hành động / Demo',
  'lifestyle-benefit': 'Lợi ích trải nghiệm',
  'cta-closing': 'Chốt CTA',
};

const HARD_GAP_SEC = 1.5;
const VISUAL_REPEAT_SIMILARITY_LIMIT = 0.92;
const RECENT_SIGNATURE_WINDOW = 3;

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

/**
 * Resolves Cinema Pacing playback rate for a narrative beat (TASK-020):
 *  - `hook-impact`       → `1.0x`–`1.05x`
 *  - `product-closeup`   → `0.9x`–`0.95x`
 *  - `action-demo`       → `1.05x`–`1.15x`
 *  - `cta-closing`       → `0.95x`
 *  - `lifestyle-benefit` → `1.0x`
 */
export function resolveCinemaPlaybackRate(
  intent: NarrativeBeatIntent,
  roleTag: AnalyzedSceneRoleTag | null,
  enableSpeedRamp: boolean,
  shotIndex: number,
  hasIntentAnalysis: boolean,
): number {
  if (!enableSpeedRamp) return 1;
  if (!hasIntentAnalysis) {
    return resolveShotPlaybackRate(roleTag, enableSpeedRamp, shotIndex);
  }
  const rate =
    intent === 'hook-impact'
      ? shotIndex % 2 === 0
        ? 1.0
        : 1.05
      : intent === 'product-closeup'
        ? shotIndex % 2 === 0
          ? 0.9
          : 0.95
        : intent === 'action-demo'
          ? shotIndex % 2 === 0
            ? 1.05
            : 1.15
          : intent === 'cta-closing'
            ? 0.95
            : 1.0;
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

function round1(value: number): number {
  return Math.round(value * 10) / 10;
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

// ─── Beat-to-Shot Timing Expansion (Strictly within [2.0s, 4.5s]) ─────────────

interface ShotTimingSpec {
  beatIndex: number;
  beatText: string;
  intent: NarrativeBeatIntent;
  matchedKeywords: string[];
  durationSec: number;
}

function expandBeatsToShotSpecs(
  beats: readonly ScriptBeatContract[],
  targetDurationSec: number,
): ShotTimingSpec[] {
  const safeTotal = round3(Math.max(LIMITS.minShotDurationSec, targetDurationSec));
  const rawSpecs: ShotTimingSpec[] = [];

  for (const beat of beats) {
    if (beat.targetDurationSec > LIMITS.maxShotDurationSec) {
      const parts = Math.max(2, Math.ceil(beat.targetDurationSec / LIMITS.maxShotDurationSec));
      const each = beat.targetDurationSec / parts;
      for (let p = 0; p < parts; p += 1) {
        rawSpecs.push({
          beatIndex: beat.beatIndex,
          beatText: beat.text,
          intent: beat.intent,
          matchedKeywords: beat.matchedKeywords,
          durationSec: each,
        });
      }
    } else {
      rawSpecs.push({
        beatIndex: beat.beatIndex,
        beatText: beat.text,
        intent: beat.intent,
        matchedKeywords: beat.matchedKeywords,
        durationSec: beat.targetDurationSec,
      });
    }
  }

  // Merge any under-length spec (< 2.0s) into its shortest neighbor if total count exceeds min feasible.
  while (rawSpecs.length > 1) {
    const shortIdx = rawSpecs.findIndex((s) => s.durationSec < LIMITS.minShotDurationSec - 0.001);
    if (shortIdx === -1) break;
    const targetIdx =
      shortIdx === 0
        ? 1
        : shortIdx === rawSpecs.length - 1
          ? rawSpecs.length - 2
          : rawSpecs[shortIdx - 1]!.durationSec <= rawSpecs[shortIdx + 1]!.durationSec
            ? shortIdx - 1
            : shortIdx + 1;
    const combined = rawSpecs[shortIdx]!.durationSec + rawSpecs[targetIdx]!.durationSec;
    if (combined <= LIMITS.maxShotDurationSec) {
      rawSpecs[targetIdx]!.durationSec = combined;
      rawSpecs.splice(shortIdx, 1);
    } else {
      break;
    }
  }

  // Guarantee valid shot count for [minShotDurationSec, maxShotDurationSec] feasibility.
  // TASK-023: For medium/long videos (>= 18s, e.g. 30s), prevent hyper-chopping into 11+ micro-shots
  // by targeting smooth cinema pacing (~3.75s–4.5s/shot, i.e. 7–8 shots for a 30s video).
  const minCount = Math.max(1, Math.ceil(safeTotal / LIMITS.maxShotDurationSec));
  const smoothTargetMaxCount =
    safeTotal >= 18
      ? Math.max(minCount, Math.floor(safeTotal / 3.75))
      : Math.max(1, Math.floor(safeTotal / LIMITS.minShotDurationSec));
  const maxCount = Math.min(
    Math.max(1, Math.floor(safeTotal / LIMITS.minShotDurationSec)),
    smoothTargetMaxCount,
  );
  while (rawSpecs.length < minCount) {
    let longestIdx = 0;
    for (let i = 1; i < rawSpecs.length; i += 1) {
      if (rawSpecs[i]!.durationSec > rawSpecs[longestIdx]!.durationSec) longestIdx = i;
    }
    const item = rawSpecs[longestIdx]!;
    const half = item.durationSec / 2;
    rawSpecs.splice(longestIdx, 1, { ...item, durationSec: half }, { ...item, durationSec: half });
  }
  while (rawSpecs.length > maxCount && rawSpecs.length > 1) {
    // Prefer merging shortest interior adjacent pair so opening Hook & closing CTA stay intact.
    let bestIdx = 0;
    let bestCombined = Infinity;
    const startIdx = rawSpecs.length > 3 ? 1 : 0;
    const endIdx = rawSpecs.length > 3 ? rawSpecs.length - 2 : rawSpecs.length - 1;
    for (let i = startIdx; i < endIdx; i += 1) {
      const combined = rawSpecs[i]!.durationSec + rawSpecs[i + 1]!.durationSec;
      if (combined < bestCombined) {
        bestCombined = combined;
        bestIdx = i;
      }
    }
    const left = rawSpecs[bestIdx]!;
    const right = rawSpecs[bestIdx + 1]!;
    const keepLeftIntent =
      left.intent === 'hook-impact' ||
      left.intent === 'product-closeup' ||
      left.intent === 'action-demo';
    rawSpecs.splice(bestIdx, 2, {
      beatIndex: keepLeftIntent ? left.beatIndex : right.beatIndex,
      beatText: `${left.beatText} ${right.beatText}`.trim(),
      intent: keepLeftIntent ? left.intent : right.intent,
      matchedKeywords: [...new Set([...left.matchedKeywords, ...right.matchedKeywords])],
      durationSec: left.durationSec + right.durationSec,
    });
  }

  // Normalize & clamp every shot cleanly into [effectiveMinShot, maxShotDurationSec] while preserving exact sum === safeTotal.
  const effectiveMinShot =
    safeTotal >= 18 && rawSpecs.length * 3.0 <= safeTotal + 0.001 ? 3.0 : LIMITS.minShotDurationSec;
  const durations = rawSpecs.map((s) => s.durationSec);
  for (let pass = 0; pass < 10; pass += 1) {
    for (let i = 0; i < durations.length; i += 1) {
      durations[i] = Math.min(LIMITS.maxShotDurationSec, Math.max(effectiveMinShot, durations[i]!));
    }
    const sum = durations.reduce((acc, v) => acc + v, 0);
    const diff = safeTotal - sum;
    if (Math.abs(diff) < 0.0005) break;
    const adjustable = durations
      .map((d, idx) => ({
        idx,
        room: diff > 0 ? LIMITS.maxShotDurationSec - d : d - effectiveMinShot,
      }))
      .filter((item) => item.room > 0.0005);
    const totalRoom = adjustable.reduce((acc, item) => acc + item.room, 0);
    if (totalRoom <= 0.0005) break;
    for (const item of adjustable) {
      durations[item.idx] = durations[item.idx]! + (diff * item.room) / totalRoom;
    }
  }

  let runningSum = 0;
  return rawSpecs.map((spec, idx) => {
    const isLast = idx === rawSpecs.length - 1;
    const d = isLast ? round3(safeTotal - runningSum) : round3(durations[idx]!);
    runningSum = round3(runningSum + d);
    return { ...spec, durationSec: d };
  });
}

// ─── Unified Scene Pool & Anti-Repeat Segment Finder ──────────────────────────

interface PooledScene {
  scene: AnalyzedSceneContract;
  sourceAssetId: string;
  hasExplicitAssetId: boolean;
  sourceDurationSec: number;
  audioPeaks: readonly number[];
  hasIntentAnalysis: boolean;
}

interface UsedTimeRange {
  startSec: number;
  endSec: number;
}

function buildSyntheticScenesForAsset(
  assetId: string,
  durationSec: number,
  hasExplicitAssetId: boolean,
): PooledScene[] {
  const count = Math.min(10, Math.max(4, Math.round(durationSec / 3.2)));
  const span = durationSec / count;
  const roles: readonly AnalyzedSceneRoleTag[] = [
    'hook-candidate',
    'detail-closeup',
    'action-highlight',
    'b-roll',
  ];
  const intentsByIdx: readonly (readonly NarrativeBeatIntent[])[] = [
    ['hook-impact', 'action-demo'],
    ['product-closeup', 'lifestyle-benefit'],
    ['action-demo', 'hook-impact'],
    ['lifestyle-benefit', 'cta-closing'],
  ];
  return Array.from({ length: count }, (_, idx) => {
    const startSec = round3(idx * span);
    const endSec = idx === count - 1 ? round3(durationSec) : round3((idx + 1) * span);
    const visualSignature = Array.from({ length: 12 }, (_, dim) =>
      round3(Math.min(1, Math.max(0, ((idx * 3 + dim * 2) % 10) / 10 + 0.05))),
    );
    return {
      sourceAssetId: assetId,
      hasExplicitAssetId,
      sourceDurationSec: durationSec,
      audioPeaks: [],
      hasIntentAnalysis: false,
      scene: {
        sceneId: `${assetId}-synth-${idx + 1}`,
        ...(hasExplicitAssetId ? { sourceAssetId: assetId } : {}),
        startSec,
        endSec,
        durationSec: round3(Math.max(0.1, endSec - startSec)),
        motionScore: idx % 2 === 0 ? 55 : 28,
        brightnessScore: 86,
        exposureScore: 86,
        stabilityScore: 82,
        sharpnessScore: 80,
        visualSignature,
        bestForIntents: [...intentsByIdx[idx % intentsByIdx.length]!],
        audioEnergyScore: 50,
        qualityScore: idx === 0 ? 84 : 74,
        roleTag: roles[idx % roles.length]!,
      },
    };
  });
}

function buildDirectorScenePool(params: {
  sourceDurationSec: number;
  sourceAnalysis?: SourceAnalysisContract | null;
  sourceAssets?: readonly SourceAssetContract[];
  sourceAnalyses?: Readonly<Record<string, SourceAnalysisContract>>;
}): { pooledScenes: PooledScene[]; uniqueAssetIds: string[]; isMultiSource: boolean } {
  const assets = params.sourceAssets ?? [];
  if (assets.length > 0) {
    const pooledScenes: PooledScene[] = [];
    const uniqueAssetIds: string[] = [];
    for (const asset of assets) {
      if (!uniqueAssetIds.includes(asset.id)) uniqueAssetIds.push(asset.id);
      const analysis =
        params.sourceAnalyses?.[asset.id] ??
        (params.sourceAnalysis?.sourceId === asset.id ? params.sourceAnalysis : undefined);
      const rawScenes = analysis?.scenes ?? [];
      if (rawScenes.length > 0) {
        const usable = rawScenes.filter((scene) => scene.roleTag !== 'low-quality');
        const kept = usable.length > 0 ? usable : rawScenes;
        for (const scene of kept) {
          pooledScenes.push({
            scene: { ...scene, sourceAssetId: scene.sourceAssetId ?? asset.id },
            sourceAssetId: asset.id,
            hasExplicitAssetId: true,
            sourceDurationSec: asset.durationSec,
            audioPeaks: analysis?.audioPeakTimestampsSec ?? [],
            hasIntentAnalysis:
              Array.isArray(scene.bestForIntents) && scene.bestForIntents.length > 0,
          });
        }
      } else {
        pooledScenes.push(...buildSyntheticScenesForAsset(asset.id, asset.durationSec, true));
      }
    }
    return { pooledScenes, uniqueAssetIds, isMultiSource: true };
  }

  const singleId = params.sourceAnalysis?.sourceId ?? '__single_source__';
  const rawScenes = params.sourceAnalysis?.scenes ?? [];
  if (rawScenes.length > 0) {
    const usable = rawScenes.filter((scene) => scene.roleTag !== 'low-quality');
    const kept = usable.length > 0 ? usable : rawScenes;
    const pooledScenes: PooledScene[] = kept.map((scene) => ({
      scene,
      sourceAssetId: scene.sourceAssetId ?? singleId,
      hasExplicitAssetId: Boolean(scene.sourceAssetId),
      sourceDurationSec: params.sourceDurationSec,
      audioPeaks: params.sourceAnalysis?.audioPeakTimestampsSec ?? [],
      hasIntentAnalysis: Array.isArray(scene.bestForIntents) && scene.bestForIntents.length > 0,
    }));
    return { pooledScenes, uniqueAssetIds: [singleId], isMultiSource: false };
  }

  const synthetic = buildSyntheticScenesForAsset(singleId, params.sourceDurationSec, false);
  return { pooledScenes: synthetic, uniqueAssetIds: [singleId], isMultiSource: false };
}

function conflictsWithRanges(
  startSec: number,
  endSec: number,
  usedRanges: readonly UsedTimeRange[],
  minGapSec: number,
): boolean {
  for (const used of usedRanges) {
    if (startSec < used.endSec + minGapSec - 0.005 && endSec > used.startSec - minGapSec + 0.005) {
      return true;
    }
  }
  return false;
}

/**
 * Finds the cleanest sub-segment inside `scene` honoring hard anti-repeat ranges
 * (first with `minGapSec = 1.5s`, then disjoint `0s`, and finally staggered fallback if exhausted).
 */
function findCandidateSegmentInScene(params: {
  pooled: PooledScene;
  outputDurationSec: number;
  targetPlaybackRate: number;
  usedRanges: readonly UsedTimeRange[];
  minGapSec: number;
  avoidExactStarts?: ReadonlySet<number>;
  staggerRatio: number;
}): { startSec: number; endSec: number; playbackRate: number; cleanGap: boolean } | null {
  const {
    pooled,
    outputDurationSec,
    targetPlaybackRate,
    usedRanges,
    minGapSec,
    avoidExactStarts,
    staggerRatio,
  } = params;
  const { scene, sourceDurationSec, audioPeaks } = pooled;
  const sceneStart = Math.max(0, Math.min(sourceDurationSec - 0.1, scene.startSec));
  const sceneEnd = Math.max(sceneStart + 0.1, Math.min(sourceDurationSec, scene.endSec));
  const availableSpan = Math.max(0.1, sceneEnd - sceneStart);

  const clampedRate = Math.max(
    LIMITS.minShotPlaybackRate,
    Math.min(LIMITS.maxShotPlaybackRate, round3(targetPlaybackRate)),
  );
  const desiredSpan = outputDurationSec * clampedRate;
  const sourceSpan = Math.max(0.1, Math.min(availableSpan, desiredSpan));
  const maxLocalOffset = Math.max(0, availableSpan - sourceSpan);

  // Build deterministic candidate start offsets inside [sceneStart, sceneEnd - sourceSpan].
  const candidateStarts: number[] = [];
  const preferredStart = round3(
    sceneStart + maxLocalOffset * Math.min(1, Math.max(0, staggerRatio)),
  );
  candidateStarts.push(preferredStart);

  // Also test audio peaks inside this scene for beat-aligned cuts.
  for (const peak of audioPeaks) {
    if (peak >= sceneStart && peak <= sceneEnd - sourceSpan + 0.01) {
      candidateStarts.push(round3(Math.min(sceneStart + maxLocalOffset, peak)));
    }
  }

  // Sweep evenly across the scene to uncover disjoint sub-windows in long scenes.
  const gridSteps = maxLocalOffset > 0.02 ? 12 : 0;
  for (let step = 0; step <= gridSteps; step += 1) {
    const ratio = (staggerRatio + step / Math.max(1, gridSteps + 1)) % 1;
    candidateStarts.push(round3(sceneStart + ratio * maxLocalOffset));
  }

  for (const rawStart of candidateStarts) {
    const startSec = round3(Math.max(sceneStart, Math.min(sceneEnd - 0.08, rawStart)));
    const endSec = round3(Math.min(sceneEnd, Math.max(startSec + 0.08, startSec + sourceSpan)));
    if (avoidExactStarts?.has(startSec)) continue;
    if (!conflictsWithRanges(startSec, endSec, usedRanges, minGapSec)) {
      return { startSec, endSec, playbackRate: clampedRate, cleanGap: minGapSec >= HARD_GAP_SEC };
    }
  }
  return null;
}

function roleMatchesIntent(roleTag: AnalyzedSceneRoleTag, intent: NarrativeBeatIntent): boolean {
  if (intent === 'hook-impact') {
    return roleTag === 'hook-candidate' || roleTag === 'action-highlight';
  }
  if (intent === 'product-closeup') {
    return roleTag === 'detail-closeup';
  }
  if (intent === 'action-demo') {
    return roleTag === 'action-highlight' || roleTag === 'b-roll';
  }
  return roleTag === 'b-roll' || roleTag === 'detail-closeup';
}

function buildSelectionReason(params: {
  spec: ShotTimingSpec;
  scene: AnalyzedSceneContract;
  directIntentMatch: boolean;
  switchedSource: boolean;
  cleanGap: boolean;
}): string {
  const { spec, scene, directIntentMatch, switchedSource, cleanGap } = params;
  const parts: string[] = [];
  const intentLabel = INTENT_LABELS_VI[spec.intent];
  if (directIntentMatch) {
    const kwNote =
      spec.matchedKeywords.length > 0 ? ` (${spec.matchedKeywords.slice(0, 2).join(', ')})` : '';
    parts.push(`Khớp ${intentLabel}${kwNote}`);
  } else {
    parts.push(`Phù hợp nhịp ${intentLabel}`);
  }
  parts.push(`Điểm cảnh ${Math.round(scene.qualityScore)}/100`);
  if (switchedSource) parts.push('Đổi nguồn MP4');
  if (cleanGap) parts.push('Không lặp cảnh');
  return parts.join(' • ');
}

function buildContentAwareShots(params: {
  script: Readonly<VideoScriptItem>;
  pooledScenes: readonly PooledScene[];
  uniqueAssetIds: readonly string[];
  isMultiSource: boolean;
  strategy: MultiSourceStrategy;
  variationIndex: number;
  variationCount: number;
  enableSpeedRamp: boolean;
  usedOpeningKeys: Set<string>;
  usedOpeningAssets: Set<string>;
  globalUsageMap: Map<string, number>;
  random: () => number;
}): SceneShotContract[] {
  const {
    script,
    pooledScenes,
    uniqueAssetIds,
    isMultiSource,
    strategy,
    variationIndex,
    variationCount,
    enableSpeedRamp,
    usedOpeningKeys,
    usedOpeningAssets,
    globalUsageMap,
    random,
  } = params;

  const beats = analyzeScriptBeats(script.contentText, script.targetDurationSec);
  const shotSpecs = expandBeatsToShotSpecs(beats, script.targetDurationSec);

  const activeAssetIds = uniqueAssetIds.filter((id) =>
    pooledScenes.some((item) => item.sourceAssetId === id),
  );
  const rotatedAssets = activeAssetIds.map(
    (_, offset) => activeAssetIds[(variationIndex + offset) % activeAssetIds.length]!,
  );
  const focusAssetId = rotatedAssets[0] ?? pooledScenes[0]!.sourceAssetId;

  const usedRangesBySource = new Map<string, UsedTimeRange[]>();
  const recentSignatures: Array<readonly number[]> = [];
  let prevSourceId: string | null = null;
  let prevSignature: readonly number[] | undefined;

  const openingAvoidStartsBySource = new Map<string, Set<number>>();
  for (const key of usedOpeningKeys) {
    const sep = key.lastIndexOf('@');
    if (sep > 0) {
      const src = key.slice(0, sep);
      const start = Number(key.slice(sep + 1));
      if (Number.isFinite(start)) {
        const set = openingAvoidStartsBySource.get(src) ?? new Set<number>();
        set.add(round3(start));
        openingAvoidStartsBySource.set(src, set);
      }
    }
  }

  return shotSpecs.map((spec, shotIdx) => {
    const isOpening = shotIdx === 0;
    const isMultiPool = isMultiSource && activeAssetIds.length >= 2;

    // Determine allowed source assets per multi-source strategy.
    let allowedAssetIds: Set<string> | null = null;
    if (isMultiPool) {
      if (strategy === 'per-video-focus') {
        allowedAssetIds = new Set([focusAssetId]);
      } else if (strategy === 'balanced-rotation') {
        allowedAssetIds = new Set([rotatedAssets[shotIdx % rotatedAssets.length]!]);
      } else if (strategy === 'cross-mix-all') {
        if (isOpening) {
          const unusedOpeningAssets = rotatedAssets.filter((id) => !usedOpeningAssets.has(id));
          if (unusedOpeningAssets.length > 0) {
            allowedAssetIds = new Set([unusedOpeningAssets[0]!]);
          }
        } else if (prevSourceId) {
          allowedAssetIds = new Set(rotatedAssets.filter((id) => id !== prevSourceId));
        }
      }
    }

    const baseCandidates = allowedAssetIds
      ? pooledScenes.filter((item) => allowedAssetIds!.has(item.sourceAssetId))
      : pooledScenes;
    const candidatePool = baseCandidates.length > 0 ? baseCandidates : pooledScenes;

    // Try progressive anti-repeat passes:
    // Pass 0: Hard 1.5s gap + visual similarity <= 0.92 across last 3 shots
    // Pass 1: Disjoint sub-window (0s gap) + visual similarity <= 0.92
    // Pass 2: Disjoint sub-window (0s gap), relaxing visual similarity
    // Pass 3: Exhausted source pool fallback (staggered least-used window)
    const passes: Array<{ minGapSec: number; enforceVisualDedup: boolean; ignoreRanges: boolean }> =
      [
        { minGapSec: HARD_GAP_SEC, enforceVisualDedup: true, ignoreRanges: false },
        { minGapSec: 0, enforceVisualDedup: true, ignoreRanges: false },
        { minGapSec: 0, enforceVisualDedup: false, ignoreRanges: false },
        { minGapSec: 0, enforceVisualDedup: false, ignoreRanges: true },
      ];

    let bestPick: {
      pooled: PooledScene;
      segment: { startSec: number; endSec: number; playbackRate: number; cleanGap: boolean };
      score: number;
      directIntentMatch: boolean;
    } | null = null;

    for (const pass of passes) {
      for (const pooled of candidatePool) {
        const scene = pooled.scene;
        const maxRecentSim =
          scene.visualSignature && recentSignatures.length > 0
            ? Math.max(
                ...recentSignatures.map((sig) =>
                  computeVisualSignatureSimilarity(scene.visualSignature, sig),
                ),
              )
            : 0;
        if (pass.enforceVisualDedup && maxRecentSim > VISUAL_REPEAT_SIMILARITY_LIMIT) {
          continue;
        }

        const targetPlaybackRate = resolveCinemaPlaybackRate(
          spec.intent,
          scene.roleTag,
          enableSpeedRamp,
          shotIdx,
          pooled.hasIntentAnalysis,
        );
        const usedRanges = pass.ignoreRanges
          ? []
          : (usedRangesBySource.get(pooled.sourceAssetId) ?? []);
        const avoidStarts = isOpening
          ? openingAvoidStartsBySource.get(pooled.sourceAssetId)
          : undefined;
        const cycleCount = Math.max(
          1,
          Math.ceil(variationCount / Math.max(1, candidatePool.length)),
        );
        const cycleIdx = Math.floor(variationIndex / Math.max(1, candidatePool.length));
        const staggerRatio = isOpening
          ? (cycleIdx / Math.max(1, cycleCount) + (variationIndex % 7) * 0.11) % 1
          : (random() + shotIdx * 0.17) % 1;

        const segment = findCandidateSegmentInScene({
          pooled,
          outputDurationSec: spec.durationSec,
          targetPlaybackRate,
          usedRanges,
          minGapSec: pass.minGapSec,
          avoidExactStarts: avoidStarts,
          staggerRatio,
        });
        if (!segment) continue;

        const directIntentMatch = Boolean(scene.bestForIntents?.includes(spec.intent));
        const roleAffinity = roleMatchesIntent(scene.roleTag, spec.intent);
        const intentScore = directIntentMatch ? 48 : roleAffinity ? 24 : 4;

        const qualityComponent =
          scene.qualityScore * 0.45 +
          (scene.sharpnessScore ?? 70) * 0.1 +
          (scene.stabilityScore ?? 75) * 0.1;

        const prevSim =
          scene.visualSignature && prevSignature
            ? computeVisualSignatureSimilarity(scene.visualSignature, prevSignature)
            : 0;
        const visualDiversityBonus =
          (1 - prevSim) * 20 + (prevSourceId && pooled.sourceAssetId !== prevSourceId ? 24 : 0);

        const usageKey = `${pooled.sourceAssetId}::${scene.sceneId}`;
        const batchUsageCount = globalUsageMap.get(usageKey) ?? 0;
        const batchNoveltyPenalty = batchUsageCount * 26;

        // Deterministic micro-jitter so sibling variations break ties smoothly.
        const jitter = random() * 3.5;

        const totalScore =
          intentScore + qualityComponent + visualDiversityBonus - batchNoveltyPenalty + jitter;

        if (!bestPick || totalScore > bestPick.score) {
          bestPick = { pooled, segment, score: totalScore, directIntentMatch };
        }
      }
      if (bestPick) break;
    }

    // Ultimate deterministic safety net if every pass somehow skipped (e.g. avoidStarts exhausted on short scenes).
    if (!bestPick) {
      const fallbackPooled = candidatePool[(variationIndex + shotIdx) % candidatePool.length]!;
      const scene = fallbackPooled.scene;
      const rate = resolveCinemaPlaybackRate(
        spec.intent,
        scene.roleTag,
        enableSpeedRamp,
        shotIdx,
        fallbackPooled.hasIntentAnalysis,
      );
      const span = Math.max(
        0.1,
        Math.min(fallbackPooled.sourceDurationSec - 0.1, spec.durationSec * rate),
      );
      let startSec: number;
      let endSec: number;
      if (isOpening) {
        const avoidStarts = openingAvoidStartsBySource.get(fallbackPooled.sourceAssetId);
        const maxSourceOff = Math.max(0, fallbackPooled.sourceDurationSec - span);
        startSec = round3(((variationIndex * 0.61803398875) % 1) * maxSourceOff);
        for (let probe = 0; probe < 32 && avoidStarts?.has(startSec); probe += 1) {
          startSec = round3((((variationIndex + probe * 0.37) * 0.61803398875) % 1) * maxSourceOff);
        }
        endSec = round3(
          Math.min(fallbackPooled.sourceDurationSec, Math.max(startSec + 0.08, startSec + span)),
        );
      } else {
        const sceneSpan = Math.max(0.1, Math.min(scene.endSec - scene.startSec, span));
        const maxOff = Math.max(0, scene.endSec - scene.startSec - sceneSpan);
        startSec = round3(scene.startSec + ((variationIndex * 0.23 + shotIdx * 0.19) % 1) * maxOff);
        endSec = round3(Math.min(scene.endSec, Math.max(startSec + 0.08, startSec + sceneSpan)));
      }
      bestPick = {
        pooled: fallbackPooled,
        segment: { startSec, endSec, playbackRate: rate, cleanGap: false },
        score: 0,
        directIntentMatch: Boolean(scene.bestForIntents?.includes(spec.intent)),
      };
    }

    const { pooled, segment, directIntentMatch } = bestPick;
    const switchedSource = Boolean(prevSourceId && pooled.sourceAssetId !== prevSourceId);

    // Commit anti-repeat state for this video & batch.
    const ranges = usedRangesBySource.get(pooled.sourceAssetId) ?? [];
    ranges.push({ startSec: segment.startSec, endSec: segment.endSec });
    usedRangesBySource.set(pooled.sourceAssetId, ranges);

    if (pooled.scene.visualSignature) {
      recentSignatures.push(pooled.scene.visualSignature);
      if (recentSignatures.length > RECENT_SIGNATURE_WINDOW) {
        recentSignatures.shift();
      }
      prevSignature = pooled.scene.visualSignature;
    }
    prevSourceId = pooled.sourceAssetId;

    const usageKey = `${pooled.sourceAssetId}::${pooled.scene.sceneId}`;
    globalUsageMap.set(usageKey, (globalUsageMap.get(usageKey) ?? 0) + 1);

    if (isOpening) {
      const openingKey = `${pooled.sourceAssetId}@${segment.startSec}`;
      usedOpeningKeys.add(openingKey);
      usedOpeningAssets.add(pooled.sourceAssetId);
      const set = openingAvoidStartsBySource.get(pooled.sourceAssetId) ?? new Set<number>();
      set.add(segment.startSec);
      openingAvoidStartsBySource.set(pooled.sourceAssetId, set);
    }

    return {
      ...(pooled.hasExplicitAssetId ? { sourceAssetId: pooled.sourceAssetId } : {}),
      sourceStartSec: segment.startSec,
      sourceEndSec: segment.endSec,
      durationSec: spec.durationSec,
      playbackRate: segment.playbackRate,
      transitionIn:
        PRO_TRANSITION_CYCLE[(variationIndex + shotIdx * 2) % PRO_TRANSITION_CYCLE.length]!,
      motionEffect:
        SHOT_MOTION_EFFECTS[(variationIndex * 3 + shotIdx) % SHOT_MOTION_EFFECTS.length]!,
      roleTag: pooled.scene.roleTag,
      matchedBeatIndex: spec.beatIndex,
      matchedBeatText: spec.beatText.slice(0, 140),
      matchedIntent: spec.intent,
      qualityScore: round1(pooled.scene.qualityScore),
      selectionReason: buildSelectionReason({
        spec,
        scene: pooled.scene,
        directIntentMatch,
        switchedSource,
        cleanGap: segment.cleanGap,
      }),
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
  const usedOpeningKeys = new Set<string>();
  const usedOpeningAssets = new Set<string>();
  const globalUsageMap = new Map<string, number>();
  const enableSpeedRamp = params.enableSpeedRamp ?? true;
  const strategy: MultiSourceStrategy = params.multiSourceStrategy ?? 'cross-mix-all';

  const pool = buildDirectorScenePool({
    sourceDurationSec: params.sourceDurationSec,
    sourceAnalysis: params.sourceAnalysis,
    sourceAssets: params.sourceAssets,
    sourceAnalyses: params.sourceAnalyses,
  });

  return params.scripts.map((script, variationIndex) => {
    const stylePreset: EditStylePreset =
      EDIT_STYLE_PRESETS[variationIndex % EDIT_STYLE_PRESETS.length]!;
    const resolvedGrade = resolveColorGradeForVariation(params.colorGradePreset, variationIndex);
    const colorFilter = { ...CINEMA_COLOR_GRADES[resolvedGrade] };

    let shots: SceneShotContract[] = [];
    let variationSignature = '';
    for (let attempt = 0; attempt < 8; attempt += 1) {
      shots = buildContentAwareShots({
        script,
        pooledScenes: pool.pooledScenes,
        uniqueAssetIds: pool.uniqueAssetIds,
        isMultiSource: pool.isMultiSource,
        strategy,
        variationIndex: variationIndex + attempt * Math.max(1, params.scripts.length),
        variationCount: params.scripts.length,
        enableSpeedRamp,
        usedOpeningKeys,
        usedOpeningAssets,
        globalUsageMap,
        random,
      });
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
 * TASK-015, TASK-017 & TASK-020: Reshuffles the scene/FX combination for a single video slot
 * using the Content-Aware Cinema Director while guaranteeing its opening shot and variation
 * signature remain distinct from every sibling plan in the batch.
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

  const pool = buildDirectorScenePool({
    sourceDurationSec: sourceAsset.durationSec,
    sourceAnalysis: analysis,
    sourceAssets: options.sourceAssets,
    sourceAnalyses: options.sourceAnalyses,
  });

  const defaultSourceKey = pool.uniqueAssetIds[0] ?? '__single_source__';
  const blockedSignatures = new Set<string>(
    existingPlans.map((plan) => plan.variationSignature).filter(Boolean),
  );
  const blockedOpeningKeys = new Set<string>();
  const blockedOpeningAssets = new Set<string>();
  const globalUsageMap = new Map<string, number>();

  existingPlans.forEach((plan, idx) => {
    const first = plan.shots[0];
    if (first && idx !== slotIndex) {
      const srcId = first.sourceAssetId ?? defaultSourceKey;
      blockedOpeningKeys.add(`${srcId}@${round3(first.sourceStartSec)}`);
      if (first.sourceAssetId) blockedOpeningAssets.add(first.sourceAssetId);
    }
  });
  const currentFirst = currentPlan?.shots[0];
  const currentOpeningKey = currentFirst
    ? `${currentFirst.sourceAssetId ?? defaultSourceKey}@${round3(currentFirst.sourceStartSec)}`
    : null;

  const totalCount = Math.max(existingPlans.length, slotIndex + 1, 2);
  let bestPlan: VideoEditPlanContract | null = null;

  for (let attempt = 0; attempt < 16; attempt += 1) {
    const variationIndex = slotIndex + (attempt + 1) * totalCount + (Math.abs(nextSeed) % 13);
    const stylePreset: EditStylePreset =
      EDIT_STYLE_PRESETS[variationIndex % EDIT_STYLE_PRESETS.length]!;
    const resolvedGrade = resolveColorGradeForVariation(options.colorGradePreset, variationIndex);
    const colorFilter = { ...CINEMA_COLOR_GRADES[resolvedGrade] };

    const avoidKeys = new Set<string>(blockedOpeningKeys);
    if (currentOpeningKey && attempt < 10) {
      avoidKeys.add(currentOpeningKey);
    }
    const avoidAssets = new Set<string>(blockedOpeningAssets);

    const shots = buildContentAwareShots({
      script,
      pooledScenes: pool.pooledScenes,
      uniqueAssetIds: pool.uniqueAssetIds,
      isMultiSource: pool.isMultiSource,
      strategy,
      variationIndex,
      variationCount: totalCount + attempt + 1,
      enableSpeedRamp,
      usedOpeningKeys: avoidKeys,
      usedOpeningAssets: avoidAssets,
      globalUsageMap: new Map(globalUsageMap),
      random,
    });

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
    const firstKey = first
      ? `${first.sourceAssetId ?? defaultSourceKey}@${round3(first.sourceStartSec)}`
      : '';
    if (!blockedSignatures.has(candidateSignature) && !blockedOpeningKeys.has(firstKey)) {
      return candidatePlan;
    }
  }

  return bestPlan!;
}
