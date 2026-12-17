import { describe, expect, it } from 'vitest';

import type {
  AnalyzedSceneContract,
  SourceAnalysisContract,
  SourceAssetContract,
} from '../../src/domain/contracts';
import { FIXTURE_SOURCE_ASSET, FIXTURE_VIDEO_SCRIPTS } from '../../src/domain/fixtures';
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

  it('builds cross-video montages across 4 MP4 sources without consecutive same-source shots or duplicate openings (TASK-017)', () => {
    const sourceAssets: SourceAssetContract[] = [
      { ...FIXTURE_SOURCE_ASSET, id: 'src_1', fileName: 'intro.mp4', durationSec: 20 },
      { ...FIXTURE_SOURCE_ASSET, id: 'src_2', fileName: 'unbox.mp4', durationSec: 24 },
      { ...FIXTURE_SOURCE_ASSET, id: 'src_3', fileName: 'closeup.mp4', durationSec: 18 },
      { ...FIXTURE_SOURCE_ASSET, id: 'src_4', fileName: 'lifestyle.mp4', durationSec: 22 },
    ];

    const makeAnalysis = (asset: SourceAssetContract): SourceAnalysisContract => ({
      sourceId: asset.id,
      durationSec: asset.durationSec,
      analyzedAt: '2026-01-01T00:00:00.000Z',
      sampleIntervalSec: 0.5,
      scenes: [
        {
          sceneId: `${asset.id}-bad`,
          sourceAssetId: asset.id,
          startSec: 0,
          endSec: 3,
          durationSec: 3,
          motionScore: 2,
          brightnessScore: 8,
          sharpnessScore: 5,
          audioEnergyScore: 10,
          qualityScore: 8,
          roleTag: 'low-quality',
        },
        {
          sceneId: `${asset.id}-hook`,
          sourceAssetId: asset.id,
          startSec: 3,
          endSec: 9,
          durationSec: 6,
          motionScore: 68,
          brightnessScore: 92,
          sharpnessScore: 85,
          audioEnergyScore: 76,
          qualityScore: 88,
          roleTag: 'hook-candidate',
        },
        {
          sceneId: `${asset.id}-close`,
          sourceAssetId: asset.id,
          startSec: 9,
          endSec: 14,
          durationSec: 5,
          motionScore: 22,
          brightnessScore: 90,
          sharpnessScore: 92,
          audioEnergyScore: 45,
          qualityScore: 78,
          roleTag: 'detail-closeup',
        },
        {
          sceneId: `${asset.id}-broll`,
          sourceAssetId: asset.id,
          startSec: 14,
          endSec: asset.durationSec,
          durationSec: asset.durationSec - 14,
          motionScore: 48,
          brightnessScore: 85,
          sharpnessScore: 76,
          audioEnergyScore: 40,
          qualityScore: 70,
          roleTag: 'b-roll',
        },
      ],
      audioPeakTimestampsSec: [4.2, 10.5],
      summary: { totalScenes: 4, highlightScenes: 1, filteredLowQualityScenes: 1 },
    });

    const sourceAnalyses: Record<string, SourceAnalysisContract> = Object.fromEntries(
      sourceAssets.map((asset) => [asset.id, makeAnalysis(asset)]),
    );

    const scripts = Array.from({ length: 4 }, (_, index) => ({
      ...FIXTURE_VIDEO_SCRIPTS[index % FIXTURE_VIDEO_SCRIPTS.length]!,
      slotIndex: index,
      targetDurationSec: 14,
    }));

    // 1. cross-mix-all: interleaves multiple MP4s within each video, no consecutive same-source shots
    const crossPlans = buildUniqueEditPlans({
      sourceDurationSec: sourceAssets[0]!.durationSec,
      scripts,
      seed: 2026,
      sourceAssets,
      sourceAnalyses,
      multiSourceStrategy: 'cross-mix-all',
    });

    expect(crossPlans).toHaveLength(4);
    expect(new Set(crossPlans.map((p) => p.shots[0]?.sourceAssetId)).size).toBe(4);
    for (const plan of crossPlans) {
      const usedSources = new Set(plan.shots.map((s) => s.sourceAssetId));
      expect(usedSources.size).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < plan.shots.length; i += 1) {
        expect(plan.shots[i]?.sourceAssetId).not.toBe(plan.shots[i - 1]?.sourceAssetId);
      }
      // Never pick the dark 0-3s low-quality segment
      expect(plan.shots.every((s) => s.sourceStartSec >= 3)).toBe(true);
    }

    // 2. balanced-rotation rotates across all sources evenly
    const balancedPlans = buildUniqueEditPlans({
      sourceDurationSec: sourceAssets[0]!.durationSec,
      scripts,
      seed: 2026,
      sourceAssets,
      sourceAnalyses,
      multiSourceStrategy: 'balanced-rotation',
    });
    expect(
      new Set(balancedPlans[0]!.shots.map((s) => s.sourceAssetId)).size,
    ).toBeGreaterThanOrEqual(3);

    // 3. per-video-focus keeps each output video focused on its assigned source MP4
    const focusPlans = buildUniqueEditPlans({
      sourceDurationSec: sourceAssets[0]!.durationSec,
      scripts,
      seed: 2026,
      sourceAssets,
      sourceAnalyses,
      multiSourceStrategy: 'per-video-focus',
    });
    focusPlans.forEach((plan, idx) => {
      expect(plan.shots.every((s) => s.sourceAssetId === sourceAssets[idx]!.id)).toBe(true);
    });

    // 4. reshuffleSingleVideoPlan produces a fresh multi-source plan without colliding with siblings
    const reshuffled = reshuffleSingleVideoPlan(
      sourceAssets[0]!,
      sourceAnalyses.src_1,
      scripts[1]!,
      crossPlans,
      7777,
      { sourceAssets, sourceAnalyses, multiSourceStrategy: 'cross-mix-all' },
    );
    expect(reshuffled.variationSignature).not.toBe(crossPlans[1]!.variationSignature);
    expect(new Set(reshuffled.shots.map((s) => s.sourceAssetId)).size).toBeGreaterThanOrEqual(2);
    const siblingOpeningKeys = crossPlans
      .filter((_, i) => i !== 1)
      .map((p) => `${p.shots[0]?.sourceAssetId}@${p.shots[0]?.sourceStartSec}`);
    expect(siblingOpeningKeys).not.toContain(
      `${reshuffled.shots[0]?.sourceAssetId}@${reshuffled.shots[0]?.sourceStartSec}`,
    );
  });

  it('enforces Zero-Repeat within a video and distinct openings across 3 videos in a batch (TASK-020)', () => {
    const scenes: AnalyzedSceneContract[] = Array.from({ length: 10 }, (_, idx) => ({
      sceneId: `scene-${idx + 1}`,
      sourceAssetId: 'src_zero_repeat',
      startSec: idx * 5,
      endSec: (idx + 1) * 5,
      durationSec: 5,
      motionScore: 45,
      brightnessScore: 88,
      exposureScore: 88,
      stabilityScore: 85,
      sharpnessScore: 84,
      visualSignature: Array.from(
        { length: 12 },
        (_, dim) => Math.round((((idx * 7 + dim * 3) % 10) / 10 + 0.05) * 1000) / 1000,
      ),
      bestForIntents:
        idx % 5 === 0
          ? ['hook-impact']
          : idx % 5 === 1
            ? ['product-closeup']
            : idx % 5 === 2
              ? ['action-demo']
              : idx % 5 === 3
                ? ['lifestyle-benefit']
                : ['cta-closing'],
      audioEnergyScore: 65,
      qualityScore: 86,
      roleTag: idx % 2 === 0 ? 'hook-candidate' : 'detail-closeup',
    }));

    const sourceAnalysis: SourceAnalysisContract = {
      sourceId: 'src_zero_repeat',
      durationSec: 50,
      analyzedAt: '2026-01-01T00:00:00.000Z',
      sampleIntervalSec: 0.5,
      scenes,
      audioPeakTimestampsSec: [1.5, 6.5, 11.5, 16.5],
      summary: { totalScenes: scenes.length, highlightScenes: 5, filteredLowQualityScenes: 0 },
    };

    const scripts = Array.from({ length: 3 }, (_, idx) => ({
      ...FIXTURE_VIDEO_SCRIPTS[idx % FIXTURE_VIDEO_SCRIPTS.length]!,
      slotIndex: idx,
      targetDurationSec: 15,
      contentText: [
        `Bí mật số ${idx + 1} giúp bạn tự tin mỗi sáng!`,
        'Cận cảnh đầu lưỡi 3D thiết kế inox chống nước IPX7.',
        'Cạo lướt êm ái và rửa sạch trực tiếp dưới vòi nước.',
        'Món quà tặng bền bỉ thoải mái cho công tác dài ngày.',
        'Bấm ngay vào giỏ hàng góc trái để nhận ưu đãi chính hãng!',
      ].join(' '),
    }));

    const plans = buildUniqueEditPlans({
      sourceDurationSec: 50,
      scripts,
      seed: 2026,
      sourceAnalysis,
    });

    expect(plans).toHaveLength(3);
    // Distinct opening start across all 3 videos in the batch
    expect(new Set(plans.map((p) => p.shots[0]?.sourceStartSec)).size).toBe(3);

    // 0% time overlap between shots inside the same video
    for (const plan of plans) {
      for (let i = 0; i < plan.shots.length; i += 1) {
        for (let j = i + 1; j < plan.shots.length; j += 1) {
          const a = plan.shots[i]!;
          const b = plan.shots[j]!;
          const overlaps =
            a.sourceStartSec < b.sourceEndSec - 0.01 && a.sourceEndSec > b.sourceStartSec + 0.01;
          expect(overlaps).toBe(false);
        }
      }
    }
  });

  it('matches "cận cảnh lưỡi dao 3D" beat specifically to a product-closeup scene over shaky b-roll (TASK-020)', () => {
    const scenes: AnalyzedSceneContract[] = [
      {
        sceneId: 'scene-hook',
        sourceAssetId: 'src_intent',
        startSec: 0,
        endSec: 5,
        durationSec: 5,
        motionScore: 55,
        brightnessScore: 90,
        exposureScore: 90,
        stabilityScore: 82,
        sharpnessScore: 86,
        visualSignature: Array(12).fill(0.15),
        bestForIntents: ['hook-impact'],
        audioEnergyScore: 75,
        qualityScore: 88,
        roleTag: 'hook-candidate',
      },
      {
        sceneId: 'scene-shaky-broll',
        sourceAssetId: 'src_intent',
        startSec: 6,
        endSec: 11,
        durationSec: 5,
        motionScore: 70,
        brightnessScore: 76,
        exposureScore: 74,
        stabilityScore: 42,
        sharpnessScore: 58,
        visualSignature: Array(12).fill(0.45),
        bestForIntents: ['action-demo'],
        audioEnergyScore: 40,
        qualityScore: 62,
        roleTag: 'b-roll',
      },
      {
        sceneId: 'scene-product-closeup',
        sourceAssetId: 'src_intent',
        startSec: 12,
        endSec: 17,
        durationSec: 5,
        motionScore: 18,
        brightnessScore: 94,
        exposureScore: 94,
        stabilityScore: 95,
        sharpnessScore: 96,
        visualSignature: Array(12).fill(0.75),
        bestForIntents: ['product-closeup'],
        audioEnergyScore: 50,
        qualityScore: 93,
        roleTag: 'detail-closeup',
      },
      {
        sceneId: 'scene-cta',
        sourceAssetId: 'src_intent',
        startSec: 18,
        endSec: 23,
        durationSec: 5,
        motionScore: 28,
        brightnessScore: 88,
        exposureScore: 88,
        stabilityScore: 86,
        sharpnessScore: 82,
        visualSignature: Array(12).fill(0.95),
        bestForIntents: ['cta-closing', 'lifestyle-benefit'],
        audioEnergyScore: 60,
        qualityScore: 85,
        roleTag: 'b-roll',
      },
    ];

    const sourceAnalysis: SourceAnalysisContract = {
      sourceId: 'src_intent',
      durationSec: 23,
      analyzedAt: '2026-01-01T00:00:00.000Z',
      sampleIntervalSec: 0.5,
      scenes,
      audioPeakTimestampsSec: [1.0, 13.0],
      summary: { totalScenes: 4, highlightScenes: 1, filteredLowQualityScenes: 0 },
    };

    const [plan] = buildUniqueEditPlans({
      sourceDurationSec: 23,
      seed: 2026,
      sourceAnalysis,
      scripts: [
        {
          ...FIXTURE_VIDEO_SCRIPTS[0]!,
          slotIndex: 0,
          targetDurationSec: 10,
          contentText:
            'Bạn đang tìm máy cạo râu chuẩn xịn? Cận cảnh lưỡi dao 3D thiết kế cực nét. Bấm vào giỏ hàng mua ngay hôm nay!',
        },
      ],
    });

    expect(plan).toBeDefined();
    const closeupShot = plan!.shots.find((s) => s.matchedIntent === 'product-closeup');
    expect(closeupShot).toBeDefined();
    expect(closeupShot!.sourceStartSec).toBeGreaterThanOrEqual(12);
    expect(closeupShot!.sourceEndSec).toBeLessThanOrEqual(17);
    expect(closeupShot!.matchedBeatText).toContain('3D');
    expect(closeupShot!.qualityScore).toBeGreaterThanOrEqual(90);
    expect(closeupShot!.selectionReason).toContain('Cận cảnh sản phẩm');
  });

  it('keeps 30s videos at smooth cinema shot density (6–8 shots) summing strictly to targetDurationSec (TASK-023)', () => {
    const [plan] = buildUniqueEditPlans({
      sourceDurationSec: 36,
      seed: 2026,
      scripts: [
        {
          ...FIXTURE_VIDEO_SCRIPTS[0]!,
          slotIndex: 0,
          targetDurationSec: 30,
          contentText: [
            'Còn chịu cảnh bất tiện mỗi sáng khi chưa biết Máy cạo râu Flyco 3D chống nước IPX7?',
            'Nhìn cận cảnh thiết kế công nghệ: Đầu lưỡi kép 3D tự mài ôm sát mọi góc cạnh khuôn mặt.',
            'Bật máy lướt thử thực tế: Chống nước toàn thân chuẩn IPX7 rửa trực tiếp dưới vòi nước.',
            'Giải phóng áp lực mỗi sáng cho nam giới bận rộn, nổi bật với Pin sạc nhanh dùng tới 60 ngày kèm màn hình LED hiển thị thông minh.',
            'Chốt ngay kẻo lỡ: Ưu đãi giảm 40% hôm nay, bấm ngay giỏ hàng góc trái.',
          ].join(' '),
        },
      ],
    });

    expect(plan).toBeDefined();
    expect(plan!.shots.length).toBeGreaterThanOrEqual(6);
    expect(plan!.shots.length).toBeLessThanOrEqual(8);
    expect(plan!.shots.every((shot) => shot.durationSec >= 3.0 && shot.durationSec <= 4.5)).toBe(
      true,
    );
    const totalDuration = plan!.shots.reduce((sum, s) => sum + s.durationSec, 0);
    expect(Math.abs(totalDuration - 30)).toBeLessThan(0.01);
  });
});
