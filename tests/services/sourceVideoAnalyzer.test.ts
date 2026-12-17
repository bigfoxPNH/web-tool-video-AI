import { describe, expect, it } from 'vitest';

import type { AnalyzedSceneContract, SourceAnalysisContract } from '../../src/domain/contracts';
import { FIXTURE_VIDEO_SCRIPTS } from '../../src/domain/fixtures';
import { validateSourceAnalysisContract } from '../../src/domain/validators';
import { buildUniqueEditPlans } from '../../src/services/smartEditPlanner';
import {
  ANALYSIS_FRAME_HEIGHT,
  ANALYSIS_FRAME_WIDTH,
  SourceAnalysisAbortedError,
  analyzeSampledFrames,
  analyzeSourceVideo,
  detectAudioPeaksFromPcm,
  type SampledFrame,
} from '../../src/services/sourceVideoAnalyzer';

function makeSolidFrame(timeSec: number, r: number, g: number, b: number): SampledFrame {
  const width = ANALYSIS_FRAME_WIDTH;
  const height = ANALYSIS_FRAME_HEIGHT;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const offset = i * 4;
    pixels[offset] = r;
    pixels[offset + 1] = g;
    pixels[offset + 2] = b;
    pixels[offset + 3] = 255;
  }
  return { timeSec, width, height, pixels };
}

function makeSharpMovingPatternFrame(
  timeSec: number,
  shiftPx: number,
  palette: [number, number, number],
  invert = false,
): SampledFrame {
  const width = ANALYSIS_FRAME_WIDTH;
  const height = ANALYSIS_FRAME_HEIGHT;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const cell = (((x + shiftPx) >> 2) + ((y + shiftPx) >> 2)) % 2 === 0;
      const bright = invert ? !cell : cell;
      pixels[offset] = bright ? palette[0] : 35;
      pixels[offset + 1] = bright ? palette[1] : 40;
      pixels[offset + 2] = bright ? palette[2] : 45;
      pixels[offset + 3] = 255;
    }
  }
  return { timeSec, width, height, pixels };
}

