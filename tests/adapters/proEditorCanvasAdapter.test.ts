import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  balanceSubtitleLines,
  buildWordTimedSubtitleGroups,
  computeBottomSubtitleAnchorY,
  drawBottomKaraokeSubtitle,
  drawWordTimedKaraokeSubtitle,
  findActiveTimedSubtitleGroup,
  pickRecorderMimeType,
} from '../../src/adapters/browserCanvasAdapter';
import {
  PRE_SEEK_LOOKAHEAD_SEC,
  ProEditorCanvasAdapter,
  computeWatermarkRect,
  drawCtaEndCard,
  drawPlannedCaption,
  drawTransition,
  drawWatermarkLogo,
  easeInOutCubic,
  ensureVideoPlaybackProgress,
  isVideoFrameReady,
  normalizeShotsToDuration,
  resolveUniqueShotSourceIds,
  switchActiveSourceAudio,
} from '../../src/adapters/proEditorCanvasAdapter';
import {
  WEBCODECS_TURBO_ADAPTER_LABEL,
  WebCodecsTurboAdapter,
  isWebCodecsSupported,
} from '../../src/adapters/webCodecsAdapter';
import {
  DEFAULT_BRAND_KIT,
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_VOICE_CONFIG,
} from '../../src/domain/contracts';
import { createFixtureManifest } from '../../src/domain/fixtures';
import { validateBatchManifest } from '../../src/domain/validators';
import { createMasteringAudioGraph } from '../../src/services/audioMasteringService';
import { buildUniqueEditPlans } from '../../src/services/smartEditPlanner';

