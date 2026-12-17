import { describe, expect, it, vi } from 'vitest';

import {
  drawBottomKaraokeSubtitle,
  computeBottomSubtitleAnchorY,
} from '../../src/adapters/browserCanvasAdapter';
import {
  ProEditorCanvasAdapter,
  computeWatermarkRect,
  drawCtaEndCard,
  drawPlannedCaption,
  drawTransition,
  drawWatermarkLogo,
} from '../../src/adapters/proEditorCanvasAdapter';
import {
  WEBCODECS_TURBO_ADAPTER_LABEL,
  WebCodecsTurboAdapter,
  isWebCodecsSupported,
} from '../../src/adapters/webCodecsAdapter';
import { DEFAULT_BRAND_KIT, DEFAULT_OVERLAY_STYLE } from '../../src/domain/contracts';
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

  it('renders whip-pan, zoom-blur, and light-leak transitions on canvas (TASK-013)', () => {
    const filters: string[] = [];
    const compositeOps: string[] = [];
    const linearGradients: number[] = [];
    const radialGradients: number[] = [];
    const drawImage = vi.fn();
    const fillRect = vi.fn();

    let currentFilter = 'none';
    let currentComposite = 'source-over';

    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      drawImage,
      fillRect,
      createLinearGradient: vi.fn(() => {
        linearGradients.push(1);
        return { addColorStop: vi.fn() };
      }),
      createRadialGradient: vi.fn(() => {
        radialGradients.push(1);
        return { addColorStop: vi.fn() };
      }),
      get filter() {
        return currentFilter;
      },
      set filter(val: string) {
        currentFilter = val;
        filters.push(val);
      },
      get globalCompositeOperation() {
        return currentComposite;
      },
      set globalCompositeOperation(val: string) {
        currentComposite = val;
        compositeOps.push(val);
      },
      globalAlpha: 1,
      fillStyle: '#000',
    } as unknown as CanvasRenderingContext2D;

    const prevCanvas = {} as HTMLCanvasElement;

    drawTransition(mockCtx, prevCanvas, 'whip-pan', 0.5, 720, 1280);
    expect(filters.some((f) => f.includes('blur('))).toBe(true);
    expect(drawImage.mock.calls.length).toBeGreaterThanOrEqual(3);

    filters.length = 0;
    drawTransition(mockCtx, prevCanvas, 'zoom-blur', 0.5, 720, 1280);
    expect(filters.some((f) => f.includes('blur('))).toBe(true);

    drawTransition(mockCtx, prevCanvas, 'light-leak', 0.5, 720, 1280);
    expect(compositeOps).toContain('screen');
    expect(linearGradients.length).toBeGreaterThan(0);
    expect(radialGradients.length).toBeGreaterThan(0);
    expect(fillRect).toHaveBeenCalled();
  });

  it('includes auto-ducking & fade-out BGM mastering metadata when bgmSource is provided (TASK-014)', async () => {
    const adapter = new ProEditorCanvasAdapter({ fallbackMode: 'always' });
    const raw = createFixtureManifest({
      config: {
        ...createFixtureManifest().config,
        bgmConfig: {
          enabled: true,
          fileName: 'upbeat.mp3',
          baseVolume: 0.35,
          duckedVolume: 0.12,
          fadeOutSec: 1.5,
        },
      },
    });
    const editPlans = buildUniqueEditPlans({
      sourceDurationSec: raw.source.durationSec,
      scripts: raw.scripts,
      seed: raw.config.seed,
    });
    const validated = validateBatchManifest({ ...raw, editPlans });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const result = await adapter.render({
      jobId: 'job-bgm-test',
      manifest: validated.value,
      slot: validated.value.scripts[0]!,
      segment: { startSec: 0, endSec: 6 },
      editPlan: validated.value.editPlans?.[0],
      source: new Blob(['fixture-mp4'], { type: 'video/mp4' }),
      bgmSource: new Blob(['fake-mp3-data'], { type: 'audio/mpeg' }),
      signal: new AbortController().signal,
      onProgress: () => {},
    });

    const text = await result.blob.text();
    const jsonStart = text.indexOf('{');
    const payload = JSON.parse(text.slice(jsonStart)) as {
      bgmEnabled: boolean;
      bgmSchedule: Array<{ timeSec: number; targetGain: number; mode: string }>;
    };
    expect(payload.bgmEnabled).toBe(true);
    expect(payload.bgmSchedule.length).toBeGreaterThanOrEqual(2);
    expect(payload.bgmSchedule.at(-1)?.targetGain).toBe(0);
  });

  it('places Safe-Zone-aware Watermark Logo and draws CTA End-Card on canvas (TASK-015)', () => {
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const fillText = vi.fn();
    const fill = vi.fn();
    const alphas: number[] = [];
    const fillStyles: string[] = [];

    let currentAlpha = 1;
    let currentFill = '#000';

    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      drawImage,
      fillRect,
      fillText,
      strokeText: vi.fn(),
      fill,
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      rect: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 18 })),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      get globalAlpha() {
        return currentAlpha;
      },
      set globalAlpha(val: number) {
        currentAlpha = val;
        alphas.push(val);
      },
      get fillStyle() {
        return currentFill;
      },
      set fillStyle(val: string) {
        currentFill = val;
        fillStyles.push(val);
      },
      font: '',
      textAlign: 'center',
      textBaseline: 'middle',
      lineWidth: 2,
      lineJoin: 'round',
      strokeStyle: '#000',
      shadowColor: '#000',
      shadowBlur: 0,
      shadowOffsetY: 0,
    } as unknown as CanvasRenderingContext2D;

    // 1. Safe-Zone 9:16 watermark placement (720x1280)
    const topRightRect = computeWatermarkRect({
      canvasWidth: 720,
      canvasHeight: 1280,
      logoWidth: 200,
      logoHeight: 100,
      position: 'top-right',
      scalePct: 14,
    });
    // Must stay below top 15% Safe-Zone (192px) and left of right 15% rail (612px)
    expect(topRightRect.y).toBeGreaterThanOrEqual(1280 * 0.15);
    expect(topRightRect.x + topRightRect.width).toBeLessThanOrEqual(720 * 0.85);

    const fakeLogo = { width: 200, height: 100 } as unknown as CanvasImageSource & {
      width: number;
      height: number;
    };
    const drawnRect = drawWatermarkLogo(mockCtx, fakeLogo, 720, 1280, {
      ...DEFAULT_BRAND_KIT,
      logoEnabled: true,
      logoPosition: 'bottom-left',
      logoOpacity: 0.75,
      logoScalePct: 14,
    });
    expect(drawnRect).not.toBeNull();
    expect(drawnRect!.y + drawnRect!.height).toBeLessThanOrEqual(1280 * 0.75);
    expect(alphas).toContain(0.75);
    expect(drawImage).toHaveBeenCalled();

    // 2. CTA End-Card drawing
    const endCardDrawn = drawCtaEndCard(
      mockCtx,
      720,
      1280,
      0.8,
      2.0,
      {
        ...DEFAULT_BRAND_KIT,
        endCardEnabled: true,
        endCardHeadline: 'Ưu đãi 50% hôm nay!',
        endCardSubtext: 'Bấm vào giỏ hàng bên dưới',
        endCardAccentColor: '#FA8C16',
      },
      fakeLogo,
    );
    expect(endCardDrawn).toBe(true);
    expect(fillStyles).toContain('#FA8C16');
    expect(fillText).toHaveBeenCalled();

    // Disabled End-Card does not draw
    expect(
      drawCtaEndCard(mockCtx, 720, 1280, 0.5, 2.0, { ...DEFAULT_BRAND_KIT, endCardEnabled: false }),
    ).toBe(false);
  });

  it('registers WebCodecsTurboAdapter and seamlessly falls back to ProEditorCanvasAdapter (TASK-016)', async () => {
    expect(typeof isWebCodecsSupported()).toBe('boolean');
    const turbo = new WebCodecsTurboAdapter({ fallbackMode: 'always', forceFallback: true });
    expect(turbo.capabilities.label).toBe(WEBCODECS_TURBO_ADAPTER_LABEL);
    expect(await turbo.isAvailable()).toBe(true);

    const req = createRequest();
    const res = await turbo.render(req);
    expect(res.durationSec).toBe(req.slot.targetDurationSec);
    expect(res.blob.size).toBeGreaterThan(0);

    const aborted = new AbortController();
    aborted.abort();
    await expect(turbo.render({ ...req, signal: aborted.signal })).rejects.toMatchObject({
      name: 'RenderAbortedError',
    });
  });
});
