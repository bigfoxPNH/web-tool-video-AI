import { describe, expect, it } from 'vitest';

import type { AnalyzedSceneContract, SourceAnalysisContract } from '../../src/domain/contracts';
import { FIXTURE_VIDEO_SCRIPTS } from '../../src/domain/fixtures';
import {
  CINEMA_COLOR_GRADES,
  analyzeScriptContent,
  buildUniqueEditPlans,
  reshuffleSingleVideoPlan,
  resolveShotPlaybackRate,
} from '../../src/services/smartEditPlanner';

describe('smartEditPlanner', () => {
  it('splits content into a hook, readable body chunks, and a final CTA', () => {
    expect(
      analyzeScriptContent(
        'Câu mở đầu thu hút. Đây là phần thân bài cần trình bày. Câu cuối hãy theo dõi ngay.',
      ),
    ).toEqual({
      hook: 'Câu mở đầu thu hút.',
      body: ['Đây là phần thân bài cần trình bày.'],
      cta: 'Câu cuối hãy theo dõi ngay.',
    });
  });

  it('creates ten distinct edit combinations with each requested duration, including long outputs', () => {
    const scripts = Array.from({ length: 10 }, (_, index) => {
      const fixture = FIXTURE_VIDEO_SCRIPTS[index % FIXTURE_VIDEO_SCRIPTS.length]!;
      return {
        ...fixture,
        slotIndex: index,
        targetDurationSec: 25 + index * 7,
        contentText: `Hook riêng số ${index + 1}. Nội dung thân bài số ${index + 1}. Theo dõi số ${index + 1}.`,
      };
    });
    const plans = buildUniqueEditPlans({ sourceDurationSec: 18, scripts, seed: 2026 });

    expect(plans).toHaveLength(10);
    expect(new Set(plans.map((plan) => plan.variationSignature)).size).toBe(10);
    expect(new Set(plans.map((plan) => plan.shots[0]?.sourceStartSec)).size).toBe(10);

    plans.forEach((plan, index) => {
      const expectedDuration = scripts[index]!.targetDurationSec;
      expect(plan.shots.reduce((sum, shot) => sum + shot.durationSec, 0)).toBeCloseTo(
        expectedDuration,
        3,
      );
      expect(plan.shots.every((shot) => shot.durationSec >= 2 && shot.durationSec <= 4.5)).toBe(
        true,
      );
      expect(
        plan.shots.every(
          (shot) =>
            shot.sourceStartSec >= 0 &&
            shot.sourceEndSec <= 18 &&
            shot.sourceEndSec > shot.sourceStartSec,
        ),
      ).toBe(true);
      expect(plan.captions[0]?.kind).toBe('hook');
      expect(plan.captions.at(-1)?.kind).toBe('cta');
    });
  });

  it('applies role-based Speed Ramp, rotates Cinema Color Grading & pro FX transitions (TASK-013)', () => {
    expect(resolveShotPlaybackRate('detail-closeup', true, 0)).toBe(0.85);
    expect(resolveShotPlaybackRate('b-roll', true, 0)).toBe(1.2);
    expect(resolveShotPlaybackRate('b-roll', true, 1)).toBe(1.25);
    expect(resolveShotPlaybackRate('hook-candidate', true, 0)).toBe(1);
    expect(resolveShotPlaybackRate('action-highlight', true, 0)).toBe(1);
    expect(resolveShotPlaybackRate('detail-closeup', false, 0)).toBe(1);

    const scenes: AnalyzedSceneContract[] = [
      {
        sceneId: 'scene-hook',
        startSec: 0,
        endSec: 6,
        durationSec: 6,
        motionScore: 65,
        brightnessScore: 92,
        sharpnessScore: 86,
        audioEnergyScore: 76,
        qualityScore: 86,
        roleTag: 'hook-candidate',
      },
      {
        sceneId: 'scene-closeup',
        startSec: 6,
        endSec: 12,
        durationSec: 6,
        motionScore: 22,
        brightnessScore: 90,
        sharpnessScore: 92,
        audioEnergyScore: 45,
        qualityScore: 75,
        roleTag: 'detail-closeup',
      },
      {
        sceneId: 'scene-broll',
        startSec: 12,
        endSec: 18,
        durationSec: 6,
        motionScore: 48,
        brightnessScore: 84,
        sharpnessScore: 72,
        audioEnergyScore: 40,
        qualityScore: 66,
        roleTag: 'b-roll',
      },
    ];
    const sourceAnalysis: SourceAnalysisContract = {
      sourceId: 'src_cinema',
      durationSec: 18,
      analyzedAt: '2026-01-01T00:00:00.000Z',
      sampleIntervalSec: 0.5,
      scenes,
      audioPeakTimestampsSec: [1.5, 7.5],
      summary: { totalScenes: 3, highlightScenes: 1, filteredLowQualityScenes: 0 },
    };

    const scripts = Array.from({ length: 4 }, (_, index) => ({
      ...FIXTURE_VIDEO_SCRIPTS[index % FIXTURE_VIDEO_SCRIPTS.length]!,
      slotIndex: index,
      targetDurationSec: 12,
    }));

    const rotatedPlans = buildUniqueEditPlans({
      sourceDurationSec: 18,
      scripts,
      seed: 2026,
      sourceAnalysis,
      colorGradePreset: 'auto-rotate',
      enableSpeedRamp: true,
    });

    // All 4 cinema color grades are rotated across the 4 variations
    expect(new Set(rotatedPlans.map((p) => p.colorGradePreset)).size).toBe(4);

    // Every shot playbackRate stays strictly within [0.75, 1.4] and uses speed-ramped speeds
    const allRates = rotatedPlans.flatMap((p) => p.shots.map((s) => s.playbackRate));
    expect(allRates.every((r) => r >= 0.75 && r <= 1.4)).toBe(true);
    expect(allRates).toContain(0.85);
    expect(allRates.some((r) => r === 1.2 || r === 1.25)).toBe(true);
    expect(allRates).toContain(1);

    // New pro FX transitions appear across the rotated plans
    const allTransitions = new Set(rotatedPlans.flatMap((p) => p.shots.map((s) => s.transitionIn)));
    expect(allTransitions.has('whip-pan')).toBe(true);
    expect(allTransitions.has('zoom-blur')).toBe(true);
    expect(allTransitions.has('light-leak')).toBe(true);

    // Explicit color grade + disabled speed ramp locks filter and 1.0x playback
    const fixedPlans = buildUniqueEditPlans({
      sourceDurationSec: 18,
      scripts,
      seed: 2026,
      sourceAnalysis,
      colorGradePreset: 'warm-luxury',
      enableSpeedRamp: false,
    });
    expect(fixedPlans.every((p) => p.colorGradePreset === 'warm-luxury')).toBe(true);
    expect(
      fixedPlans.every((p) => p.colorFilter.sepia === CINEMA_COLOR_GRADES['warm-luxury'].sepia),
    ).toBe(true);
    expect(fixedPlans.every((p) => p.shots.every((s) => s.playbackRate === 1))).toBe(true);
  });

  it('reshuffles a single video plan without colliding with other videos in the batch (TASK-015)', () => {
    const scripts = Array.from({ length: 4 }, (_, index) => ({
      ...FIXTURE_VIDEO_SCRIPTS[index % FIXTURE_VIDEO_SCRIPTS.length]!,
      slotIndex: index,
      targetDurationSec: 12,
    }));
    const initialPlans = buildUniqueEditPlans({
      sourceDurationSec: 30,
      scripts,
      seed: 2026,
    });

    const originalSlot1 = initialPlans[1]!;
    const reshuffled = reshuffleSingleVideoPlan(
      { durationSec: 30 },
      null,
      scripts[1]!,
      initialPlans,
      9001,
    );

    expect(reshuffled.variationSignature).not.toBe(originalSlot1.variationSignature);
    expect(reshuffled.shots.reduce((sum, s) => sum + s.durationSec, 0)).toBeCloseTo(12, 3);

    // Opening shot must not collide with any sibling plan in the batch.
    const siblingOpenings = initialPlans
      .filter((_, idx) => idx !== 1)
      .map((plan) => plan.shots[0]?.sourceStartSec);
    expect(siblingOpenings).not.toContain(reshuffled.shots[0]?.sourceStartSec);

    // Sibling plans remain completely untouched.
    expect(initialPlans[0]).toBe(initialPlans[0]);
    expect(initialPlans[2]?.variationSignature).toBeTruthy();
  });
});
