/**
 * TASK-009: AI Voiceover Text-to-Speech (TTS) Adapter — OpenAI-compatible BYOK.
 *
 * Security & Architecture Rules (docs/SECURITY.md, AGENTS.md):
 *  - Pure TypeScript, zero React / Ant Design imports.
 *  - Reuses BYOK credentials stored ONLY in `sessionStorage` (`AI_BYOK_SESSION_KEY`).
 *  - NEVER writes API keys to `localStorage` or echoes keys in error messages.
 *  - Supports instant request cancellation via `AbortSignal`.
 *  - Decodes returned audio with `AudioContext.decodeAudioData()` in browsers to
 *    measure accurate `audioDurationSec` (closing `AudioContext` in `finally`).
 *  - Provides a deterministic offline / Node / jsdom fallback returning valid
 *    silent WAV bytes and word-rate duration estimation.
 */
import { DEFAULT_VOICE_CONFIG, LIMITS, type TtsVoice } from '../domain/contracts';
import { countWords } from '../domain/validators';
import {
  AI_BYOK_SESSION_KEY,
  loadAiProviderConfig,
  type AiProviderConfig,
} from './scriptGeneratorAdapter';

export { AI_BYOK_SESSION_KEY };

export type TtsFallbackMode = 'auto' | 'always' | 'never';

export interface TtsSynthesizeRequest {
  /** Text narration to synthesize into speech. */
  input: string;
  /** OpenAI-compatible TTS model (default `'tts-1'`). */
  model?: string;
  /** Voice preset (default `'nova'`). */
  voice?: TtsVoice;
  /** Playback speed multiplier (default `1.05`). */
  speed?: number;
  /** Optional BYOK provider override; defaults to `loadAiProviderConfig()` from `sessionStorage`. */
  provider?: Partial<AiProviderConfig>;
  /** Optional sessionStorage override for deterministic tests. */
  storageOverride?: Storage | null;
  /** Cancellation signal. */
  signal?: AbortSignal;
  /** Optional fetch implementation override for unit tests. */
  fetchImpl?: typeof fetch;
  /**
   * Controls offline / jsdom / Node fallback:
   * - `'auto'` (default): uses fallback when offline or in Node/jsdom without explicit `fetchImpl`.
   * - `'always'`: always returns synthetic fallback audio.
   * - `'never'`: always performs a real HTTP request to `{baseUrl}/audio/speech`.
   */
  fallbackMode?: TtsFallbackMode;
}

export interface TtsSynthesizeResult {
  /** Raw encoded audio bytes (MP3 from API or valid PCM WAV in fallback mode). */
  audioData: ArrayBuffer;
  mimeType: string;
  /** Measured (or estimated in fallback) duration of the voiceover in seconds. */
  audioDurationSec: number;
  /** `true` when produced by offline / Node / jsdom fallback. */
  isFallback: boolean;
  model: string;
  voice: TtsVoice;
  speed: number;
}

export type TtsErrorCode =
  'invalid-config' | 'auth' | 'rate-limit' | 'server' | 'network' | 'invalid-audio' | 'aborted';

export class TtsAdapterError extends Error {
  readonly code: TtsErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: TtsErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'TtsAdapterError';
    this.code = code;
    this.status = options.status;
    this.retryable =
      options.retryable ?? (code === 'rate-limit' || code === 'server' || code === 'network');
  }
}

// ─── Pure Helpers ─────────────────────────────────────────────────────────────

const BASE_WORDS_PER_SECOND = 2.6;
const MIN_ESTIMATED_DURATION_SEC = 1.0;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';
  } catch {
    return false;
  }
}

function isAbortLike(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function isNodeOrJsdomEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return true;
  }
  return /jsdom|happy-dom/i.test(navigator.userAgent);
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Estimates spoken duration (in seconds) from Vietnamese/English word count and playback speed.
 */
export function estimateSpeechDurationSec(text: string, speed = 1): number {
  const words = countWords(text);
  if (words === 0) return 0;
  const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
  const raw = words / (BASE_WORDS_PER_SECOND * safeSpeed);
  return round3(Math.max(MIN_ESTIMATED_DURATION_SEC, raw));
}

