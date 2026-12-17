import { describe, expect, it, vi } from 'vitest';

import {
  drawBottomKaraokeSubtitle,
  computeBottomSubtitleAnchorY,
} from '../../src/adapters/browserCanvasAdapter';
import {
  ProEditorCanvasAdapter,
  drawPlannedCaption,
} from '../../src/adapters/proEditorCanvasAdapter';
import { DEFAULT_OVERLAY_STYLE } from '../../src/domain/contracts';
import { createFixtureManifest } from '../../src/domain/fixtures';
import { validateBatchManifest } from '../../src/domain/validators';
import { buildUniqueEditPlans } from '../../src/services/smartEditPlanner';

function createRequest(source = new Blob(['fixture-mp4'], { type: 'video/mp4' })) {
  const raw = createFixtureManifest();
  const editPlans = buildUniqueEditPlans({
    sourceDurationSec: raw.source.durationSec,
    scripts: raw.scripts,
    seed: raw.config.seed,
  });
  const result = validateBatchManifest({ ...raw, editPlans });
  if (!result.ok) throw new Error(result.issues.map((issue) => issue.message).join('; '));
  return {
    jobId: 'job-pro-test',
    manifest: result.value,
    slot: result.value.scripts[0]!,
    segment: { startSec: 0, endSec: 6 },
    source,
    signal: new AbortController().signal,
    onProgress: (_ratio: number, _stage?: string) => {},
  };
}

describe('ProEditorCanvasAdapter', () => {
  it('reports rising per-shot progress and produces the planned duration in test fallback mode', async () => {
    const adapter = new ProEditorCanvasAdapter({ fallbackMode: 'always' });
    const request = createRequest();
    const progress: number[] = [];
    const stages: string[] = [];

    const result = await adapter.render({
      ...request,
      onProgress: (ratio, stage) => {
        progress.push(ratio);
        if (stage) stages.push(stage);
      },
    });

    expect(progress[0]).toBe(0.02);
    expect(progress.at(-1)).toBe(1);
    expect(progress.every((ratio, index) => index === 0 || ratio >= progress[index - 1]!)).toBe(
      true,
    );
    expect(stages.some((stage) => stage.includes('cảnh'))).toBe(true);
    expect(result.durationSec).toBe(request.slot.targetDurationSec);
    expect(result.blob.size).toBeGreaterThan(0);
  });

  it('honors AbortSignal cancellation while reporting progress', async () => {
    const adapter = new ProEditorCanvasAdapter({ fallbackMode: 'always' });
    const request = createRequest();
    const controller = new AbortController();

    await expect(
      adapter.render({
        ...request,
        signal: controller.signal,
        onProgress: (ratio) => {
          if (ratio >= 0.15) controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: 'RenderAbortedError' });
  });

  it('rejects source blobs that are not MP4', async () => {
    const adapter = new ProEditorCanvasAdapter({ fallbackMode: 'always' });
    await expect(
      adapter.render(createRequest(new Blob(['not-mp4'], { type: 'video/webm' }))),
    ).rejects.toThrow('chỉ chấp nhận video nguồn .mp4');
  });

  it('locks subtitles to bottomMarginPct with max 2 lines and karaoke word highlighting (TASK-012)', () => {
    const fillColors: string[] = [];
    const fillCalls: Array<{ text: string; x: number; y: number; fillStyle: string }> = [];
    const scaleCalls: Array<[number, number]> = [];
    const baselines: string[] = [];

    let currentFillStyle = '#ffffff';
    let currentBaseline = 'alphabetic';

    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      rect: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn((sx: number, sy: number) => scaleCalls.push([sx, sy])),
      measureText: vi.fn((text: string) => ({ width: text.length * 22 })),
      strokeText: vi.fn(),
      fillText: vi.fn((text: string, x: number, y: number) => {
        fillCalls.push({ text, x, y, fillStyle: currentFillStyle });
      }),
      get fillStyle() {
        return currentFillStyle;
      },
      set fillStyle(val: string) {
        currentFillStyle = val;
        fillColors.push(val);
      },
      get textBaseline() {
        return currentBaseline;
      },
      set textBaseline(val: string) {
        currentBaseline = val;
        baselines.push(val);
      },
      globalAlpha: 1,
      font: '',
      textAlign: 'center',
      lineWidth: 1,
      lineJoin: 'round',
      strokeStyle: '#000',
      shadowColor: '#000',
      shadowBlur: 0,
      shadowOffsetY: 0,
    } as unknown as CanvasRenderingContext2D;

    const width = 720;
    const height = 1280;

    // 1. Bottom margin = 8% (Sát đáy)
    const layout8 = drawPlannedCaption(
      mockCtx,
      {
        kind: 'body',
        text: 'Sản phẩm siêu bền giúp tiết kiệm rất nhiều thời gian mỗi ngày cho cả gia đình bạn luôn nhé',
        startSec: 2,
        endSec: 8,
        backdropStyle: 'solid-pill',
      },
      width,
      height,
      3.5,
      {
        ...DEFAULT_OVERLAY_STYLE,
        bottomMarginPct: 8,
        karaokeHighlight: true,
        highlightColor: '#FFE033',
      },
    );

    expect(layout8).not.toBeNull();
    expect(layout8!.anchorY).toBeCloseTo(computeBottomSubtitleAnchorY(height, 8), 3);
    expect(layout8!.anchorY).toBeCloseTo(height * 0.92, 3);
    expect(layout8!.textBaseline).toBe('bottom');
    expect(baselines).toContain('bottom');
    expect(layout8!.lines.length).toBeGreaterThanOrEqual(1);
    expect(layout8!.lines.length).toBeLessThanOrEqual(2);
    // Keep the center product area (y <= 55% height) completely unobstructed.
    expect(layout8!.topY).toBeGreaterThan(height * 0.65);
    // Karaoke highlight renders active word in highlightColor with 1.06x pop-in scale.
    expect(fillColors).toContain('#FFE033');
    expect(scaleCalls.some(([sx, sy]) => sx === 1.06 && sy === 1.06)).toBe(true);

    // 2. Bottom margin = 22% (Né Safe-Zone TikTok/Shopee)
    const layout22 = drawBottomKaraokeSubtitle(mockCtx, 'Ưu đãi giảm sâu hôm nay', width, height, {
      bottomMarginPct: 22,
      backdropStyle: 'outline-shadow',
      fontPx: 42,
      textColor: '#ffffff',
      highlightColor: '#FFE033',
      karaokeHighlight: true,
      backgroundOpacity: 0.6,
      alpha: 1,
      elapsedInCueSec: 0.9,
      cueDurationSec: 2.0,
    });

    expect(layout22.anchorY).toBeCloseTo(height * 0.78, 3);
    expect(layout22.lines.length).toBeLessThanOrEqual(2);
    expect(layout22.activeWordIndex).toBeGreaterThanOrEqual(0);
    expect(fillCalls.length).toBeGreaterThan(0);

    // 3. Hook only appears during the first 2.5s and clears afterwards.
    const hookAtEnd = drawPlannedCaption(
      mockCtx,
      {
        kind: 'hook',
        text: 'Đừng bỏ qua bí quyết này!',
        startSec: 0,
        endSec: 3,
        backdropStyle: 'solid-pill',
      },
      width,
      height,
      2.6,
      DEFAULT_OVERLAY_STYLE,
    );
    expect(hookAtEnd).toBeNull();
  });
});
