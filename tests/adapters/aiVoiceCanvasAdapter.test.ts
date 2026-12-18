import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_BATCH_RENDER_FPS,
  DEFAULT_VIDEO_BITS_PER_SECOND,
  pickRecorderMimeType,
} from '../../src/adapters/browserCanvasAdapter';
import {
  AI_VOICE_CANVAS_ADAPTER_ID,
  AI_VOICE_CANVAS_ADAPTER_LABEL,
  AiVoiceCanvasAdapter,
  buildVoiceOverlayTimeline,
  resolveVoiceRenderDuration,
  splitNarrationPhrases,
} from '../../src/adapters/aiVoiceCanvasAdapter';
import {
  AI_BYOK_SESSION_KEY,
  saveAiProviderConfig,
  type AiProviderConfig,
} from '../../src/adapters/scriptGeneratorAdapter';
import {
  TTS_SETTINGS_LOCAL_KEY,
  TtsAdapterError,
  alignWordTimingsToOriginalScript,
  autoConnectAndWakeTtsServer,
  calibrateWordTimingsToAudioDuration,
  checkLocalTtsHealth,
  createSilentWavBuffer,
  ensureDecodableAudioBuffer,
  estimateSpeechDurationSec,
  isLocalhostUrl,
  loadTtsSettings,
  measureAudioDurationSec,
  normalizeTtsBaseUrl,
  saveTtsSettings,
  synthesizeSpeechWithTtsAdapter,
  wrapRawPcmAsWav,
} from '../../src/adapters/ttsAdapter';
import {
  RenderAbortedError,
  RenderAdapterError,
  activeCues,
  createAdapterRegistry,
} from '../../src/adapters/videoRenderAdapter';
import { CONTRACT_VERSION, DEFAULT_VOICE_CONFIG } from '../../src/domain/contracts';
import { isProjectPublicTtsUrl, resolveDefaultTtsEndpoint } from '../../src/domain/ttsConfig';
import {
  FIXTURE_BATCH_CONFIG,
  FIXTURE_SOURCE_ASSET,
  FIXTURE_VIDEO_SCRIPTS,
  createFixtureManifest,
} from '../../src/domain/fixtures';
import { parseSessionDraft, validateBatchManifest } from '../../src/domain/validators';
import { batchStudioActions } from '../../src/features/video-batch/state/useBatchStudioStore';
import { BatchQueueEngine } from '../../src/services/batchQueueEngine';

function createFakeStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

const TEST_SECRET_KEY = 'sk-tts-super-secret-do-not-expose';

const SAMPLE_BYOK_PROVIDER: AiProviderConfig = {
  baseUrl: 'https://api.openai.com/v1/',
  model: 'gpt-4o-mini',
  apiKey: TEST_SECRET_KEY,
};