/**
 * Generates a minimal, spec-compliant silent 16-bit mono PCM WAV buffer so
 * offline browsers and Node/jsdom tests receive valid decodable audio bytes.
 */
export function createSilentWavBuffer(durationSec: number, sampleRate = 8000): ArrayBuffer {
  const safeDuration = Math.min(30, Math.max(0.1, Number.isFinite(durationSec) ? durationSec : 1));
  const numSamples = Math.max(1, Math.round(safeDuration * sampleRate));
  const bytesPerSample = 2;
  const dataSize = numSamples * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true); // byte rate
  view.setUint16(32, bytesPerSample, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  // PCM payload remains zero-filled (silence).

  return buffer;
}

/**
 * Decodes audio bytes via `AudioContext.decodeAudioData()` when running in a
 * browser to obtain accurate duration; falls back to word-rate estimation in
 * Node/jsdom or when decoding mock payloads fails.
 */
export async function measureAudioDurationSec(
  audioData: ArrayBuffer,
  fallbackText: string,
  speed: number,
): Promise<number> {
  if (typeof AudioContext !== 'undefined') {
    let audioCtx: AudioContext | null = null;
    try {
      audioCtx = new AudioContext();
      // Pass a detached-safe copy so the caller's `audioData` remains usable for playback/mixing.
      const decoded = await audioCtx.decodeAudioData(audioData.slice(0));
      if (Number.isFinite(decoded.duration) && decoded.duration > 0) {
        return round3(decoded.duration);
      }
    } catch {
      // Fall back to word-rate duration estimation if decode fails (e.g., mocked bytes).
    } finally {
      if (audioCtx) {
        await audioCtx.close().catch(() => undefined);
      }
    }
  }
  return estimateSpeechDurationSec(fallbackText, speed);
}

/** Removes any accidental occurrences of the API key from user-facing error text. */
function redactApiKey(message: string, apiKey: string): string {
  if (!apiKey) return message;
  return message.split(apiKey).join('[REDACTED]');
}

// ─── Main OpenAI-Compatible TTS Adapter ───────────────────────────────────────

