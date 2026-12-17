import { describe, expect, it } from 'vitest';

import { FIXTURE_VIDEO_SCRIPTS } from '../../src/domain/fixtures';
import { analyzeScriptContent, buildUniqueEditPlans } from '../../src/services/smartEditPlanner';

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
});