afterEach(() => {
  vi.unstubAllGlobals();
});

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

    const topRightRect = computeWatermarkRect({
      canvasWidth: 720,
      canvasHeight: 1280,
      logoWidth: 200,
      logoHeight: 100,
      position: 'top-right',
      scalePct: 14,
    });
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

  it('renders multi-source MP4 plans, gates active audio without overlap, and validates multi-source blobs (TASK-017)', async () => {
    const adapter = new ProEditorCanvasAdapter({ fallbackMode: 'always' });
    const baseManifest = createFixtureManifest();
    const sourceAssets = [
      { ...baseManifest.source, id: 'src_1', fileName: 'clip-1.mp4', durationSec: 18 },
      { ...baseManifest.source, id: 'src_2', fileName: 'clip-2.mp4', durationSec: 22 },
      { ...baseManifest.source, id: 'src_3', fileName: 'clip-3.mp4', durationSec: 20 },
    ];
    const scripts = baseManifest.scripts.map((slot) => ({ ...slot, targetDurationSec: 12 }));
    const editPlans = buildUniqueEditPlans({
      sourceDurationSec: 18,
      scripts,
      seed: 2026,
      sourceAssets,
      multiSourceStrategy: 'cross-mix-all',
    });

    const validated = validateBatchManifest({
      ...baseManifest,
      source: sourceAssets[0]!,
      sourceAssets,
      scripts,
      editPlans,
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const plan0 = validated.value.editPlans![0]!;
    const uniqueIds = resolveUniqueShotSourceIds(plan0, sourceAssets[0]!.id);
    expect(uniqueIds.length).toBeGreaterThanOrEqual(2);

    // Verify multi-source audio isolation: only the active shot's source has non-zero gain.
    const gainMap = new Map<string, { gain: { value: number } }>([
      ['src_1', { gain: { value: 0.8 } }],
      ['src_2', { gain: { value: 0.8 } }],
      ['src_3', { gain: { value: 0.8 } }],
    ]);
    switchActiveSourceAudio(gainMap, 'src_2', 0.65);
    expect(gainMap.get('src_1')!.gain.value).toBe(0);
    expect(gainMap.get('src_2')!.gain.value).toBe(0.65);
    expect(gainMap.get('src_3')!.gain.value).toBe(0);

    // Render multi-source plan via both ProEditorCanvasAdapter and WebCodecsTurboAdapter.
    const sourceBlobsById = {
      src_1: new Blob(['mp4-1'], { type: 'video/mp4' }),
      src_2: new Blob(['mp4-2'], { type: 'video/mp4' }),
      src_3: new Blob(['mp4-3'], { type: 'video/mp4' }),
    };
    const renderResult = await adapter.render({
      jobId: 'job-multi-src',
      manifest: validated.value,
      slot: validated.value.scripts[0]!,
      segment: { startSec: 0, endSec: 6 },
      editPlan: plan0,
      source: sourceBlobsById.src_1,
      sourceBlobsById,
      signal: new AbortController().signal,
      onProgress: () => {},
    });

    expect(renderResult.durationSec).toBe(12);
    const descriptorText = await renderResult.blob.text();
    const payload = JSON.parse(descriptorText.slice(descriptorText.indexOf('{'))) as {
      usedSourceAssetIds: string[];
      multiSourceCount: number;
    };
    expect(payload.multiSourceCount).toBeGreaterThanOrEqual(2);
    expect(payload.usedSourceAssetIds).toEqual(uniqueIds);

    // Rejects any non-MP4 Blob inside sourceBlobsById.
    await expect(
      adapter.render({
        jobId: 'job-bad-multi',
        manifest: validated.value,
        slot: validated.value.scripts[0]!,
        segment: { startSec: 0, endSec: 6 },
        editPlan: plan0,
        source: sourceBlobsById.src_1,
        sourceBlobsById: {
          ...sourceBlobsById,
          src_2: new Blob(['not-mp4'], { type: 'video/webm' }),
        },
        signal: new AbortController().signal,
        onProgress: () => {},
      }),
    ).rejects.toThrow('video/mp4');
  });

  describe('Audio mixing, MediaRecorder combined stream & Opus codec guarantees', () => {
    it('1) passes both video and audio tracks to MediaRecorder, resumes suspended AudioContext, and starts TTS after MediaRecorder.start()', async () => {
      const callOrder: string[] = [];
      const createdStreams: Array<{
        tracks: Array<{ kind: string; stop: ReturnType<typeof vi.fn> }>;
      }> = [];
      let recordedMimeType = '';
      let recordedStream: {
        getVideoTracks: () => unknown[];
        getAudioTracks: () => unknown[];
      } | null = null;
      let ttsStartAtSec: number | null = null;
      let audioCtxResumeSpy = vi.fn<() => Promise<void>>(async () => {});
      let createdAudioDest: { stream: { getAudioTracks: () => unknown[] } } | null = null;
      const compressorConnectSpy = vi.fn();

      const mockVideoTrack = { kind: 'video', stop: vi.fn() };
      const mockAudioTrack = { kind: 'audio', stop: vi.fn() };

      class MockMediaStream {
        readonly tracks: Array<{ kind: string; stop: ReturnType<typeof vi.fn> }>;
        constructor(tracks: Array<{ kind: string; stop: ReturnType<typeof vi.fn> }> = []) {
          this.tracks = [...tracks];
          createdStreams.push(this);
        }
        getTracks() {
          return this.tracks;
        }
        getVideoTracks() {
          return this.tracks.filter((t) => t.kind === 'video');
        }
        getAudioTracks() {
          return this.tracks.filter((t) => t.kind === 'audio');
        }
      }

      class MockMediaRecorder {
        static isTypeSupported = vi.fn(
          (mime: string) =>
            mime === 'video/webm;codecs=vp9,opus' ||
            mime === 'video/webm;codecs=vp8,opus' ||
            mime === 'video/webm',
        );
        state: 'inactive' | 'recording' = 'inactive';
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: (() => void) | null = null;

        constructor(
          stream: { getVideoTracks: () => unknown[]; getAudioTracks: () => unknown[] },
          options: { mimeType: string },
        ) {
          recordedStream = stream;
          recordedMimeType = options.mimeType;
        }

        start() {
          this.state = 'recording';
          callOrder.push('mediaRecorder.start');
        }

        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({
            data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }),
          });
          this.onstop?.();
        }
      }

      class MockAudioContext {
        state: 'suspended' | 'running' = 'suspended';
        currentTime = 1.25;
        destination = { kind: 'speaker-destination' };
        resume = vi.fn(async () => {
          callOrder.push('audioCtx.resume');
          this.state = 'running';
        });
        close = vi.fn(async () => undefined);
        decodeAudioData = vi.fn(async () => ({ duration: 3.5 }) as AudioBuffer);
        createMediaStreamDestination = vi.fn(() => {
          createdAudioDest = {
            stream: { getAudioTracks: () => [mockAudioTrack] },
          };
          return createdAudioDest;
        });
        createDynamicsCompressor = vi.fn(() => ({
          threshold: { value: 0 },
          knee: { value: 0 },
          ratio: { value: 0 },
          attack: { value: 0 },
          release: { value: 0 },
          connect: compressorConnectSpy,
        }));
        createGain = vi.fn(() => ({
          gain: {
            value: 1,
            setValueAtTime: vi.fn(),
            linearRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
        }));
        createMediaElementSource = vi.fn(() => ({
          connect: vi.fn(),
        }));
        createBufferSource = vi.fn(() => ({
          buffer: null as AudioBuffer | null,
          playbackRate: { value: 1 },
          connect: vi.fn(),
          start: vi.fn((when = 0) => {
            callOrder.push('ttsSource.start');
            ttsStartAtSec = when;
          }),
          stop: vi.fn(),
        }));

        constructor() {
          audioCtxResumeSpy = this.resume;
        }
      }

      const makeMockCanvas = () => {
        const mockCtx = {
          fillStyle: '#000',
          filter: 'none',
          globalAlpha: 1,
          font: '',
          textAlign: 'center',
          textBaseline: 'bottom',
          lineWidth: 1,
          lineJoin: 'round',
          strokeStyle: '#000',
          shadowColor: '#000',
          shadowBlur: 0,
          shadowOffsetY: 0,
          fillRect: vi.fn(),
          drawImage: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          rect: vi.fn(),
          fill: vi.fn(),
          translate: vi.fn(),
          scale: vi.fn(),
          measureText: vi.fn(() => ({ width: 100 })),
          strokeText: vi.fn(),
          fillText: vi.fn(),
          createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
          createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        };
        return {
          width: 0,
          height: 0,
          getContext: vi.fn(() => mockCtx),
          captureStream: vi.fn(() => new MockMediaStream([mockVideoTrack])),
        };
      };

      const makeMockVideo = () => {
        const listeners = new Map<string, Set<() => void>>();
        let currentTimeVal = 0;
        const vid = {
          preload: 'auto',
          playsInline: true,
          muted: true,
          playbackRate: 1,
          videoWidth: 1280,
          videoHeight: 720,
          addEventListener: vi.fn((evt: string, fn: () => void) => {
            (listeners.get(evt) ?? listeners.set(evt, new Set()).get(evt)!).add(fn);
          }),
          removeEventListener: vi.fn((evt: string, fn: () => void) => {
            listeners.get(evt)?.delete(fn);
          }),
          set src(_value: string) {
            queueMicrotask(() => {
              listeners.get('loadeddata')?.forEach((fn) => fn());
            });
          },
          get currentTime() {
            return currentTimeVal;
          },
          set currentTime(val: number) {
            currentTimeVal = val;
            queueMicrotask(() => {
              listeners.get('seeked')?.forEach((fn) => fn());
            });
          },
          play: vi.fn(async () => undefined),
          pause: vi.fn(),
          removeAttribute: vi.fn(),
          load: vi.fn(),
        };
        return vid;
      };

      class MockHtmlCanvasElement {}
      (MockHtmlCanvasElement.prototype as unknown as { captureStream: () => void }).captureStream =
        vi.fn();

      vi.stubGlobal('window', globalThis);
      vi.stubGlobal('HTMLCanvasElement', MockHtmlCanvasElement);
      vi.stubGlobal('MediaStream', MockMediaStream);
      vi.stubGlobal('MediaRecorder', MockMediaRecorder);
      vi.stubGlobal('AudioContext', MockAudioContext);
      vi.stubGlobal('document', {
        createElement: vi.fn((tag: string) =>
          tag === 'video' ? makeMockVideo() : makeMockCanvas(),
        ),
      });
      vi.stubGlobal('URL', {
        createObjectURL: vi.fn(() => 'blob:mock-mp4'),
        revokeObjectURL: vi.fn(),
      });

      let mockNow = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow);
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        mockNow += 10_000; // advance past shot duration in 1 frame
        queueMicrotask(() => cb(mockNow));
        return 1;
      });
      vi.stubGlobal('cancelAnimationFrame', vi.fn());

      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const ttsFetch = vi.fn<typeof fetch>(
        async () =>
          new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
      );

      const base = createFixtureManifest({
        config: {
          ...createFixtureManifest().config,
          outputFormat: 'webm',
          voiceConfig: {
            ...DEFAULT_VOICE_CONFIG,
            enabled: true,
            providerMode: 'local-free',
            localBaseUrl: 'http://127.0.0.1:5050/v1',
          },
        },
      });
      const editPlans = buildUniqueEditPlans({
        sourceDurationSec: base.source.durationSec,
        scripts: base.scripts,
        seed: base.config.seed,
      });
      const validated = validateBatchManifest({ ...base, editPlans });
      expect(validated.ok).toBe(true);
      if (!validated.ok) return;

      const adapter = new ProEditorCanvasAdapter({
        fallbackMode: 'never',
        ttsFallbackMode: 'never',
        fetchImpl: ttsFetch,
      });

      const result = await adapter.render({
        jobId: 'job-audio-mux-check',
        manifest: validated.value,
        slot: validated.value.scripts[0]!,
        segment: { startSec: 0, endSec: 6 },
        editPlan: validated.value.editPlans?.[0],
        source: new Blob(['fixture-mp4'], { type: 'video/mp4' }),
        signal: new AbortController().signal,
        onProgress: () => {},
      });

      expect(result.blob.size).toBeGreaterThan(0);
      // MediaRecorder received combinedStream with BOTH video track AND audio track
      expect(recordedStream).not.toBeNull();
      expect(recordedStream!.getVideoTracks()).toHaveLength(1);
      expect(recordedStream!.getAudioTracks()).toHaveLength(1);
      // Master compressor connected directly to MediaStreamAudioDestinationNode
      expect(compressorConnectSpy).toHaveBeenCalledWith(createdAudioDest);
      // Opus audio-video codec selected
      expect(recordedMimeType).toBe('video/webm;codecs=vp9,opus');
      // AudioContext.resume() called when suspended
      expect(audioCtxResumeSpy).toHaveBeenCalled();
      // MediaRecorder started BEFORE TTS AudioBufferSourceNode started (+0.05s offset)
      expect(callOrder.indexOf('audioCtx.resume')).toBeLessThan(
        callOrder.indexOf('mediaRecorder.start'),
      );
      expect(callOrder.indexOf('mediaRecorder.start')).toBeLessThan(
        callOrder.indexOf('ttsSource.start'),
      );
      expect(ttsStartAtSec).toBeCloseTo(1.3, 3);
      expect(createdStreams.length).toBeGreaterThanOrEqual(2);
    });

    it('2) prefers audio-capable codecs (vp9,opus -> vp8,opus -> webm) and avoids video-only avc1 when hasAudio is true', () => {
      class MockCanvas {}
      (MockCanvas.prototype as unknown as { captureStream: () => void }).captureStream = vi.fn();
      vi.stubGlobal('window', globalThis);
      vi.stubGlobal('HTMLCanvasElement', MockCanvas);

      // WebM prioritizes vp9,opus first
      vi.stubGlobal('MediaRecorder', {
        isTypeSupported: vi.fn(
          (mime: string) => mime === 'video/webm;codecs=vp9,opus' || mime === 'video/webm',
        ),
      });
      expect(pickRecorderMimeType('webm', { hasAudio: true })).toBe('video/webm;codecs=vp9,opus');

      // Falls back to vp8,opus when vp9,opus is unavailable
      vi.stubGlobal('MediaRecorder', {
        isTypeSupported: vi.fn(
          (mime: string) => mime === 'video/webm;codecs=vp8,opus' || mime === 'video/webm',
        ),
      });
      expect(pickRecorderMimeType('webm', { hasAudio: true })).toBe('video/webm;codecs=vp8,opus');

      // For MP4 with audio, skips video-only `video/mp4;codecs=avc1` and picks audio-capable `vp9,opus`
      vi.stubGlobal('MediaRecorder', {
        isTypeSupported: vi.fn(
          (mime: string) =>
            mime === 'video/mp4;codecs=avc1' || mime === 'video/webm;codecs=vp9,opus',
        ),
      });
      expect(pickRecorderMimeType('mp4', { hasAudio: true })).toBe('video/webm;codecs=vp9,opus');
    });

    it('3) keeps AI TTS voiceover gain >= 1.0 untouched when switchActiveSourceAudio switches between multiple source videos', () => {
      const compressor = {
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect: vi.fn(),
      };
      const makeGain = () => ({
        gain: { value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      });
      const mockAudioCtx = {
        currentTime: 0,
        createDynamicsCompressor: vi.fn(() => compressor),
        createGain: vi.fn(makeGain),
        createBufferSource: vi.fn(() => ({
          buffer: null as AudioBuffer | null,
          playbackRate: { value: 1 },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        })),
      } as unknown as AudioContext;

      const sourceMixBus = makeGain() as unknown as AudioNode;
      const audioDest = {} as AudioNode;
      const graph = createMasteringAudioGraph({
        audioContext: mockAudioCtx,
        destination: audioDest,
        targetDurationSec: 8,
        sourceAudioNode: sourceMixBus,
        sourceVolume: 1,
        ttsBuffer: { duration: 4 } as AudioBuffer,
        ttsPlaybackRate: 1,
      });

      expect(graph.ttsGain).not.toBeNull();
      expect(graph.ttsGain!.gain.value).toBeGreaterThanOrEqual(1);

      // Multi-source video gain map only controls source <video> nodes, never ttsGain
      const sourceGains = new Map<string, { gain: { value: number } }>([
        ['src_1', { gain: { value: 0.15 } }],
        ['src_2', { gain: { value: 0 } }],
      ]);

      switchActiveSourceAudio(sourceGains, 'src_2', 0.15);
      expect(sourceGains.get('src_1')!.gain.value).toBe(0);
      expect(sourceGains.get('src_2')!.gain.value).toBe(0.15);
      expect(graph.ttsGain!.gain.value).toBe(1);

      // Even muting source video completely (0%) leaves TTS voiceover at 100%
      switchActiveSourceAudio(sourceGains, 'src_1', 0);
      expect(sourceGains.get('src_1')!.gain.value).toBe(0);
      expect(sourceGains.get('src_2')!.gain.value).toBe(0);
      expect(graph.ttsGain!.gain.value).toBe(1);
    });

    it('4) pre-seeks next shot in background on dual video deck without stalling or breaking TTS/BGM audio (TASK-020)', async () => {
      expect(PRE_SEEK_LOOKAHEAD_SEC).toBe(0.9);
      expect(easeInOutCubic(0)).toBe(0);
      expect(easeInOutCubic(0.5)).toBeCloseTo(0.5, 4);
      expect(easeInOutCubic(1)).toBe(1);
      expect(
        isVideoFrameReady({ videoWidth: 1280, videoHeight: 720, seeking: true, readyState: 4 }),
      ).toBe(false);
      expect(
        isVideoFrameReady({ videoWidth: 1280, videoHeight: 720, seeking: false, readyState: 1 }),
      ).toBe(false);
      expect(
        isVideoFrameReady({ videoWidth: 1280, videoHeight: 720, seeking: false, readyState: 3 }),
      ).toBe(true);

      const createdVideos: Array<{ seekHistory: number[]; play: ReturnType<typeof vi.fn> }> = [];
      let recordedStream: {
        getVideoTracks: () => unknown[];
        getAudioTracks: () => unknown[];
      } | null = null;
      const mockVideoTrack = { kind: 'video', stop: vi.fn() };
      const mockAudioTrack = { kind: 'audio', stop: vi.fn() };

      class MockMediaStream {
        readonly tracks: Array<{ kind: string; stop: ReturnType<typeof vi.fn> }>;
        constructor(tracks: Array<{ kind: string; stop: ReturnType<typeof vi.fn> }> = []) {
          this.tracks = [...tracks];
        }
        getTracks() {
          return this.tracks;
        }
        getVideoTracks() {
          return this.tracks.filter((t) => t.kind === 'video');
        }
        getAudioTracks() {
          return this.tracks.filter((t) => t.kind === 'audio');
        }
      }

      class MockMediaRecorder {
        static isTypeSupported = vi.fn((mime: string) => mime === 'video/webm;codecs=vp9,opus');
        state: 'inactive' | 'recording' = 'inactive';
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(stream: { getVideoTracks: () => unknown[]; getAudioTracks: () => unknown[] }) {
          recordedStream = stream;
        }
        start() {
          this.state = 'recording';
        }
        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({
            data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }),
          });
          this.onstop?.();
        }
      }

      class MockAudioContext {
        state: 'suspended' | 'running' = 'running';
        currentTime = 0;
        resume = vi.fn(async () => {});
        close = vi.fn(async () => {});
        decodeAudioData = vi.fn(async () => ({ duration: 5 }) as AudioBuffer);
        createMediaStreamDestination = vi.fn(() => ({
          stream: { getAudioTracks: () => [mockAudioTrack] },
        }));
        createDynamicsCompressor = vi.fn(() => ({
          threshold: { value: 0 },
          knee: { value: 0 },
          ratio: { value: 0 },
          attack: { value: 0 },
          release: { value: 0 },
          connect: vi.fn(),
        }));
        createGain = vi.fn(() => ({
          gain: { value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
        }));
        createMediaElementSource = vi.fn(() => ({ connect: vi.fn() }));
        createBufferSource = vi.fn(() => ({
          buffer: null as AudioBuffer | null,
          playbackRate: { value: 1 },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        }));
      }

      const makeMockCanvas = () => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({
          fillStyle: '#000',
          filter: 'none',
          globalAlpha: 1,
          font: '',
          textAlign: 'center',
          textBaseline: 'bottom',
          lineWidth: 1,
          lineJoin: 'round',
          strokeStyle: '#000',
          shadowColor: '#000',
          shadowBlur: 0,
          shadowOffsetY: 0,
          clearRect: vi.fn(),
          fillRect: vi.fn(),
          drawImage: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          rect: vi.fn(),
          fill: vi.fn(),
          translate: vi.fn(),
          scale: vi.fn(),
          measureText: vi.fn(() => ({ width: 90 })),
          strokeText: vi.fn(),
          fillText: vi.fn(),
          createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
          createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        })),
        captureStream: vi.fn(() => new MockMediaStream([mockVideoTrack])),
      });

      const makeMockVideo = () => {
        const listeners = new Map<string, Set<() => void>>();
        let currentTimeVal = 0;
        const seekHistory: number[] = [];
        const play = vi.fn(async () => {});
        createdVideos.push({ seekHistory, play });
        return {
          preload: 'auto',
          playsInline: true,
          muted: true,
          seeking: false,
          readyState: 4,
          playbackRate: 1,
          videoWidth: 1280,
          videoHeight: 720,
          addEventListener: vi.fn((evt: string, fn: () => void) => {
            (listeners.get(evt) ?? listeners.set(evt, new Set()).get(evt)!).add(fn);
          }),
          removeEventListener: vi.fn((evt: string, fn: () => void) => {
            listeners.get(evt)?.delete(fn);
          }),
          set src(_val: string) {
            queueMicrotask(() => listeners.get('loadeddata')?.forEach((fn) => fn()));
          },
          get currentTime() {
            return currentTimeVal;
          },
          set currentTime(val: number) {
            currentTimeVal = val;
            seekHistory.push(val);
            queueMicrotask(() => listeners.get('seeked')?.forEach((fn) => fn()));
          },
          play,
          pause: vi.fn(),
          removeAttribute: vi.fn(),
          load: vi.fn(),
        };
      };

      class MockHtmlCanvasElement {}
      (MockHtmlCanvasElement.prototype as unknown as { captureStream: () => void }).captureStream =
        vi.fn();

      vi.stubGlobal('window', globalThis);
      vi.stubGlobal('HTMLCanvasElement', MockHtmlCanvasElement);
      vi.stubGlobal('MediaStream', MockMediaStream);
      vi.stubGlobal('MediaRecorder', MockMediaRecorder);
      vi.stubGlobal('AudioContext', MockAudioContext);
      vi.stubGlobal('document', {
        createElement: vi.fn((tag: string) =>
          tag === 'video' ? makeMockVideo() : makeMockCanvas(),
        ),
      });
      vi.stubGlobal('URL', {
        createObjectURL: vi.fn(() => 'blob:mock-mp4'),
        revokeObjectURL: vi.fn(),
      });

      // Advance in 500ms increments so shot #1 hits the <= 0.9s pre-seek lookahead window before finishing.
      let mockNow = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow);
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        mockNow += 500;
        queueMicrotask(() => cb(mockNow));
        return 1;
      });
      vi.stubGlobal('cancelAnimationFrame', vi.fn());

      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const ttsFetch = vi.fn<typeof fetch>(
        async () =>
          new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
      );

      const base = createFixtureManifest({
        config: {
          ...createFixtureManifest().config,
          voiceConfig: {
            ...DEFAULT_VOICE_CONFIG,
            enabled: true,
            providerMode: 'local-free',
            localBaseUrl: 'http://127.0.0.1:5050/v1',
          },
        },
      });
      const editPlans = buildUniqueEditPlans({
        sourceDurationSec: base.source.durationSec,
        scripts: base.scripts,
        seed: base.config.seed,
      });
      const validated = validateBatchManifest({ ...base, editPlans });
      expect(validated.ok).toBe(true);
      if (!validated.ok) return;

      const plan0 = validated.value.editPlans![0]!;
      expect(plan0.shots.length).toBeGreaterThanOrEqual(2);

      const adapter = new ProEditorCanvasAdapter({
        fallbackMode: 'never',
        ttsFallbackMode: 'never',
        fetchImpl: ttsFetch,
      });

      const res = await adapter.render({
        jobId: 'job-preseek-test',
        manifest: validated.value,
        slot: validated.value.scripts[0]!,
        segment: { startSec: 0, endSec: 6 },
        editPlan: plan0,
        source: new Blob(['fixture-mp4'], { type: 'video/mp4' }),
        signal: new AbortController().signal,
        onProgress: () => {},
      });

      expect(res.blob.size).toBeGreaterThan(0);
      // Dual-deck created 2 <video> channels for the single MP4 so shot #2 pre-seeks on channel #2
      expect(createdVideos).toHaveLength(2);
      expect(createdVideos[1]!.seekHistory).toContain(plan0.shots[1]!.sourceStartSec);
      // Audio track remains attached alongside video track
      expect(recordedStream!.getVideoTracks()).toHaveLength(1);
      expect(recordedStream!.getAudioTracks()).toHaveLength(1);
    });

    it('4) pre-seeks next shot in background on dual video deck without stalling or breaking TTS/BGM audio (TASK-020)', async () => {
      expect(PRE_SEEK_LOOKAHEAD_SEC).toBe(0.9);
      expect(easeInOutCubic(0)).toBe(0);
      expect(easeInOutCubic(0.5)).toBeCloseTo(0.5, 4);
      expect(easeInOutCubic(1)).toBe(1);
      expect(
        isVideoFrameReady({ videoWidth: 1280, videoHeight: 720, seeking: true, readyState: 4 }),
      ).toBe(false);
      expect(
        isVideoFrameReady({ videoWidth: 1280, videoHeight: 720, seeking: false, readyState: 1 }),
      ).toBe(false);
      expect(
        isVideoFrameReady({ videoWidth: 1280, videoHeight: 720, seeking: false, readyState: 3 }),
      ).toBe(true);

      const createdVideos: Array<{ seekHistory: number[]; play: ReturnType<typeof vi.fn> }> = [];
      let recordedStream: {
        getVideoTracks: () => unknown[];
        getAudioTracks: () => unknown[];
      } | null = null;
      const mockVideoTrack = { kind: 'video', stop: vi.fn() };
      const mockAudioTrack = { kind: 'audio', stop: vi.fn() };

      class MockMediaStream {
        readonly tracks: Array<{ kind: string; stop: ReturnType<typeof vi.fn> }>;
        constructor(tracks: Array<{ kind: string; stop: ReturnType<typeof vi.fn> }> = []) {
          this.tracks = [...tracks];
        }
        getTracks() {
          return this.tracks;
        }
        getVideoTracks() {
          return this.tracks.filter((t) => t.kind === 'video');
        }
        getAudioTracks() {
          return this.tracks.filter((t) => t.kind === 'audio');
        }
      }

      class MockMediaRecorder {
        static isTypeSupported = vi.fn((mime: string) => mime === 'video/webm;codecs=vp9,opus');
        state: 'inactive' | 'recording' = 'inactive';
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(stream: { getVideoTracks: () => unknown[]; getAudioTracks: () => unknown[] }) {
          recordedStream = stream;
        }
        start() {
          this.state = 'recording';
        }
        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({
            data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }),
          });
          this.onstop?.();
        }
      }

      class MockAudioContext {
        state: 'suspended' | 'running' = 'running';
        currentTime = 0;
        resume = vi.fn(async () => {});
        close = vi.fn(async () => {});
        decodeAudioData = vi.fn(async () => ({ duration: 5 }) as AudioBuffer);
        createMediaStreamDestination = vi.fn(() => ({
          stream: { getAudioTracks: () => [mockAudioTrack] },
        }));
        createDynamicsCompressor = vi.fn(() => ({
          threshold: { value: 0 },
          knee: { value: 0 },
          ratio: { value: 0 },
          attack: { value: 0 },
          release: { value: 0 },
          connect: vi.fn(),
        }));
        createGain = vi.fn(() => ({
          gain: { value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
        }));
        createMediaElementSource = vi.fn(() => ({ connect: vi.fn() }));
        createBufferSource = vi.fn(() => ({
          buffer: null as AudioBuffer | null,
          playbackRate: { value: 1 },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        }));
      }

      const makeMockCanvas = () => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({
          fillStyle: '#000',
          filter: 'none',
          globalAlpha: 1,
          font: '',
          textAlign: 'center',
          textBaseline: 'bottom',
          lineWidth: 1,
          lineJoin: 'round',
          strokeStyle: '#000',
          shadowColor: '#000',
          shadowBlur: 0,
          shadowOffsetY: 0,
          clearRect: vi.fn(),
          fillRect: vi.fn(),
          drawImage: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          rect: vi.fn(),
          fill: vi.fn(),
          translate: vi.fn(),
          scale: vi.fn(),
          measureText: vi.fn(() => ({ width: 90 })),
          strokeText: vi.fn(),
          fillText: vi.fn(),
          createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
          createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        })),
        captureStream: vi.fn(() => new MockMediaStream([mockVideoTrack])),
      });

      const makeMockVideo = () => {
        const listeners = new Map<string, Set<() => void>>();
        let currentTimeVal = 0;
        const seekHistory: number[] = [];
        const play = vi.fn(async () => {});
        createdVideos.push({ seekHistory, play });
        return {
          preload: 'auto',
          playsInline: true,
          muted: true,
          seeking: false,
          readyState: 4,
          playbackRate: 1,
          videoWidth: 1280,
          videoHeight: 720,
          addEventListener: vi.fn((evt: string, fn: () => void) => {
            (listeners.get(evt) ?? listeners.set(evt, new Set()).get(evt)!).add(fn);
          }),
          removeEventListener: vi.fn((evt: string, fn: () => void) => {
            listeners.get(evt)?.delete(fn);
          }),
          set src(_val: string) {
            queueMicrotask(() => listeners.get('loadeddata')?.forEach((fn) => fn()));
          },
          get currentTime() {
            return currentTimeVal;
          },
          set currentTime(val: number) {
            currentTimeVal = val;
            seekHistory.push(val);
            queueMicrotask(() => listeners.get('seeked')?.forEach((fn) => fn()));
          },
          play,
          pause: vi.fn(),
          removeAttribute: vi.fn(),
          load: vi.fn(),
        };
      };

      class MockHtmlCanvasElement {}
      (MockHtmlCanvasElement.prototype as unknown as { captureStream: () => void }).captureStream =
        vi.fn();

      vi.stubGlobal('window', globalThis);
      vi.stubGlobal('HTMLCanvasElement', MockHtmlCanvasElement);
      vi.stubGlobal('MediaStream', MockMediaStream);
      vi.stubGlobal('MediaRecorder', MockMediaRecorder);
      vi.stubGlobal('AudioContext', MockAudioContext);
      vi.stubGlobal('document', {
        createElement: vi.fn((tag: string) =>
          tag === 'video' ? makeMockVideo() : makeMockCanvas(),
        ),
      });
      vi.stubGlobal('URL', {
        createObjectURL: vi.fn(() => 'blob:mock-mp4'),
        revokeObjectURL: vi.fn(),
      });

      // Advance in 500ms increments so shot #1 hits the <= 0.9s pre-seek lookahead window before finishing.
      let mockNow = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow);
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        mockNow += 500;
        queueMicrotask(() => cb(mockNow));
        return 1;
      });
      vi.stubGlobal('cancelAnimationFrame', vi.fn());

      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const ttsFetch = vi.fn<typeof fetch>(
        async () =>
          new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
      );

      const base = createFixtureManifest({
        config: {
          ...createFixtureManifest().config,
          voiceConfig: {
            ...DEFAULT_VOICE_CONFIG,
            enabled: true,
            providerMode: 'local-free',
            localBaseUrl: 'http://127.0.0.1:5050/v1',
          },
        },
      });
      const editPlans = buildUniqueEditPlans({
        sourceDurationSec: base.source.durationSec,
        scripts: base.scripts,
        seed: base.config.seed,
      });
      const validated = validateBatchManifest({ ...base, editPlans });
      expect(validated.ok).toBe(true);
      if (!validated.ok) return;

      const plan0 = validated.value.editPlans![0]!;
      expect(plan0.shots.length).toBeGreaterThanOrEqual(2);

      const adapter = new ProEditorCanvasAdapter({
        fallbackMode: 'never',
        ttsFallbackMode: 'never',
        fetchImpl: ttsFetch,
      });

      const res = await adapter.render({
        jobId: 'job-preseek-test',
        manifest: validated.value,
        slot: validated.value.scripts[0]!,
        segment: { startSec: 0, endSec: 6 },
        editPlan: plan0,
        source: new Blob(['fixture-mp4'], { type: 'video/mp4' }),
        signal: new AbortController().signal,
        onProgress: () => {},
      });

      expect(res.blob.size).toBeGreaterThan(0);
      // Dual-deck created 2 <video> channels for the single MP4 so shot #2 pre-seeks on channel #2
      expect(createdVideos).toHaveLength(2);
      expect(createdVideos[1]!.seekHistory).toContain(plan0.shots[1]!.sourceStartSec);
      // Audio track remains attached alongside video track
      expect(recordedStream!.getVideoTracks()).toHaveLength(1);
      expect(recordedStream!.getAudioTracks()).toHaveLength(1);
    });
  });

  describe('TASK-021: Balanced Line Wrapping, Precision Word-Timed Karaoke & Broadcast Hook Layout', () => {
    it('never drops a single orphan word onto line 2 when wrapping 4–7 word Vietnamese subtitles', () => {
      const mockCtx = {
        measureText: vi.fn((text: string) => ({ width: text.length * 20 })),
      } as unknown as CanvasRenderingContext2D;

      // Phrase that greedy wrapping would split into 5 words + orphan "ôm"
      const lines1 = balanceSubtitleLines(mockCtx, 'Đầu lưỡi kép 3D xoay ôm', 420, 2);
      expect(lines1).toHaveLength(2);
      expect(lines1[0]!.split(/\s+/u).length).toBeGreaterThanOrEqual(2);
      expect(lines1[1]!.split(/\s+/u).length).toBeGreaterThanOrEqual(2);

      // 7-word phrase that greedy wrapping would split into 6 words + orphan "khi"
      const lines2 = balanceSubtitleLines(mockCtx, 'Cạo râu sạch êm mỗi sáng khi', 440, 2);
      expect(lines2).toHaveLength(2);
      expect(lines2[0]!.split(/\s+/u).length).toBeGreaterThanOrEqual(3);
      expect(lines2[1]!.split(/\s+/u).length).toBeGreaterThanOrEqual(2);
      expect(lines2[1]!.trim()).not.toBe('khi');
    });

    it('groups real TTS wordTimings into 4–7 word chunks and highlights the exact spoken word in safe zone', () => {
      const timings = [
        { text: 'Máy', startSec: 0.0, endSec: 0.25 },
        { text: 'Flyco', startSec: 0.25, endSec: 0.6 },
        { text: 'lưỡi', startSec: 0.6, endSec: 0.85 },
        { text: '3D', startSec: 0.85, endSec: 1.2 },
        { text: 'chống', startSec: 1.2, endSec: 1.5 },
        { text: 'nước', startSec: 1.5, endSec: 1.8 },
        { text: 'IPX7', startSec: 1.8, endSec: 2.2 },
        { text: 'cạo', startSec: 2.6, endSec: 2.9 },
        { text: 'rất', startSec: 2.9, endSec: 3.15 },
        { text: 'êm', startSec: 3.15, endSec: 3.45 },
        { text: 'nhé', startSec: 3.45, endSec: 3.8 },
      ];

      const groups = buildWordTimedSubtitleGroups(timings, 4, 7);
      expect(groups).toHaveLength(2);
      expect(groups[0]!.words).toHaveLength(7);
      expect(groups[0]!.startSec).toBe(0);
      expect(groups[0]!.endSec).toBe(2.2);
      expect(groups[1]!.words).toHaveLength(4);
      expect(groups[1]!.startSec).toBe(2.6);
      expect(groups[1]!.endSec).toBe(3.8);

      const activeAt1s = findActiveTimedSubtitleGroup(groups, 1.0);
      expect(activeAt1s?.text).toBe('Máy Flyco lưỡi 3D chống nước IPX7');

      const mockCtx = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        roundRect: vi.fn(),
        rect: vi.fn(),
        fill: vi.fn(),
        fillRect: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        measureText: vi.fn((text: string) => ({ width: text.length * 18 })),
        strokeText: vi.fn(),
        fillText: vi.fn(),
        fillStyle: '#fff',
        textBaseline: 'bottom',
        globalAlpha: 1,
        font: '',
        textAlign: 'center',
        lineWidth: 2,
        lineJoin: 'round',
        strokeStyle: '#000',
        shadowColor: '#000',
        shadowBlur: 0,
        shadowOffsetY: 0,
      } as unknown as CanvasRenderingContext2D;

      const layout = drawWordTimedKaraokeSubtitle(mockCtx, activeAt1s!, 1.0, 720, 1280, {
        bottomMarginPct: DEFAULT_OVERLAY_STYLE.bottomMarginPct,
        backdropStyle: 'solid-pill',
        fontPx: 42,
        textColor: '#ffffff',
        highlightColor: '#FFE033',
        karaokeHighlight: true,
        backgroundOpacity: 0.65,
        alpha: 1,
      });

      // Default bottomMarginPct=22 places anchor at 78% height (TikTok/Reels 76%–80% safe band)
      expect(layout.anchorY).toBeCloseTo(1280 * 0.78, 2);
      // At t=1.0s, word index 3 ("3D", 0.85..1.20s) is active
      expect(layout.activeWordIndex).toBe(3);
      expect(layout.lines.length).toBeLessThanOrEqual(2);
    });

    it('places broadcast Hook in top 1/3 safe band (16%–22% height) during 0s–2.8s with balanced lines', () => {
      const drawnY: number[] = [];
      const mockCtx = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        roundRect: vi.fn(),
        rect: vi.fn(),
        fill: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        measureText: vi.fn((text: string) => ({ width: text.length * 18 })),
        strokeText: vi.fn(),
        fillText: vi.fn((_text: string, _x: number, y: number) => drawnY.push(y)),
        fillStyle: '#fff',
        textBaseline: 'middle',
        globalAlpha: 1,
        font: '',
        textAlign: 'center',
        lineWidth: 2,
        lineJoin: 'round',
        strokeStyle: '#000',
      } as unknown as CanvasRenderingContext2D;

      drawPlannedCaption(
        mockCtx,
        {
          kind: 'hook',
          text: 'Máy cạo râu Flyco 3D siêu êm',
          startSec: 0,
          endSec: 3.5,
          backdropStyle: 'solid-pill',
        },
        720,
        1280,
        1.2,
        DEFAULT_OVERLAY_STYLE,
      );

      expect(drawnY.length).toBeGreaterThanOrEqual(1);
      expect(drawnY.length).toBeLessThanOrEqual(2);
      // Rendered in top 1/3 safe zone (~16%–26% of 1280px, well clear of center subject)
      for (const y of drawnY) {
        expect(y).toBeGreaterThanOrEqual(1280 * 0.16);
        expect(y).toBeLessThanOrEqual(1280 * 0.3);
      }

      // Hook clears cleanly after 2.8s
      drawnY.length = 0;
      drawPlannedCaption(
        mockCtx,
        {
          kind: 'hook',
          text: 'Máy cạo râu Flyco 3D siêu êm',
          startSec: 0,
          endSec: 3.5,
          backdropStyle: 'solid-pill',
        },
        720,
        1280,
        2.85,
        DEFAULT_OVERLAY_STYLE,
      );
      expect(drawnY).toHaveLength(0);
    });
  });

  describe('TASK-022: Per-Video Voice Override in ProEditorCanvasAdapter', () => {
    it('forwards script.voiceOverride ("onyx") instead of voiceConfig.voice ("nova") to ttsAdapter', async () => {
      const mockVideoTrack = { kind: 'video', stop: vi.fn() };
      const mockAudioTrack = { kind: 'audio', stop: vi.fn() };

      class MockMediaStream {
        tracks: Array<{ kind: string; stop: () => void }>;
        constructor(tracks: Array<{ kind: string; stop: () => void }> = []) {
          this.tracks = tracks;
        }
        getVideoTracks() {
          return this.tracks.filter((t) => t.kind === 'video');
        }
        getAudioTracks() {
          return this.tracks.filter((t) => t.kind === 'audio');
        }
      }

      class MockMediaRecorder {
        static isTypeSupported = vi.fn((mime: string) => mime === 'video/webm;codecs=vp9,opus');
        state: 'inactive' | 'recording' = 'inactive';
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: (() => void) | null = null;
        start() {
          this.state = 'recording';
        }
        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({
            data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }),
          });
          this.onstop?.();
        }
      }

      class MockAudioContext {
        state: 'suspended' | 'running' = 'running';
        currentTime = 0;
        resume = vi.fn(async () => {});
        close = vi.fn(async () => {});
        decodeAudioData = vi.fn(async () => ({ duration: 5 }) as AudioBuffer);
        createMediaStreamDestination = vi.fn(() => ({
          stream: { getAudioTracks: () => [mockAudioTrack] },
        }));
        createDynamicsCompressor = vi.fn(() => ({
          threshold: { value: 0 },
          knee: { value: 0 },
          ratio: { value: 0 },
          attack: { value: 0 },
          release: { value: 0 },
          connect: vi.fn(),
        }));
        createGain = vi.fn(() => ({
          gain: { value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
        }));
        createMediaElementSource = vi.fn(() => ({ connect: vi.fn() }));
        createBufferSource = vi.fn(() => ({
          buffer: null as AudioBuffer | null,
          playbackRate: { value: 1 },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        }));
      }

      const makeMockCanvas = () => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({
          fillStyle: '#000',
          filter: 'none',
          globalAlpha: 1,
          font: '',
          textAlign: 'center',
          textBaseline: 'bottom',
          lineWidth: 1,
          lineJoin: 'round',
          strokeStyle: '#000',
          shadowColor: '#000',
          shadowBlur: 0,
          shadowOffsetY: 0,
          clearRect: vi.fn(),
          fillRect: vi.fn(),
          drawImage: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          rect: vi.fn(),
          fill: vi.fn(),
          translate: vi.fn(),
          scale: vi.fn(),
          measureText: vi.fn(() => ({ width: 80 })),
          strokeText: vi.fn(),
          fillText: vi.fn(),
          createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
          createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        })),
        captureStream: vi.fn(() => new MockMediaStream([mockVideoTrack])),
      });

      const makeMockVideo = () => {
        const listeners = new Map<string, Set<() => void>>();
        let currentTimeVal = 0;
        return {
          preload: 'auto',
          playsInline: true,
          muted: true,
          seeking: false,
          readyState: 4,
          playbackRate: 1,
          videoWidth: 1280,
          videoHeight: 720,
          addEventListener: vi.fn((evt: string, fn: () => void) => {
            (listeners.get(evt) ?? listeners.set(evt, new Set()).get(evt)!).add(fn);
          }),
          removeEventListener: vi.fn((evt: string, fn: () => void) => {
            listeners.get(evt)?.delete(fn);
          }),
          set src(_val: string) {
            queueMicrotask(() => listeners.get('loadeddata')?.forEach((fn) => fn()));
          },
          get currentTime() {
            return currentTimeVal;
          },
          set currentTime(val: number) {
            currentTimeVal = val;
            queueMicrotask(() => listeners.get('seeked')?.forEach((fn) => fn()));
          },
          play: vi.fn(async () => {}),
          pause: vi.fn(),
          removeAttribute: vi.fn(),
          load: vi.fn(),
        };
      };

      class MockHtmlCanvasElement {}
      (MockHtmlCanvasElement.prototype as unknown as { captureStream: () => void }).captureStream =
        vi.fn();

      vi.stubGlobal('window', globalThis);
      vi.stubGlobal('HTMLCanvasElement', MockHtmlCanvasElement);
      vi.stubGlobal('MediaStream', MockMediaStream);
      vi.stubGlobal('MediaRecorder', MockMediaRecorder);
      vi.stubGlobal('AudioContext', MockAudioContext);
      vi.stubGlobal('document', {
        createElement: vi.fn((tag: string) =>
          tag === 'video' ? makeMockVideo() : makeMockCanvas(),
        ),
      });
      vi.stubGlobal('URL', {
        createObjectURL: vi.fn(() => 'blob:mock-mp4'),
        revokeObjectURL: vi.fn(),
      });

      let mockNow = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => mockNow);
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        mockNow += 2000;
        queueMicrotask(() => cb(mockNow));
        return 1;
      });
      vi.stubGlobal('cancelAnimationFrame', vi.fn());

      try {
        const sentVoices: string[] = [];
        const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
        const mp3Base64 = btoa(String.fromCharCode(...mp3Bytes));
        const ttsFetch = vi.fn<typeof fetch>(async (url, init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { voice?: string };
          if (parsed.voice) sentVoices.push(parsed.voice);
          if (String(url).includes('/audio/speech-with-timings')) {
            return new Response(
              JSON.stringify({
                audioBase64: mp3Base64,
                mimeType: 'audio/mpeg',
                timings: [{ text: 'Test', startSec: 0, endSec: 0.5 }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
        });

        const fixture = createFixtureManifest();
        const scriptsWithOverride = fixture.scripts.map((s, idx) =>
          idx === 0
            ? { ...s, voiceOverride: 'onyx' as const, marketingAngle: 'pain-point' as const }
            : s,
        );
        const base = createFixtureManifest({
          config: {
            ...fixture.config,
            voiceConfig: {
              ...DEFAULT_VOICE_CONFIG,
              enabled: true,
              voice: 'nova',
              providerMode: 'local-free',
              localBaseUrl: 'http://127.0.0.1:5050/v1',
            },
          },
          scripts: scriptsWithOverride,
        });
        const editPlans = buildUniqueEditPlans({
          sourceDurationSec: base.source.durationSec,
          scripts: base.scripts,
          seed: base.config.seed,
        });
        const validated = validateBatchManifest({ ...base, editPlans });
        expect(validated.ok).toBe(true);
        if (!validated.ok) return;

        const adapter = new ProEditorCanvasAdapter({
          fallbackMode: 'never',
          ttsFallbackMode: 'never',
          fetchImpl: ttsFetch,
        });

        // Slot 0 has voiceOverride='onyx' while global voiceConfig.voice='nova' -> must send 'onyx'
        await adapter.render({
          jobId: 'job-voice-override-0',
          manifest: validated.value,
          slot: validated.value.scripts[0]!,
          segment: { startSec: 0, endSec: 6 },
          editPlan: validated.value.editPlans![0]!,
          source: new Blob(['fixture-mp4'], { type: 'video/mp4' }),
          signal: new AbortController().signal,
          onProgress: () => {},
        });

        // Slot 1 has no voiceOverride -> must fall back to global voiceConfig.voice='nova'
        await adapter.render({
          jobId: 'job-voice-override-1',
          manifest: validated.value,
          slot: validated.value.scripts[1]!,
          segment: { startSec: 6, endSec: 12 },
          editPlan: validated.value.editPlans![1]!,
          source: new Blob(['fixture-mp4'], { type: 'video/mp4' }),
          signal: new AbortController().signal,
          onProgress: () => {},
        });

        expect(sentVoices).toEqual(['onyx', 'nova']);
      } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    });
  });

  describe('TASK-023: Timeline Normalization, Stall Recovery & 3–5 Word Karaoke Groups', () => {
    it('normalizes plan shots proportionally to match effectiveDurationSec cleanly', () => {
      const baseShots = [
        {
          sourceStartSec: 0,
          sourceEndSec: 4,
          durationSec: 4,
          playbackRate: 1,
          transitionIn: 'crossfade' as const,
          motionEffect: 'ken-burns-in' as const,
        },
        {
          sourceStartSec: 5,
          sourceEndSec: 9,
          durationSec: 4,
          playbackRate: 1,
          transitionIn: 'whip-pan' as const,
          motionEffect: 'pan-left' as const,
        },
        {
          sourceStartSec: 10,
          sourceEndSec: 14,
          durationSec: 4,
          playbackRate: 1,
          transitionIn: 'zoom-blur' as const,
          motionEffect: 'ken-burns-out' as const,
        },
      ];

      // TTS audio ran 15.6s instead of 12s -> normalizedShots must sum strictly to 15.6s
      const normalized = normalizeShotsToDuration(baseShots, 15.6);
      expect(normalized).toHaveLength(3);
      const total = normalized.reduce((sum, s) => sum + s.durationSec, 0);
      expect(total).toBeCloseTo(15.6, 2);
      expect(normalized[0]!.durationSec).toBeCloseTo(5.2, 2);
    });

    it('recovers stalled/paused activeVideo by calling play() and correcting >0.45s currentTime drift', () => {
      const playMock = vi.fn(async () => {});
      const pausedVideo = {
        paused: true,
        ended: false,
        readyState: 4,
        seeking: false,
        currentTime: 1.0,
        duration: 20,
        play: playMock,
      };
      const shot = { sourceStartSec: 2.0, sourceEndSec: 7.0, playbackRate: 1.0 };

      // At shotLocalElapsed = 2.0s, safeTargetTime = 4.0s -> paused triggers play() AND drift (3.0s > 0.45s) triggers seek
      const recovery = ensureVideoPlaybackProgress(pausedVideo, shot, 2.0);
      expect(recovery.safeTargetTime).toBeCloseTo(4.0, 2);
      expect(recovery.recoveredPlay).toBe(true);
      expect(recovery.recoveredSeek).toBe(true);
      expect(playMock).toHaveBeenCalledTimes(1);
      expect(pausedVideo.currentTime).toBeCloseTo(4.0, 2);

      // Healthy playing video within 0.45s tolerance does not trigger unnecessary play or seek
      const healthyPlay = vi.fn(async () => {});
      const healthyVideo = {
        paused: false,
        ended: false,
        readyState: 4,
        seeking: false,
        currentTime: 3.9,
        duration: 20,
        play: healthyPlay,
      };
      const healthy = ensureVideoPlaybackProgress(healthyVideo, shot, 2.0);
      expect(healthy.recoveredPlay).toBe(false);
      expect(healthy.recoveredSeek).toBe(false);
      expect(healthyPlay).not.toHaveBeenCalled();
    });

    it('defaults buildWordTimedSubtitleGroups to responsive 3–5 word clusters', () => {
      const timings = Array.from({ length: 10 }, (_, i) => ({
        text: `Từ${i + 1}`,
        startSec: i * 0.3,
        endSec: (i + 1) * 0.3,
      }));
      const groups = buildWordTimedSubtitleGroups(timings);
      expect(groups.length).toBeGreaterThanOrEqual(2);
      for (const group of groups) {
        expect(group.words.length).toBeGreaterThanOrEqual(3);
        expect(group.words.length).toBeLessThanOrEqual(5);
      }
    });
  });
});
