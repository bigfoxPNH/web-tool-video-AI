import { describe, expect, it, vi } from 'vitest';

import {
  AI_BYOK_SESSION_KEY,
  DEFAULT_AI_PROVIDER_CONFIG,
  ScriptGeneratorError,
  clearAiProviderConfig,
  generateScriptsWithAiAdapter,
  loadAiProviderConfig,
  saveAiProviderConfig,
  type AiProviderConfig,
  type AiScriptBrief,
} from '../../src/adapters/scriptGeneratorAdapter';
import { FIXTURE_BATCH_CONFIG, FIXTURE_SOURCE_ASSET } from '../../src/domain/fixtures';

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

const SAMPLE_PROVIDER: AiProviderConfig = {
  baseUrl: 'https://api.openai.com/v1/',
  model: 'gpt-4o-mini',
  apiKey: 'sk-test-secret-key-do-not-leak',
};

const SAMPLE_BRIEF: AiScriptBrief = {
  productName: 'Bình giữ nhiệt inox 316',
  usp: 'Giữ lạnh 24h, không đọng sương',
  targetAudience: 'Nhân viên văn phòng',
  tone: 'direct-sales',
  count: 2,
};

function makeChatResponse(content: string, status = 200): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('scriptGeneratorAdapter (TASK-008 BYOK)', () => {
  it('calls OpenAI-compatible /chat/completions with json_object and validates returned scripts', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeChatResponse(
        JSON.stringify({
          scripts: [
            {
              title: 'Góc nhìn tiết kiệm mỗi sáng',
              hook: 'Ngưng mua trà sữa tốn 50k mỗi ngày!',
              body: 'Bình inox 316 giữ lạnh suốt 24 giờ. Không đọng sương trên bàn làm việc.',
              caption: 'Bấm giỏ hàng nhận ưu đãi ngay',
              startOffsetSec: 2,
              overlay: {
                position: 'bottom',
                backdropStyle: 'solid-pill',
                textColor: '#ffffff',
                fontScale: 1,
                backgroundOpacity: 0.6,
              },
            },
            {
              title: 'Góc nhìn dân văn phòng',
              hook: 'Bàn làm việc ướt vì ly đá tan?',
              body: 'Đổi sang bình 2 lớp chân không. Gọn nhẹ và sạch sẽ cả ngày.',
              caption: 'Đặt ngay hôm nay freeship',
              startOffsetSec: 8,
              overlay: {
                position: 'center',
                backdropStyle: 'outline-shadow',
                textColor: '#ffe58f',
                fontScale: 1.1,
                backgroundOpacity: 0.5,
              },
            },
          ],
        }),
      ),
    );

    const result = await generateScriptsWithAiAdapter({
      provider: SAMPLE_PROVIDER,
      brief: SAMPLE_BRIEF,
      config: FIXTURE_BATCH_CONFIG,
      source: FIXTURE_SOURCE_ASSET,
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${SAMPLE_PROVIDER.apiKey}`,
    );

    const parsedBody = JSON.parse(String(init?.body)) as {
      model: string;
      response_format: { type: string };
    };
    expect(parsedBody.model).toBe('gpt-4o-mini');
    expect(parsedBody.response_format).toEqual({ type: 'json_object' });

    expect(result.scripts).toHaveLength(2);
    expect(result.scripts[0]?.slotIndex).toBe(0);
    expect(result.scripts[1]?.slotIndex).toBe(1);
    expect(result.scripts[1]?.overlay.backdropStyle).toBe('outline-shadow');
  });

  it('clamps AI startTimeSec/startOffsetSec overflowing source.durationSec and fills overlay defaults', async () => {
    // Source duration = 18s, clipDurationSec = 6s => valid startOffsetSec must be clamped to [0, 12]
    const fetchMock = vi.fn<typeof fetch>(async () =>
      makeChatResponse(
        '```json\n' +
          JSON.stringify({
            scripts: [
              {
                title: 'Biến thể vượt thời gian',
                hook: 'Hook test clamp trên',
                body: 'Nội dung test vượt thời lượng.',
                caption: 'CTA 1',
                startTimeSec: 99,
                overlayStyle: { position: 'invalid-pos', backdropStyle: 'unknown-style' },
              },
              {
                title: 'Biến thể âm thời gian',
                hook: 'Hook test clamp dưới',
                body: 'Nội dung test giá trị âm.',
                caption: 'CTA 2',
                startOffsetSec: -5,
              },
            ],
          }) +
          '\n```',
      ),
    );

    const result = await generateScriptsWithAiAdapter({
      provider: {
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen2.5:7b',
        apiKey: '', // Ollama local allowed without key
      },
      brief: SAMPLE_BRIEF,
      config: FIXTURE_BATCH_CONFIG,
      source: FIXTURE_SOURCE_ASSET,
      fetchImpl: fetchMock,
    });

    expect(result.scripts[0]?.startOffsetSec).toBe(12);
    expect(result.scripts[0]?.overlay.position).toBe('bottom');
    expect(result.scripts[0]?.overlay.backdropStyle).toBe('solid-pill');
    expect(result.scripts[1]?.startOffsetSec).toBe(0);
    expect(result.scripts[1]?.overlay.backdropStyle).toBe('solid-pill');
  });

  it('maps HTTP 401, 429 and 500 errors cleanly without leaking the API key', async () => {
    const authFetch = vi.fn<typeof fetch>(
      async () => new Response('Unauthorized', { status: 401 }),
    );
    await expect(
      generateScriptsWithAiAdapter({
        provider: SAMPLE_PROVIDER,
        brief: SAMPLE_BRIEF,
        config: FIXTURE_BATCH_CONFIG,
        source: FIXTURE_SOURCE_ASSET,
        fetchImpl: authFetch,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ScriptGeneratorError &&
        err.code === 'auth' &&
        err.status === 401 &&
        !err.message.includes(SAMPLE_PROVIDER.apiKey)
      );
    });

    const rateLimitFetch = vi.fn<typeof fetch>(
      async () => new Response('Too many', { status: 429 }),
    );
    await expect(
      generateScriptsWithAiAdapter({
        provider: SAMPLE_PROVIDER,
        brief: SAMPLE_BRIEF,
        config: FIXTURE_BATCH_CONFIG,
        source: FIXTURE_SOURCE_ASSET,
        fetchImpl: rateLimitFetch,
      }),
    ).rejects.toMatchObject({ code: 'rate-limit', status: 429 });

    const serverFetch = vi.fn<typeof fetch>(async () => new Response('Boom', { status: 500 }));
    await expect(
      generateScriptsWithAiAdapter({
        provider: SAMPLE_PROVIDER,
        brief: SAMPLE_BRIEF,
        config: FIXTURE_BATCH_CONFIG,
        source: FIXTURE_SOURCE_ASSET,
        fetchImpl: serverFetch,
      }),
    ).rejects.toMatchObject({ code: 'server', status: 500 });
  });

  it('handles malformed JSON and rejects scripts violating DATA-CONTRACT', async () => {
    const badJsonFetch = vi.fn<typeof fetch>(async () => makeChatResponse('not-valid-json{{{'));
    await expect(
      generateScriptsWithAiAdapter({
        provider: SAMPLE_PROVIDER,
        brief: SAMPLE_BRIEF,
        config: FIXTURE_BATCH_CONFIG,
        source: FIXTURE_SOURCE_ASSET,
        fetchImpl: badJsonFetch,
      }),
    ).rejects.toMatchObject({ code: 'invalid-json' });

    const emptyContentFetch = vi.fn<typeof fetch>(async () =>
      makeChatResponse(
        JSON.stringify({
          scripts: [
            { title: 'Slot rỗng', hook: '', body: '', caption: '' },
            { title: 'Slot hợp lệ', hook: 'Có hook', body: '', caption: '' },
          ],
        }),
      ),
    );
    await expect(
      generateScriptsWithAiAdapter({
        provider: SAMPLE_PROVIDER,
        brief: SAMPLE_BRIEF,
        config: FIXTURE_BATCH_CONFIG,
        source: FIXTURE_SOURCE_ASSET,
        fetchImpl: emptyContentFetch,
      }),
    ).rejects.toMatchObject({ code: 'contract-violation' });
  });

  it('aborts cleanly via AbortSignal both pre-aborted and mid-flight', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      generateScriptsWithAiAdapter({
        provider: SAMPLE_PROVIDER,
        brief: SAMPLE_BRIEF,
        config: FIXTURE_BATCH_CONFIG,
        source: FIXTURE_SOURCE_ASSET,
        signal: preAborted.signal,
      }),
    ).rejects.toMatchObject({ code: 'aborted' });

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

    const promise = generateScriptsWithAiAdapter({
      provider: SAMPLE_PROVIDER,
      brief: SAMPLE_BRIEF,
      config: FIXTURE_BATCH_CONFIG,
      source: FIXTURE_SOURCE_ASSET,
      signal: midController.signal,
      fetchImpl: hangingFetch,
    });
    midController.abort();

    await expect(promise).rejects.toMatchObject({ code: 'aborted' });
  });

  it('stores and clears BYOK credentials in sessionStorage only', () => {
    const fakeSession = createFakeStorage();
    expect(loadAiProviderConfig(fakeSession)).toEqual(DEFAULT_AI_PROVIDER_CONFIG);

    saveAiProviderConfig(SAMPLE_PROVIDER, fakeSession);
    expect(fakeSession.getItem(AI_BYOK_SESSION_KEY)).not.toBeNull();
    expect(loadAiProviderConfig(fakeSession).apiKey).toBe(SAMPLE_PROVIDER.apiKey);

    clearAiProviderConfig(fakeSession);
    expect(fakeSession.getItem(AI_BYOK_SESSION_KEY)).toBeNull();
    expect(loadAiProviderConfig(fakeSession).apiKey).toBe('');
  });
});