export async function synthesizeSpeechWithTtsAdapter(
  req: TtsSynthesizeRequest,
): Promise<TtsSynthesizeResult> {
  const { signal } = req;
  if (signal?.aborted) {
    throw new TtsAdapterError('aborted', 'Đã huỷ yêu cầu tổng hợp giọng đọc AI.', {
      retryable: false,
    });
  }

  const input = req.input.trim();
  const model =
    (req.model ?? DEFAULT_VOICE_CONFIG.ttsModel).trim() || DEFAULT_VOICE_CONFIG.ttsModel;
  const voice: TtsVoice = req.voice ?? DEFAULT_VOICE_CONFIG.voice;
  const rawSpeed = req.speed ?? DEFAULT_VOICE_CONFIG.speechRate;
  const speed = Number.isFinite(rawSpeed)
    ? Math.min(LIMITS.maxSpeechRate, Math.max(LIMITS.minSpeechRate, rawSpeed))
    : DEFAULT_VOICE_CONFIG.speechRate;
  const fallbackMode: TtsFallbackMode = req.fallbackMode ?? 'auto';

  const storedProvider = loadAiProviderConfig(req.storageOverride);
  const baseUrl = (req.provider?.baseUrl ?? storedProvider.baseUrl).trim().replace(/\/+$/u, '');
  const apiKey = (req.provider?.apiKey ?? storedProvider.apiKey).trim();

  const buildFallbackResult = (): TtsSynthesizeResult => {
    const audioDurationSec = estimateSpeechDurationSec(input, speed);
    const audioData = createSilentWavBuffer(Math.max(0.5, audioDurationSec));
    return {
      audioData,
      mimeType: 'audio/wav',
      audioDurationSec,
      isFallback: true,
      model,
      voice,
      speed,
    };
  };

  if (fallbackMode === 'always') {
    return buildFallbackResult();
  }

  // Auto fallback when offline or running in Node/jsdom without a custom fetch mock
  const hasExplicitFetch = typeof req.fetchImpl === 'function';
  if (
    fallbackMode === 'auto' &&
    !hasExplicitFetch &&
    (isBrowserOffline() || isNodeOrJsdomEnvironment() || typeof globalThis.fetch !== 'function')
  ) {
    return buildFallbackResult();
  }

  if (!input) {
    return {
      audioData: createSilentWavBuffer(0.25),
      mimeType: 'audio/wav',
      audioDurationSec: 0,
      isFallback: true,
      model,
      voice,
      speed,
    };
  }

  if (!/^https?:\/\//iu.test(baseUrl)) {
    throw new TtsAdapterError(
      'invalid-config',
      'Base URL TTS không hợp lệ (phải bắt đầu bằng http:// hoặc https://).',
      { retryable: false },
    );
  }
  if (!apiKey && !isLocalEndpoint(baseUrl)) {
    throw new TtsAdapterError(
      'invalid-config',
      'Chưa cấu hình API Key BYOK trong phiên (sessionStorage). Hãy nhập API Key tại Bước 2 (Tạo kịch bản bằng AI) hoặc dùng endpoint localhost.',
      { retryable: false },
    );
  }

  const fetchFn = req.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new TtsAdapterError('network', 'Môi trường hiện tại không hỗ trợ fetch.', {
      retryable: false,
    });
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  let response: Response;
  try {
    response = await fetchFn(`${baseUrl}/audio/speech`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        input,
        voice,
        speed,
        response_format: 'mp3',
      }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted || isAbortLike(err)) {
      throw new TtsAdapterError('aborted', 'Đã huỷ yêu cầu tổng hợp giọng đọc AI.', {
        retryable: false,
        cause: err,
      });
    }
    throw new TtsAdapterError(
      'network',
      redactApiKey(
        'Không kết nối được tới API giọng đọc TTS (kiểm tra Base URL, CORS hoặc kết nối mạng).',
        apiKey,
      ),
      { retryable: true, cause: err },
    );
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new TtsAdapterError(
        'auth',
        redactApiKey(
          `Xác thực API TTS thất bại (HTTP ${response.status}). Vui lòng kiểm tra lại API Key hoặc quyền truy cập model "${model}".`,
          apiKey,
        ),
        { status: response.status, retryable: false },
      );
    }
    if (response.status === 429) {
      throw new TtsAdapterError(
        'rate-limit',
        'API TTS đang giới hạn tần suất hoặc đã hết hạn mức (HTTP 429). Vui lòng thử lại sau.',
        { status: response.status, retryable: true },
      );
    }
    throw new TtsAdapterError(
      'server',
      `API TTS trả về lỗi (HTTP ${response.status}). Vui lòng kiểm tra model "${model}" hoặc thử lại sau.`,
      { status: response.status, retryable: response.status >= 500 },
    );
  }

  let audioData: ArrayBuffer;
  try {
    audioData = await response.arrayBuffer();
  } catch (err) {
    if (signal?.aborted || isAbortLike(err)) {
      throw new TtsAdapterError('aborted', 'Đã huỷ yêu cầu tổng hợp giọng đọc AI.', {
        retryable: false,
        cause: err,
      });
    }
    throw new TtsAdapterError(
      'invalid-audio',
      'Không đọc được dữ liệu âm thanh trả về từ API TTS.',
      {
        retryable: true,
        cause: err,
      },
    );
  }

  if (audioData.byteLength === 0) {
    throw new TtsAdapterError('invalid-audio', 'API TTS trả về dữ liệu âm thanh rỗng.', {
      retryable: true,
    });
  }

  if (signal?.aborted) {
    throw new TtsAdapterError('aborted', 'Đã huỷ yêu cầu tổng hợp giọng đọc AI.', {
      retryable: false,
    });
  }

  const audioDurationSec = await measureAudioDurationSec(audioData, input, speed);
  const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim() || 'audio/mpeg';

  return {
    audioData,
    mimeType,
    audioDurationSec,
    isFallback: false,
    model,
    voice,
    speed,
  };
}