describe('sourceVideoAnalyzer (TASK-011)', () => {
  it('detects real scene cuts, flags dark/blurry scenes as low-quality, and scores highlights', () => {
    const frames: SampledFrame[] = [];

    // Scene 1 (0.0s - 3.5s): near-black frames -> low-quality
    for (let i = 0; i < 8; i += 1) {
      frames.push(makeSolidFrame(i * 0.5, 4, 4, 4));
    }
    // Scene 2 (4.0s - 7.5s): sharp bright moving checkerboard -> hook-candidate / action-highlight
    for (let i = 0; i < 8; i += 1) {
      frames.push(makeSharpMovingPatternFrame(4 + i * 0.5, i * 3, [235, 220, 195]));
    }
    // Scene 3 (8.0s - 11.5s): uniform flat gray (zero edge sharpness) -> low-quality
    for (let i = 0; i < 8; i += 1) {
      frames.push(makeSolidFrame(8 + i * 0.5, 130, 130, 130));
    }
    // Scene 4 (12.0s - 15.5s): distinct sharp high-contrast moving scene -> highlight
    for (let i = 0; i < 8; i += 1) {
      frames.push(makeSharpMovingPatternFrame(12 + i * 0.5, i * 4, [180, 235, 240], true));
    }

    const analysis = analyzeSampledFrames({
      sourceId: 'src_analysis_test',
      durationSec: 16,
      sampleIntervalSec: 0.5,
      frames,
      audioPeakTimestampsSec: [4.2, 12.1],
    });

    const validation = validateSourceAnalysisContract(analysis);
    expect(validation.ok).toBe(true);
    expect(analysis.scenes.length).toBeGreaterThanOrEqual(4);
    expect(analysis.summary.filteredLowQualityScenes).toBeGreaterThanOrEqual(2);
    expect(analysis.summary.highlightScenes).toBeGreaterThanOrEqual(2);

    const lowQualityScenes = analysis.scenes.filter((s) => s.roleTag === 'low-quality');
    expect(lowQualityScenes.some((s) => s.startSec < 1)).toBe(true);
    expect(lowQualityScenes.some((s) => s.startSec >= 7.5 && s.endSec <= 12.5)).toBe(true);
  });

  it('detects clear audio energy peaks from PCM mono samples', () => {
    const sampleRate = 4000;
    const durationSec = 10;
    const pcm = new Float32Array(sampleRate * durationSec);
    // Low background hum
    for (let i = 0; i < pcm.length; i += 1) {
      pcm[i] = 0.02 * Math.sin((2 * Math.PI * 100 * i) / sampleRate);
    }
    // Insert sharp loud beats around 2.0s, 5.5s, and 8.5s
    for (const peakSec of [2.0, 5.5, 8.5]) {
      const start = Math.floor(peakSec * sampleRate);
      const end = Math.min(pcm.length, start + Math.floor(0.18 * sampleRate));
      for (let i = start; i < end; i += 1) {
        pcm[i] = 0.9 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
      }
    }

    const { audioPeakTimestampsSec, windowEnergies } = detectAudioPeaksFromPcm(pcm, sampleRate, {
      maxDurationSec: durationSec,
    });

    expect(windowEnergies.length).toBeGreaterThan(20);
    expect(audioPeakTimestampsSec.length).toBeGreaterThanOrEqual(3);
    expect(audioPeakTimestampsSec.some((t) => Math.abs(t - 2.0) <= 0.35)).toBe(true);
    expect(audioPeakTimestampsSec.some((t) => Math.abs(t - 5.5) <= 0.35)).toBe(true);
    expect(audioPeakTimestampsSec.some((t) => Math.abs(t - 8.5) <= 0.35)).toBe(true);
  });

  it('guides smartEditPlanner to filter out low-quality scenes and pick distinct highlight openings for 8 videos', () => {
    const scenes: AnalyzedSceneContract[] = [
      {
        sceneId: 'scene-dark',
        startSec: 0,
        endSec: 4,
        durationSec: 4,
        motionScore: 3,
        brightnessScore: 8,
        sharpnessScore: 5,
        audioEnergyScore: 10,
        qualityScore: 7,
        roleTag: 'low-quality',
      },
      {
        sceneId: 'scene-hook-1',
        startSec: 4,
        endSec: 10,
        durationSec: 6,
        motionScore: 68,
        brightnessScore: 92,
        sharpnessScore: 84,
        audioEnergyScore: 78,
        qualityScore: 86,
        roleTag: 'hook-candidate',
      },
      {
        sceneId: 'scene-blur',
        startSec: 10,
        endSec: 14,
        durationSec: 4,
        motionScore: 2,
        brightnessScore: 75,
        sharpnessScore: 9,
        audioEnergyScore: 15,
        qualityScore: 12,
        roleTag: 'low-quality',
      },
      {
        sceneId: 'scene-action-2',
        startSec: 14,
        endSec: 21,
        durationSec: 7,
        motionScore: 74,
        brightnessScore: 90,
        sharpnessScore: 80,
        audioEnergyScore: 85,
        qualityScore: 83,
        roleTag: 'action-highlight',
      },
      {
        sceneId: 'scene-hook-3',
        startSec: 21,
        endSec: 28,
        durationSec: 7,
        motionScore: 62,
        brightnessScore: 95,
        sharpnessScore: 88,
        audioEnergyScore: 72,
        qualityScore: 85,
        roleTag: 'hook-candidate',
      },
      {
        sceneId: 'scene-detail-4',
        startSec: 28,
        endSec: 34,
        durationSec: 6,
        motionScore: 26,
        brightnessScore: 88,
        sharpnessScore: 90,
        audioEnergyScore: 55,
        qualityScore: 71,
        roleTag: 'detail-closeup',
      },
    ];

    const sourceAnalysis: SourceAnalysisContract = {
      sourceId: 'src_planner_test',
      durationSec: 34,
      analyzedAt: '2026-01-01T00:00:00.000Z',
      sampleIntervalSec: 0.5,
      scenes,
      audioPeakTimestampsSec: [4.2, 14.3, 21.2, 28.4],
      summary: {
        totalScenes: scenes.length,
        highlightScenes: 3,
        filteredLowQualityScenes: 2,
      },
    };

    const scripts = Array.from({ length: 8 }, (_, index) => {
      const base = FIXTURE_VIDEO_SCRIPTS[index % FIXTURE_VIDEO_SCRIPTS.length]!;
      return {
        ...base,
        slotIndex: index,
        targetDurationSec: 12 + index * 2,
        contentText: `Hook nổi bật số ${index + 1}. Chi tiết sản phẩm tuyệt vời số ${index + 1}. Đặt mua ngay hôm nay ${index + 1}.`,
      };
    });

    const plans = buildUniqueEditPlans({
      sourceDurationSec: 34,
      scripts,
      seed: 2026,
      sourceAnalysis,
    });

    expect(plans).toHaveLength(8);
    expect(new Set(plans.map((p) => p.variationSignature)).size).toBe(8);
    expect(new Set(plans.map((p) => p.shots[0]?.sourceStartSec)).size).toBe(8);

    const lowQualityRanges = scenes.filter((s) => s.roleTag === 'low-quality');
    const usableScenes = scenes.filter((s) => s.roleTag !== 'low-quality');

    for (const plan of plans) {
      for (const shot of plan.shots) {
        // Never select a low-quality dark/blurry scene.
        const overlapsBad = lowQualityRanges.some(
          (bad) =>
            shot.sourceStartSec < bad.endSec - 0.01 && shot.sourceEndSec > bad.startSec + 0.01,
        );
        expect(overlapsBad).toBe(false);

        // Always stay aligned inside a single real usable scene boundary.
        const fitsRealScene = usableScenes.some(
          (scene) =>
            shot.sourceStartSec >= scene.startSec - 0.001 &&
            shot.sourceEndSec <= scene.endSec + 0.001,
        );
        expect(fitsRealScene).toBe(true);
      }
    }
  });

  it('reports progress and honors AbortSignal in analyzeSourceVideo', async () => {
    const progress: number[] = [];
    const blob = new Blob(['mp4-fixture'], { type: 'video/mp4' });
    const result = await analyzeSourceVideo({
      sourceId: 'src_progress',
      file: blob,
      durationSec: 18,
      onAnalyzeProgress: (ratio) => progress.push(ratio),
    });

    expect(progress[0]).toBeGreaterThan(0);
    expect(progress.at(-1)).toBe(1);
    expect(result.scenes.length).toBeGreaterThanOrEqual(4);

    const aborted = new AbortController();
    aborted.abort();
    await expect(
      analyzeSourceVideo({
        sourceId: 'src_abort',
        file: blob,
        durationSec: 18,
        signal: aborted.signal,
      }),
    ).rejects.toBeInstanceOf(SourceAnalysisAbortedError);
  });
});