function makeValidatedManifest(voiceOverrides?: Partial<typeof DEFAULT_VOICE_CONFIG>) {
  const raw = createFixtureManifest({
    config: {
      ...FIXTURE_BATCH_CONFIG,
      voiceConfig: {
        ...DEFAULT_VOICE_CONFIG,
        enabled: true,
        ...voiceOverrides,
      },
    },
  });
  const res = validateBatchManifest(raw);
  if (!res.ok) {
    throw new Error(`Fixture manifest invalid: ${res.issues.map((i) => i.message).join(', ')}`);
  }
  return res.value;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TASK-009: ttsAdapter & AiVoiceCanvasAdapter', () => {
  describe('Dynamic subtitle timeline splitting & synchronization', () => {
    it('splits bodyNarration into short phrases and distributes subtitle cues evenly across audioDurationSec', () => {
      const slot = {
        ...FIXTURE_VIDEO_SCRIPTS[0]!,
        body: 'Chuẩn bị quần áo từ tối hôm trước. Đặt sẵn bữa sáng. Ngày mới nhẹ nhàng hơn.',
      };

      const phrases = splitNarrationPhrases(slot.body);
      expect(phrases).toEqual([
        'Chuẩn bị quần áo từ tối hôm trước.',
        'Đặt sẵn bữa sáng.',
        'Ngày mới nhẹ nhàng hơn.',
      ]);

      const cues = buildVoiceOverlayTimeline(slot, 9, 9);
      const subtitleCues = cues.filter((c) => c.kind === 'subtitle');
      expect(subtitleCues).toHaveLength(3);
      expect(subtitleCues[0]).toMatchObject({ startSec: 0, endSec: 3, text: phrases[0] });
      expect(subtitleCues[1]).toMatchObject({ startSec: 3, endSec: 6, text: phrases[1] });
      expect(subtitleCues[2]).toMatchObject({ startSec: 6, endSec: 9, text: phrases[2] });

      // Contiguous transition verified with activeCues()
      expect(activeCues(subtitleCues, 0.5).map((c) => c.text)).toEqual([phrases[0]]);
      expect(activeCues(subtitleCues, 4.2).map((c) => c.text)).toEqual([phrases[1]]);
      expect(activeCues(subtitleCues, 7.8).map((c) => c.text)).toEqual([phrases[2]]);

      // Hook and caption cues from buildOverlayTimeline are preserved
      expect(cues.some((c) => c.kind === 'hook' && c.text === slot.hook)).toBe(true);
      expect(cues.some((c) => c.kind === 'caption' && c.text === slot.caption)).toBe(true);
    });

    it('breaks long sentences by commas/clauses or word chunks into readable phrases', () => {
      const longBody =
        'Bình giữ nhiệt inox ba một sáu giữ lạnh suốt hai mươi bốn giờ, không đọng sương trên bàn làm việc, rất tiện mang theo mỗi ngày đi làm';
      const phrases = splitNarrationPhrases(longBody, 8);
      expect(phrases.length).toBeGreaterThanOrEqual(3);
      for (const phrase of phrases) {
        expect(phrase.split(/\s+/u).length).toBeLessThanOrEqual(8);
      }
    });
  });

  describe('Smart duration sync & safe source duration clamping', () => {
    it('syncs render duration to audioDurationSec and signals looping when voiceover exceeds base segment', () => {
      const plan = resolveVoiceRenderDuration({
        segmentDurationSec: 6,
        audioDurationSec: 11.4,
        sourceDurationSec: 18,
        syncDurationToVoice: true,
      });
      expect(plan.targetDurationSec).toBe(11.4);
      expect(plan.shouldLoopSource).toBe(true);
      expect(plan.loopCount).toBe(2);
      expect(plan.clampedToSource).toBe(false);
    });

    it('clamps targetDurationSec safely to <= source.durationSec when voiceover is longer than the source video', () => {
      const plan = resolveVoiceRenderDuration({
        segmentDurationSec: 6,
        audioDurationSec: 27.5,
        sourceDurationSec: 18,
        syncDurationToVoice: true,
      });
      expect(plan.targetDurationSec).toBe(18);
      expect(plan.shouldLoopSource).toBe(true);
      expect(plan.loopCount).toBe(3);
      expect(plan.clampedToSource).toBe(true);
    });

    it('keeps base segment duration without looping when syncDurationToVoice is disabled', () => {
      const plan = resolveVoiceRenderDuration({
        segmentDurationSec: 6,
        audioDurationSec: 12,
        sourceDurationSec: 18,
        syncDurationToVoice: false,
      });
      expect(plan.targetDurationSec).toBe(6);
      expect(plan.shouldLoopSource).toBe(false);
      expect(plan.loopCount).toBe(1);
    });
  });

  describe('OpenAI-compatible TTS protocol, AudioContext measurement & offline fallback', () => {
    it('sends POST {baseUrl}/audio/speech using BYOK sessionStorage key and measures duration via AudioContext', async () => {
      const fakeSession = createFakeStorage();
      saveAiProviderConfig(SAMPLE_BYOK_PROVIDER, fakeSession);
      expect(fakeSession.getItem(AI_BYOK_SESSION_KEY)).not.toBeNull();

      const closeSpy = vi.fn(async () => undefined);
      const decodeSpy = vi.fn(async () => ({ duration: 7.42 }) as AudioBuffer);
      class MockAudioContext {
        decodeAudioData = decodeSpy;
        close = closeSpy;
      }
      vi.stubGlobal('AudioContext', MockAudioContext);

      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const fetchMock = vi.fn<typeof fetch>(
        async () =>
          new Response(mp3Bytes, {
            status: 200,
            headers: { 'Content-Type': 'audio/mpeg' },
          }),
      );

      const result = await synthesizeSpeechWithTtsAdapter({
        input: 'Xin chào các bạn đến với video hôm nay.',
        model: 'tts-1',
        voice: 'nova',
        speed: 1.05,
        storageOverride: fakeSession,
        fetchImpl: fetchMock,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe('https://api.openai.com/v1/audio/speech');
      expect(init?.method).toBe('POST');
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        `Bearer ${TEST_SECRET_KEY}`,
      );
      expect(JSON.parse(String(init?.body))).toEqual({
        model: 'tts-1',
        input: 'Xin chào các bạn đến với video hôm nay.',
        voice: 'nova',
        speed: 1.05,
        response_format: 'mp3',
      });

      expect(decodeSpy).toHaveBeenCalledTimes(1);
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(result.audioDurationSec).toBe(7.42);
      expect(result.isFallback).toBe(false);
      expect(result.mimeType).toBe('audio/mpeg');
      expect(result.audioData.byteLength).toBe(mp3Bytes.byteLength);
    });

    it('provides valid silent WAV bytes and word-rate duration estimation in Node/offline fallback', async () => {
      const text = 'Một hai ba bốn năm sáu bảy tám chín mười';
      const expected = estimateSpeechDurationSec(text, 1.05);
      expect(expected).toBeGreaterThan(2);

      const result = await synthesizeSpeechWithTtsAdapter({
        input: text,
        speed: 1.05,
        voice: 'shimmer',
      });

      expect(result.isFallback).toBe(true);
      expect(result.mimeType).toBe('audio/wav');
      expect(result.audioDurationSec).toBe(expected);
      expect(result.audioData.byteLength).toBeGreaterThan(44);

      // Verify RIFF/WAVE header magic bytes
      const header = new TextDecoder().decode(new Uint8Array(result.audioData, 0, 12));
      expect(header.startsWith('RIFF')).toBe(true);
      expect(header.slice(8, 12)).toBe('WAVE');

      // measureAudioDurationSec falls back gracefully in Node without AudioContext
      const measured = await measureAudioDurationSec(createSilentWavBuffer(2), text, 1.05);
      expect(measured).toBe(expected);
    });

    it('maps HTTP 401/429/500 TTS errors cleanly without ever leaking the API key', async () => {
      const fakeSession = createFakeStorage();
      saveAiProviderConfig(SAMPLE_BYOK_PROVIDER, fakeSession);

      const authFetch = vi.fn<typeof fetch>(
        async () => new Response(`Invalid API key: ${TEST_SECRET_KEY}`, { status: 401 }),
      );
      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Kiểm tra lỗi xác thực.',
          storageOverride: fakeSession,
          fetchImpl: authFetch,
        }),
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof TtsAdapterError &&
          err.code === 'auth' &&
          err.status === 401 &&
          err.retryable === false &&
          !err.message.includes(TEST_SECRET_KEY)
        );
      });

      const rateLimitFetch = vi.fn<typeof fetch>(
        async () => new Response('Rate limit exceeded', { status: 429 }),
      );
      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Kiểm tra lỗi 429.',
          storageOverride: fakeSession,
          fetchImpl: rateLimitFetch,
        }),
      ).rejects.toMatchObject({ code: 'rate-limit', status: 429, retryable: true });

      const serverFetch = vi.fn<typeof fetch>(
        async () => new Response('Internal server error', { status: 500 }),
      );
      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Kiểm tra lỗi 500.',
          storageOverride: fakeSession,
          fetchImpl: serverFetch,
        }),
      ).rejects.toMatchObject({ code: 'server', status: 500, retryable: true });
    });

    it('aborts cleanly via AbortSignal both pre-aborted and mid-flight', async () => {
      const fakeSession = createFakeStorage();
      saveAiProviderConfig(SAMPLE_BYOK_PROVIDER, fakeSession);

      const preAborted = new AbortController();
      preAborted.abort();
      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Nội dung bị huỷ trước khi chạy.',
          storageOverride: fakeSession,
          signal: preAborted.signal,
        }),
      ).rejects.toMatchObject({ code: 'aborted', retryable: false });

      const midController = new AbortController();
      const hangingFetch = vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          }),
      );

      const pending = synthesizeSpeechWithTtsAdapter({
        input: 'Nội dung bị huỷ giữa chừng.',
        storageOverride: fakeSession,
        signal: midController.signal,
        fetchImpl: hangingFetch,
      });
      midController.abort();

      await expect(pending).rejects.toMatchObject({ code: 'aborted', retryable: false });
    });
  });

  describe('AiVoiceCanvasAdapter integration with AdapterRegistry & BatchQueueEngine', () => {
    it('registers under "AI Voiceover + Canvas Renderer" and renders synced clips with clamped duration', async () => {
      const registry = createAdapterRegistry();
      const ttsMock = vi.fn(async () => ({
        audioData: createSilentWavBuffer(12),
        mimeType: 'audio/wav',
        audioDurationSec: 25, // longer than 18s fixture source -> must clamp to 18s
        isFallback: false,
        model: 'tts-1',
        voice: 'nova' as const,
        speed: 1.05,
      }));

      registry.register(
        AI_VOICE_CANVAS_ADAPTER_ID,
        () => new AiVoiceCanvasAdapter({ ttsSynthesizer: ttsMock }),
      );

      const caps = registry.list();
      expect(caps).toHaveLength(1);
      expect(caps[0]?.label).toBe(AI_VOICE_CANVAS_ADAPTER_LABEL);
      expect(caps[0]?.supportsTts).toBe(true);

      const adapter = registry.get(AI_VOICE_CANVAS_ADAPTER_ID);
      expect(await adapter.isAvailable()).toBe(true);

      const manifest = makeValidatedManifest({
        voice: 'onyx',
        speechRate: 1.15,
        sourceAudioVolume: 0.2,
        syncDurationToVoice: true,
      });
      const sourceBlob = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], {
        type: 'video/webm',
      });

      const engine = new BatchQueueEngine(adapter, { maxAttempts: 1 });
      engine.load(manifest, sourceBlob);
      const summary = await engine.run();

      expect(summary.status).toBe('completed');
      expect(summary.completed).toBe(3);
      expect(summary.failed).toBe(0);
      expect(ttsMock).toHaveBeenCalledTimes(3);

      const firstJob = engine.getSnapshot().jobs[0]!;
      // Clamped safely to source.durationSec (18s)
      expect(firstJob.output?.durationSec).toBe(FIXTURE_SOURCE_ASSET.durationSec);

      const outBlob = engine.getOutput(firstJob.id);
      expect(outBlob).toBeDefined();
      const rawText = await outBlob!.slice(4).text();
      const payload = JSON.parse(rawText) as {
        adapter: string;
        durationPlan: { targetDurationSec: number; shouldLoopSource: boolean; loopCount: number };
        cues: Array<{ kind: string; startSec: number; endSec: number }>;
        voiceConfig: { voice: string; sourceAudioVolume: number };
      };
      expect(payload.adapter).toBe(AI_VOICE_CANVAS_ADAPTER_ID);
      expect(payload.durationPlan.targetDurationSec).toBe(18);
      expect(payload.durationPlan.shouldLoopSource).toBe(true);
      expect(payload.durationPlan.loopCount).toBe(3);
      expect(payload.voiceConfig.voice).toBe('onyx');
      expect(payload.voiceConfig.sourceAudioVolume).toBe(0.2);
      expect(payload.cues.filter((c) => c.kind === 'subtitle').length).toBeGreaterThanOrEqual(3);
    });

    it('surfaces TTS auth error as non-retryable RenderAdapterError without exposing API key', async () => {
      const fakeSession = createFakeStorage();
      saveAiProviderConfig(SAMPLE_BYOK_PROVIDER, fakeSession);

      const authFetch = vi.fn<typeof fetch>(
        async () => new Response(`Unauthorized ${TEST_SECRET_KEY}`, { status: 401 }),
      );
      const adapter = new AiVoiceCanvasAdapter({
        storageOverride: fakeSession,
        fetchImpl: authFetch,
      });

      const manifest = makeValidatedManifest({ providerMode: 'byok-cloud' });
      const controller = new AbortController();

      await expect(
        adapter.render({
          jobId: 'job_auth_fail',
          manifest,
          slot: manifest.scripts[0]!,
          segment: { startSec: 0, endSec: 6 },
          source: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }),
          signal: controller.signal,
          onProgress: () => undefined,
        }),
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof RenderAdapterError &&
          err.retryable === false &&
          !err.message.includes(TEST_SECRET_KEY)
        );
      });
    });

    it('propagates AbortSignal mid-render as RenderAbortedError', async () => {
      const fakeSession = createFakeStorage();
      saveAiProviderConfig(SAMPLE_BYOK_PROVIDER, fakeSession);

      const controller = new AbortController();
      const hangingFetch = vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          }),
      );

      const adapter = new AiVoiceCanvasAdapter({
        storageOverride: fakeSession,
        fetchImpl: hangingFetch,
      });
      const manifest = makeValidatedManifest();

      const promise = adapter.render({
        jobId: 'job_abort',
        manifest,
        slot: manifest.scripts[0]!,
        segment: { startSec: 0, endSec: 6 },
        source: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }),
        signal: controller.signal,
        onProgress: () => undefined,
      });
      controller.abort();

      await expect(promise).rejects.toBeInstanceOf(RenderAbortedError);
    });

    it('restores legacy localStorage session drafts without voiceConfig cleanly', () => {
      const { voiceConfig: _omitted, ...legacyConfig } = FIXTURE_BATCH_CONFIG;
      const restored = parseSessionDraft({
        contractVersion: CONTRACT_VERSION,
        savedAt: '2026-01-01T00:00:00.000Z',
        sourceAsset: FIXTURE_SOURCE_ASSET,
        config: legacyConfig,
        scripts: FIXTURE_VIDEO_SCRIPTS,
      });
      expect(restored).not.toBeNull();
      expect(restored?.config.voiceConfig).toEqual(DEFAULT_VOICE_CONFIG);
    });

    it('surfaces response body details on HTTP 400/403/404 and checks API key before fetch', async () => {
      const emptySession = createFakeStorage();
      const shouldNotCallFetch = vi.fn<typeof fetch>();
      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Kiểm tra thiếu API key.',
          storageOverride: emptySession,
          provider: { baseUrl: 'https://api.openai.com/v1', apiKey: '' },
          fetchImpl: shouldNotCallFetch,
        }),
      ).rejects.toMatchObject({ code: 'invalid-config', retryable: false });
      expect(shouldNotCallFetch).not.toHaveBeenCalled();

      const fakeSession = createFakeStorage();
      saveAiProviderConfig(SAMPLE_BYOK_PROVIDER, fakeSession);

      const badRequestFetch = vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ error: { message: 'Unsupported voice preset' } }), {
            status: 400,
          }),
      );
      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Test 400',
          storageOverride: fakeSession,
          fetchImpl: badRequestFetch,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof TtsAdapterError &&
          err.status === 400 &&
          err.message.includes('HTTP 400') &&
          err.message.includes('Unsupported voice preset'),
      );

      const notFoundFetch = vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ error: { message: 'Endpoint /audio/speech not found' } }), {
            status: 404,
          }),
      );
      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Test 404',
          storageOverride: fakeSession,
          fetchImpl: notFoundFetch,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof TtsAdapterError &&
          err.status === 404 &&
          err.message.includes('HTTP 404') &&
          err.message.includes('api.openai.com'),
      );
    });

    it('wraps raw PCM audio (e.g. Gemini TTS audio/L16) with a valid RIFF/WAVE header before decodeAudioData', () => {
      const rawPcm = new Uint8Array(4800); // 0.1s @ 24kHz 16-bit mono
      rawPcm[0] = 0x12;
      rawPcm[1] = 0x34;

      const wrapped = ensureDecodableAudioBuffer(rawPcm.buffer, 'audio/L16;codec=pcm;rate=24000');
      expect(wrapped.wrappedFromPcm).toBe(true);
      expect(wrapped.mimeType).toBe('audio/wav');
      expect(wrapped.audioData.byteLength).toBe(44 + rawPcm.byteLength);

      const header = new TextDecoder().decode(new Uint8Array(wrapped.audioData, 0, 12));
      expect(header.slice(0, 4)).toBe('RIFF');
      expect(header.slice(8, 12)).toBe('WAVE');
      const view = new DataView(wrapped.audioData);
      expect(view.getUint32(24, true)).toBe(24000);

      // Existing MP3 bytes pass through untouched
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
      const passthrough = ensureDecodableAudioBuffer(mp3Bytes.buffer, 'audio/mpeg');
      expect(passthrough.wrappedFromPcm).toBe(false);
      expect(passthrough.mimeType).toBe('audio/mpeg');

      // Direct wrapRawPcmAsWav helper matches header size
      expect(wrapRawPcmAsWav(rawPcm, 16000).byteLength).toBe(44 + rawPcm.byteLength);

      // JSON payload mistakenly returned with HTTP 200 is rejected cleanly
      const jsonErr = new TextEncoder().encode('{"error":{"message":"Quota exceeded"}}');
      expect(() => ensureDecodableAudioBuffer(jsonErr.buffer, 'application/json')).toThrow(
        TtsAdapterError,
      );
    });

    it('continues rendering cleanly without AI voice when fallbackToNoVoiceOnError is enabled and populates job.errorMessage when disabled', async () => {
      const fakeSession = createFakeStorage();
      saveAiProviderConfig(SAMPLE_BYOK_PROVIDER, fakeSession);

      const failFetch = vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify({ error: { message: 'Model tts-1 unavailable' } }), {
            status: 404,
          }),
      );

      // 1. fallbackToNoVoiceOnError = true -> completes with warning stage instead of failing batch
      const fallbackAdapter = new AiVoiceCanvasAdapter({
        storageOverride: fakeSession,
        fetchImpl: failFetch,
      });
      const fallbackManifest = makeValidatedManifest({ fallbackToNoVoiceOnError: true });
      const stages: string[] = [];
      const fallbackRes = await fallbackAdapter.render({
        jobId: 'job_fallback_ok',
        manifest: fallbackManifest,
        slot: fallbackManifest.scripts[0]!,
        segment: { startSec: 0, endSec: 6 },
        source: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/mp4' }),
        signal: new AbortController().signal,
        onProgress: (_ratio, stage) => {
          if (stage) stages.push(stage);
        },
      });
      expect(fallbackRes.blob.size).toBeGreaterThan(0);
      expect(stages.some((s) => s.includes('Cảnh báo TTS'))).toBe(true);

      // 2. fallbackToNoVoiceOnError = false -> BatchQueueEngine records clear job.errorMessage
      const strictManifest = makeValidatedManifest({ fallbackToNoVoiceOnError: false });
      const strictEngine = new BatchQueueEngine(fallbackAdapter, { maxAttempts: 1 });
      strictEngine.load(
        strictManifest,
        new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/mp4' }),
      );
      const summary = await strictEngine.run();
      expect(summary.failed).toBe(3);
      const failedJob = strictEngine.getSnapshot().jobs[0]!;
      expect(failedJob.errorMessage).toContain('HTTP 404');
      expect(failedJob.errorMessage).toContain('Model tts-1 unavailable');
    });
  });

  describe('TASK-018: Seamless Local Vietnamese TTS, URL Normalization & Health Check', () => {
    it('1) succeeds in local-free mode at http://127.0.0.1:5050/v1 even when sessionStorage is completely empty', async () => {
      const emptySession = createFakeStorage();
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const fetchMock = vi.fn<typeof fetch>(async (inputUrl) => {
        if (String(inputUrl).endsWith('/audio/speech-with-timings')) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(mp3Bytes, {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' },
        });
      });

      const result = await synthesizeSpeechWithTtsAdapter({
        input: 'Xin chào từ server giọng đọc tiếng Việt cục bộ!',
        providerMode: 'local-free',
        localBaseUrl: 'http://127.0.0.1:5050/v1',
        voice: 'fable',
        speed: 1.0,
        storageOverride: emptySession,
        fetchImpl: fetchMock,
        fallbackMode: 'never',
      });

      const speechCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/audio/speech'));
      expect(speechCall).toBeDefined();
      const [url, init] = speechCall!;
      expect(url).toBe('http://127.0.0.1:5050/v1/audio/speech');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer local-free');
      expect(JSON.parse(String(init?.body))).toMatchObject({
        voice: 'fable',
        speed: 1.0,
        response_format: 'mp3',
      });
      expect(result.isFallback).toBe(false);
      expect(result.voice).toBe('fable');
    });

    it('2) detects localhost/127.0.0.1/[::1], auto-normalizes http://127.0.0.1:5050 -> /v1/audio/speech, and returns actionable Vietnamese network error', async () => {
      expect(isLocalhostUrl('http://localhost:5050/v1')).toBe(true);
      expect(isLocalhostUrl('http://127.0.0.1:5050')).toBe(true);
      expect(isLocalhostUrl('http://[::1]:5050/v1')).toBe(true);
      expect(isLocalhostUrl('https://api.openai.com/v1')).toBe(false);

      expect(normalizeTtsBaseUrl('http://127.0.0.1:5050')).toBe('http://127.0.0.1:5050/v1');
      expect(normalizeTtsBaseUrl('http://127.0.0.1:5050///')).toBe('http://127.0.0.1:5050/v1');
      expect(normalizeTtsBaseUrl('http://127.0.0.1:5050/v1/')).toBe('http://127.0.0.1:5050/v1');
      expect(normalizeTtsBaseUrl('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');

      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const fetchMock = vi.fn<typeof fetch>(async (inputUrl) => {
        if (String(inputUrl).endsWith('/audio/speech-with-timings')) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
      });

      await synthesizeSpeechWithTtsAdapter({
        input: 'Kiểm tra tự động thêm /v1.',
        providerMode: 'local-free',
        localBaseUrl: 'http://127.0.0.1:5050',
        voice: 'nova',
        storageOverride: createFakeStorage(),
        fetchImpl: fetchMock,
        fallbackMode: 'never',
      });
      expect(
        fetchMock.mock.calls.some(([u]) => u === 'http://127.0.0.1:5050/v1/audio/speech'),
      ).toBe(true);

      // Failed to fetch -> clear Vietnamese uvicorn hint
      const offlineFetch = vi.fn<typeof fetch>(async () => {
        throw new TypeError('Failed to fetch');
      });
      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Kiểm tra server tắt.',
          providerMode: 'local-free',
          localBaseUrl: 'http://127.0.0.1:5050',
          storageOverride: createFakeStorage(),
          fetchImpl: offlineFetch,
          fallbackMode: 'never',
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof TtsAdapterError &&
          err.code === 'network' &&
          err.message.includes(
            'Không kết nối được server giọng đọc cục bộ tại http://127.0.0.1:5050',
          ) &&
          err.message.includes('uvicorn'),
      );
    });

    it('3) blocks byok-cloud requests with clear Vietnamese error before calling fetch when API key is empty', async () => {
      const emptySession = createFakeStorage();
      const shouldNotFetch = vi.fn<typeof fetch>();

      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Kiểm tra Cloud BYOK thiếu key.',
          providerMode: 'byok-cloud',
          cloudBaseUrl: 'https://api.openai.com/v1',
          storageOverride: emptySession,
          fetchImpl: shouldNotFetch,
          fallbackMode: 'never',
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof TtsAdapterError &&
          err.code === 'invalid-config' &&
          err.retryable === false &&
          err.message.includes('API Key'),
      );
      expect(shouldNotFetch).not.toHaveBeenCalled();
    });

    it('4) checkLocalTtsHealth returns ok: true with voices on 200 and ok: false when offline or timed out', async () => {
      const okFetch = vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              status: 'ok',
              voices: ['nova', 'shimmer', 'alloy', 'onyx', 'echo', 'fable'],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      );
      const healthy = await checkLocalTtsHealth('http://127.0.0.1:5050/v1', {
        fetchImpl: okFetch,
      });
      expect(okFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:5050/',
        expect.objectContaining({ method: 'GET' }),
      );
      expect(healthy.ok).toBe(true);
      expect(healthy.voices).toEqual(['nova', 'shimmer', 'alloy', 'onyx', 'echo', 'fable']);

      const offlineFetch = vi.fn<typeof fetch>(async () => {
        throw new TypeError('Failed to fetch');
      });
      const offline = await checkLocalTtsHealth('http://127.0.0.1:5050/v1', {
        fetchImpl: offlineFetch,
      });
      expect(offline.ok).toBe(false);
      expect(offline.voices).toEqual([]);
      expect(offline.error).toContain('http://127.0.0.1:5050');

      const slowFetch = vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          }),
      );
      const timedOut = await checkLocalTtsHealth('http://127.0.0.1:5050/v1', {
        fetchImpl: slowFetch,
        timeoutMs: 30,
      });
      expect(timedOut.ok).toBe(false);
      expect(timedOut.error).toContain('Quá thời gian chờ');
    });

    it('5) shares local-free config cleanly across previewTtsVoice(), BatchQueueEngine, and localStorage persistence without storing apiKey', async () => {
      // Verify localStorage persistence stores non-secret TTS settings only (never apiKey)
      const fakeLocal = createFakeStorage();
      saveTtsSettings(
        {
          providerMode: 'local-free',
          localBaseUrl: 'http://127.0.0.1:5050',
          cloudBaseUrl: 'https://api.openai.com/v1',
          voice: 'fable',
          speechRate: 1.15,
          fallbackToNoVoiceOnError: true,
        },
        fakeLocal,
      );
      const rawStored = fakeLocal.getItem(TTS_SETTINGS_LOCAL_KEY) ?? '';
      expect(rawStored).not.toContain('apiKey');
      expect(loadTtsSettings(fakeLocal)).toMatchObject({
        providerMode: 'local-free',
        localBaseUrl: 'http://127.0.0.1:5050',
        voice: 'fable',
        speechRate: 1.15,
        fallbackToNoVoiceOnError: true,
      });

      // Configure store to local-free + cleared BYOK key, then test previewTtsVoice() (3s)
      batchStudioActions.clearAiKey();
      batchStudioActions.updateVoiceConfig({
        enabled: true,
        providerMode: 'local-free',
        localBaseUrl: 'http://127.0.0.1:5050',
        voice: 'onyx',
        speechRate: 1.1,
      });

      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const sharedFetch = vi.fn<typeof fetch>(async (inputUrl) => {
        if (String(inputUrl).endsWith('/audio/speech-with-timings')) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(mp3Bytes, {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' },
        });
      });
      const emptySession = createFakeStorage();

      const previewRes = await batchStudioActions.previewTtsVoice({
        fetchImpl: sharedFetch,
        storageOverride: emptySession,
      });
      expect(previewRes.ok).toBe(true);
      const speechCallsAfterPreview = sharedFetch.mock.calls.filter(([u]) =>
        String(u).endsWith('/audio/speech'),
      );
      expect(speechCallsAfterPreview).toHaveLength(1);
      expect(speechCallsAfterPreview[0]?.[0]).toBe('http://127.0.0.1:5050/v1/audio/speech');
      expect(
        (speechCallsAfterPreview[0]?.[1]?.headers as Record<string, string>).Authorization,
      ).toBe('Bearer local-free');
      expect(JSON.parse(String(speechCallsAfterPreview[0]?.[1]?.body))).toMatchObject({
        voice: 'onyx',
        speed: 1.1,
      });

      // Same voiceConfig flows through BatchQueueEngine + AiVoiceCanvasAdapter with zero BYOK error
      const manifest = makeValidatedManifest({
        providerMode: 'local-free',
        localBaseUrl: 'http://127.0.0.1:5050',
        voice: 'onyx',
        speechRate: 1.1,
      });
      const adapter = new AiVoiceCanvasAdapter({
        storageOverride: emptySession,
        fetchImpl: sharedFetch,
        ttsFallbackMode: 'never',
      });
      const engine = new BatchQueueEngine(adapter, { maxAttempts: 1 });
      engine.load(
        manifest,
        new Blob([new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])], {
          type: 'video/mp4',
        }),
      );
      const summary = await engine.run();
      expect(summary.status).toBe('completed');
      expect(summary.completed).toBe(3);
      expect(summary.failed).toBe(0);
      // 1 preview call + 3 batch jobs all hit the exact same normalized local speech endpoint
      const allSpeechCalls = sharedFetch.mock.calls.filter(([u]) =>
        String(u).endsWith('/audio/speech'),
      );
      expect(allSpeechCalls).toHaveLength(4);
      for (const call of allSpeechCalls) {
        expect(call[0]).toBe('http://127.0.0.1:5050/v1/audio/speech');
      }
    });
  });

  describe('TASK-021: Precision Word Timings (/audio/speech-with-timings), 404 Fallback & Clean Audio Default', () => {
    it('defaults sourceAudioVolume (original video volume) to 0 when AI voice is enabled', () => {
      expect(DEFAULT_VOICE_CONFIG.sourceAudioVolume).toBe(0);
    });

    it('calls /v1/audio/speech-with-timings, decodes audioBase64, and aligns phonetic timings back to clean original script', async () => {
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const audioBase64 = btoa(String.fromCharCode(...mp3Bytes));

      // Server v2 returns phonetic spoken tokens ("flai", "cô", "ba", "đê", "ai", "pi", "ích", "bảy")
      const v2Fetch = vi.fn<typeof fetch>(async (url) => {
        expect(url).toBe('http://127.0.0.1:5050/v1/audio/speech-with-timings');
        return new Response(
          JSON.stringify({
            audioBase64,
            mimeType: 'audio/mpeg',
            durationSec: 2.8,
            timings: [
              { text: 'máy', startSec: 0.0, endSec: 0.25 },
              { text: 'flai', startSec: 0.25, endSec: 0.5 },
              { text: 'cô', startSec: 0.5, endSec: 0.75 },
              { text: 'lưỡi', startSec: 0.8, endSec: 1.05 },
              { text: 'ba', startSec: 1.05, endSec: 1.3 },
              { text: 'đê', startSec: 1.3, endSec: 1.55 },
              { text: 'chống', startSec: 1.6, endSec: 1.85 },
              { text: 'nước', startSec: 1.85, endSec: 2.1 },
              { text: 'ai', startSec: 2.15, endSec: 2.3 },
              { text: 'pi', startSec: 2.3, endSec: 2.45 },
              { text: 'ích', startSec: 2.45, endSec: 2.6 },
              { text: 'bảy', startSec: 2.6, endSec: 2.8 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const originalScript = 'Máy Flyco lưỡi 3D chống nước IPX7';
      const result = await synthesizeSpeechWithTtsAdapter({
        input: originalScript,
        providerMode: 'local-free',
        localBaseUrl: 'http://127.0.0.1:5050',
        voice: 'nova',
        speed: 1.05,
        storageOverride: createFakeStorage(),
        fetchImpl: v2Fetch,
        fallbackMode: 'never',
      });

      expect(v2Fetch).toHaveBeenCalledTimes(1);
      expect(result.audioData.byteLength).toBe(mp3Bytes.byteLength);
      expect(result.mimeType).toBe('audio/mpeg');
      expect(result.wordTimings).toBeDefined();
      // Preserves exact original clean typography ("Flyco", "3D", "IPX7") while riding real 0..2.8s speech span
      expect(result.wordTimings!.map((w) => w.text)).toEqual([
        'Máy',
        'Flyco',
        'lưỡi',
        '3D',
        'chống',
        'nước',
        'IPX7',
      ]);
      expect(result.wordTimings![0]!.startSec).toBe(0);
      expect(result.wordTimings!.at(-1)!.endSec).toBeCloseTo(2.8, 2);

      // Direct alignWordTimingsToOriginalScript helper sanity check
      const aligned = alignWordTimingsToOriginalScript(
        [
          { text: 'ba', startSec: 0, endSec: 0.4 },
          { text: 'đê', startSec: 0.4, endSec: 0.8 },
        ],
        '3D',
      );
      expect(aligned).toEqual([{ text: '3D', startSec: 0, endSec: 0.8 }]);
    });

    it('falls back seamlessly to /v1/audio/speech when legacy local server returns 404 for /speech-with-timings', async () => {
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const calledUrls: string[] = [];
      const legacyFetch = vi.fn<typeof fetch>(async (url) => {
        calledUrls.push(String(url));
        if (String(url).endsWith('/audio/speech-with-timings')) {
          return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 });
        }
        return new Response(mp3Bytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
      });

      const result = await synthesizeSpeechWithTtsAdapter({
        input: 'Kiểm tra fallback 404 về server v1.',
        providerMode: 'local-free',
        localBaseUrl: 'http://127.0.0.1:5050/v1',
        storageOverride: createFakeStorage(),
        fetchImpl: legacyFetch,
        fallbackMode: 'never',
      });

      expect(calledUrls).toEqual([
        'http://127.0.0.1:5050/v1/audio/speech-with-timings',
        'http://127.0.0.1:5050/v1/audio/speech',
      ]);
      expect(result.audioData.byteLength).toBe(mp3Bytes.byteLength);
      expect(result.wordTimings).toBeUndefined();
    });
  });

  describe('TASK-023: Resilient TTS Retry, Sentence-Scoped Alignment & Audio Duration Calibration', () => {
    it('retries automatically on transient HTTP 500 (attempt 1 -> 500, attempt 2 -> 200) and never retries HTTP 400/401/403', async () => {
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
      const audioBase64 = btoa(String.fromCharCode(...mp3Bytes));

      let attempts = 0;
      const flakyFetch = vi.fn<typeof fetch>(async () => {
        attempts += 1;
        if (attempts === 1) {
          return new Response(JSON.stringify({ detail: 'ConnectionClosedBeforeAudio 1006' }), {
            status: 500,
          });
        }
        return new Response(
          JSON.stringify({
            audioBase64,
            mimeType: 'audio/mpeg',
            durationSec: 2.0,
            timings: [
              { text: 'Xin', startSec: 0, endSec: 0.5 },
              { text: 'chào', startSec: 0.5, endSec: 1.2 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const result = await synthesizeSpeechWithTtsAdapter({
        input: 'Xin chào',
        providerMode: 'local-free',
        localBaseUrl: 'http://127.0.0.1:5050/v1',
        storageOverride: createFakeStorage(),
        fetchImpl: flakyFetch,
        fallbackMode: 'never',
        retryDelayMs: 0,
      });

      expect(attempts).toBe(2);
      expect(result.audioData.byteLength).toBe(mp3Bytes.byteLength);
      expect(result.wordTimings).toHaveLength(2);

      // Non-retryable 401 must fail immediately without retry
      let authAttempts = 0;
      const authFetch = vi.fn<typeof fetch>(async () => {
        authAttempts += 1;
        return new Response(JSON.stringify({ error: { message: 'Invalid key' } }), { status: 401 });
      });
      await expect(
        synthesizeSpeechWithTtsAdapter({
          input: 'Test auth fail',
          providerMode: 'byok-cloud',
          provider: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-bad' },
          storageOverride: createFakeStorage(),
          fetchImpl: authFetch,
          fallbackMode: 'never',
          retryDelayMs: 0,
        }),
      ).rejects.toMatchObject({ code: 'auth', status: 401, retryable: false });
      expect(authAttempts).toBe(1);
    });

    it('keeps Flyco/IPX7 phonetic expansion scoped inside sentence 1 without drifting sentence 2, and calibrates to decoded audio duration', () => {
      // Sentence 1 expands "Flyco" (2 tokens) + "IPX7" (4 tokens) = 9 spoken tokens (0.0s..2.5s),
      // followed by a natural sentence pause (2.5s..2.9s), then Sentence 2 (2.9s..4.4s, 5 exact tokens).
      const rawTimings = [
        { text: 'máy', startSec: 0.0, endSec: 0.25 },
        { text: 'flai', startSec: 0.25, endSec: 0.5 },
        { text: 'cô', startSec: 0.5, endSec: 0.75 },
        { text: 'chống', startSec: 0.75, endSec: 1.05 },
        { text: 'nước', startSec: 1.05, endSec: 1.35 },
        { text: 'ai', startSec: 1.35, endSec: 1.6 },
        { text: 'pi', startSec: 1.6, endSec: 1.9 },
        { text: 'ích', startSec: 1.9, endSec: 2.2 },
        { text: 'bảy', startSec: 2.2, endSec: 2.5 },
        // Sentence 2 starts cleanly at 2.9s
        { text: 'cạo', startSec: 2.9, endSec: 3.2 },
        { text: 'rất', startSec: 3.2, endSec: 3.5 },
        { text: 'êm', startSec: 3.5, endSec: 3.8 },
        { text: 'mỗi', startSec: 3.8, endSec: 4.1 },
        { text: 'sáng', startSec: 4.1, endSec: 4.4 },
      ];

      const originalScript = 'Máy Flyco chống nước IPX7. Cạo rất êm mỗi sáng.';
      const aligned = alignWordTimingsToOriginalScript(rawTimings, originalScript);

      expect(aligned.map((w) => w.text)).toEqual([
        'Máy',
        'Flyco',
        'chống',
        'nước',
        'IPX7.',
        'Cạo',
        'rất',
        'êm',
        'mỗi',
        'sáng.',
      ]);
      // Sentence 2 ("Cạo".."sáng.") must stay locked to its exact 2.9s..4.4s real spoken window (zero drift!)
      expect(aligned[5]!.text).toBe('Cạo');
      expect(aligned[5]!.startSec).toBeCloseTo(2.9, 2);
      expect(aligned[9]!.text).toBe('sáng.');
      expect(aligned[9]!.endSec).toBeCloseTo(4.4, 2);

      // Calibrating to real decoded MP3 duration (e.g. 5.5s vs 4.4s) stretches smoothly to end at 5.5s
      const calibrated = calibrateWordTimingsToAudioDuration(aligned, 5.5);
      expect(calibrated).toHaveLength(aligned.length);
      expect(calibrated[0]!.startSec).toBe(0);
      expect(calibrated.at(-1)!.endSec).toBeCloseTo(5.5, 2);
      expect(calibrated[5]!.startSec).toBeCloseTo(2.9 * (5.5 / 4.4), 2);
    });
  });

  describe('TASK-024: Repo-Embedded Cloud TTS Auto-Connect & Endpoint Resolution', () => {
    it('resolves default TTS endpoint cleanly between public cloud and local-free', () => {
      const localDefault = resolveDefaultTtsEndpoint('');
      expect(localDefault).toEqual({
        baseUrl: 'http://127.0.0.1:5050/v1',
        providerMode: 'local-free',
        isPublicCloud: false,
      });

      const cloudDefault = resolveDefaultTtsEndpoint('https://demo-tts.onrender.com/v1');
      expect(cloudDefault).toEqual({
        baseUrl: 'https://demo-tts.onrender.com/v1',
        providerMode: 'local-free',
        isPublicCloud: true,
      });

      expect(
        isProjectPublicTtsUrl(
          'https://demo-tts.onrender.com/v1/audio/speech',
          'https://demo-tts.onrender.com/v1',
        ),
      ).toBe(true);
      expect(
        isProjectPublicTtsUrl('https://api.openai.com/v1', 'https://demo-tts.onrender.com/v1'),
      ).toBe(false);
    });

    it('autoConnectAndWakeTtsServer fails over seamlessly between Cloud HTTPS and Local 127.0.0.1:5050', async () => {
      // Case 1: Cloud server is offline -> automatically connects to running local 127.0.0.1:5050
      const probedOrigins1: string[] = [];
      const cloudDownLocalUpFetch = vi.fn<typeof fetch>(async (url) => {
        const str = String(url);
        probedOrigins1.push(str);
        if (str.startsWith('https://demo-tts.onrender.com')) {
          throw new TypeError('Cloud sleeping / unreachable');
        }
        return new Response(
          JSON.stringify({
            status: 'ok',
            version: 2.1,
            supportsTimings: true,
            voices: ['nova', 'shimmer', 'alloy', 'onyx', 'echo', 'fable'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const fallbackLocal = await autoConnectAndWakeTtsServer('https://demo-tts.onrender.com/v1', {
        publicCloudBaseUrl: 'https://demo-tts.onrender.com/v1',
        localBaseUrl: 'http://127.0.0.1:5050/v1',
        fetchImpl: cloudDownLocalUpFetch,
      });
      expect(fallbackLocal.ok).toBe(true);
      expect(fallbackLocal.source).toBe('local');
      expect(fallbackLocal.activeBaseUrl).toBe('http://127.0.0.1:5050/v1');
      expect(fallbackLocal.voices).toHaveLength(6);
      expect(probedOrigins1).toEqual(['https://demo-tts.onrender.com/', 'http://127.0.0.1:5050/']);

      // Case 2: Local 127.0.0.1:5050 is not running -> automatically wakes & switches to Cloud HTTPS
      const probedOrigins2: string[] = [];
      const localDownCloudUpFetch = vi.fn<typeof fetch>(async (url) => {
        const str = String(url);
        probedOrigins2.push(str);
        if (str.startsWith('http://127.0.0.1:5050')) {
          throw new TypeError('Connection refused');
        }
        return new Response(
          JSON.stringify({
            status: 'ok',
            version: 2.1,
            supportsTimings: true,
            voices: ['nova', 'onyx'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const fallbackCloud = await autoConnectAndWakeTtsServer('http://127.0.0.1:5050/v1', {
        publicCloudBaseUrl: 'https://demo-tts.onrender.com/v1',
        localBaseUrl: 'http://127.0.0.1:5050/v1',
        fetchImpl: localDownCloudUpFetch,
      });
      expect(fallbackCloud.ok).toBe(true);
      expect(fallbackCloud.source).toBe('public-cloud');
      expect(fallbackCloud.activeBaseUrl).toBe('https://demo-tts.onrender.com/v1');
      expect(probedOrigins2).toEqual(['http://127.0.0.1:5050/', 'https://demo-tts.onrender.com/']);
    });
  });

  describe('TASK-025: Real-Time Codec Priority (vp8,opus first) & Safe Bitrate Defaults', () => {
    it('prioritizes vp8,opus -> h264,opus -> vp9,opus -> video/webm when hasAudio is true and never selects video-only avc1', () => {
      expect(DEFAULT_BATCH_RENDER_FPS).toBe(25);
      expect(DEFAULT_VIDEO_BITS_PER_SECOND).toBe(3_500_000);

      class MockCanvas {}
      (MockCanvas.prototype as unknown as { captureStream: () => void }).captureStream = vi.fn();
      vi.stubGlobal('window', globalThis);
      vi.stubGlobal('HTMLCanvasElement', MockCanvas);

      // 1. Prefers vp8,opus over vp9,opus and h264,opus for zero-drop batch stability
      vi.stubGlobal('MediaRecorder', {
        isTypeSupported: vi.fn(
          (mime: string) =>
            mime === 'video/webm;codecs=vp9,opus' ||
            mime === 'video/webm;codecs=h264,opus' ||
            mime === 'video/webm;codecs=vp8,opus' ||
            mime === 'video/webm',
        ),
      });
      expect(pickRecorderMimeType('webm', { hasAudio: true })).toBe('video/webm;codecs=vp8,opus');

      // 2. Falls back to h264,opus before vp9,opus when vp8,opus is unavailable
      vi.stubGlobal('MediaRecorder', {
        isTypeSupported: vi.fn(
          (mime: string) =>
            mime === 'video/webm;codecs=h264,opus' ||
            mime === 'video/webm;codecs=vp9,opus' ||
            mime === 'video/webm',
        ),
      });
      expect(pickRecorderMimeType('webm', { hasAudio: true })).toBe('video/webm;codecs=h264,opus');

      // 3. Falls back to vp9,opus only when neither vp8,opus nor h264,opus is supported
      vi.stubGlobal('MediaRecorder', {
        isTypeSupported: vi.fn(
          (mime: string) => mime === 'video/webm;codecs=vp9,opus' || mime === 'video/webm',
        ),
      });
      expect(pickRecorderMimeType('webm', { hasAudio: true })).toBe('video/webm;codecs=vp9,opus');

      // 4. Never selects video-only avc1 when hasAudio is true
      vi.stubGlobal('MediaRecorder', {
        isTypeSupported: vi.fn(
          (mime: string) =>
            mime === 'video/mp4;codecs=avc1' || mime === 'video/webm;codecs=vp8,opus',
        ),
      });
      expect(pickRecorderMimeType('mp4', { hasAudio: true })).toBe('video/webm;codecs=vp8,opus');
    });
  });
});
