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
 * Checks whether raw audio bytes start with a recognized encoded container header
 * (WAV/RIFF, MP3 ID3/MPEG sync, OGG, FLAC, MP4/M4A, WebM).
 */
export function isEncodedAudioContainer(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  // RIFF....WAVE
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return true;
  }
  // MP3 ID3 tag
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  // MP3 MPEG audio frame sync (0xFF 0xE0..0xFF)
  if (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) return true;
  // OGG ("OggS")
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
    return true;
  }
  // FLAC ("fLaC")
  if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
    return true;
  }
  // WebM / Matroska EBML
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return true;
  }
  // MP4 / M4A ("....ftyp")
  if (
    bytes.byteLength >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return true;
  }
  return false;
}

/** Extracts `rate=24000` from MIME strings like `audio/L16;codec=pcm;rate=24000`. */
export function parseSampleRateFromMime(mimeType: string, fallbackSampleRate = 24_000): number {
  const match = /rate=(\d{4,6})/iu.exec(mimeType);
  if (!match) return fallbackSampleRate;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000 ? parsed : fallbackSampleRate;
}

/**
 * Wraps raw signed little-endian PCM bytes (e.g. Gemini TTS `audio/L16;codec=pcm;rate=24000`)
 * with a standard 44-byte RIFF/WAVE header so `AudioContext.decodeAudioData()` can decode it.
 */
export function wrapRawPcmAsWav(
  pcmBytes: Uint8Array,
  sampleRate = 24_000,
  channels = 1,
  bitsPerSample = 16,
): ArrayBuffer {
  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = pcmBytes.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM linear
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  new Uint8Array(buffer, 44).set(pcmBytes);

  return buffer;
}

/**
 * Guarantees returned TTS bytes are decodable by `AudioContext.decodeAudioData()`:
 *  - Passes encoded MP3/WAV/OGG/FLAC/M4A/WebM straight through.
 *  - Rejects JSON/HTML error payloads mistakenly returned with HTTP 200.
 *  - Wraps raw PCM payloads (such as Gemini TTS `audio/L16;codec=pcm`) in a standard WAV header.
 */
export function ensureDecodableAudioBuffer(
  rawBuffer: ArrayBuffer,
  contentType = '',
): { audioData: ArrayBuffer; mimeType: string; wrappedFromPcm: boolean } {
  const bytes = new Uint8Array(rawBuffer);
  const lowerType = contentType.trim().toLowerCase();
  const baseMime = lowerType.split(';')[0]?.trim() || '';

  if (baseMime === 'application/json' || baseMime === 'text/html' || baseMime === 'text/plain') {
    const snippet = new TextDecoder().decode(bytes.subarray(0, 300)).trim();
    throw new TtsAdapterError(
      'invalid-audio',
      `API TTS trả về ${baseMime} thay vì dữ liệu âm thanh${snippet ? `: ${snippet.slice(0, 140)}` : ''}.`,
      { retryable: false },
    );
  }

  const isExplicitPcm =
    baseMime === 'audio/pcm' ||
    baseMime === 'audio/l16' ||
    baseMime === 'audio/raw' ||
    lowerType.includes('codec=pcm');

  if (!isExplicitPcm && isEncodedAudioContainer(bytes)) {
    return {
      audioData: rawBuffer,
      mimeType: baseMime || 'audio/mpeg',
      wrappedFromPcm: false,
    };
  }

  // Guard against unlabeled JSON/HTML error payloads returned with generic octet-stream.
  if (bytes.byteLength > 2 && (bytes[0] === 0x7b || bytes[0] === 0x3c)) {
    const preview = new TextDecoder().decode(bytes.subarray(0, 200)).trim();
    if (preview.startsWith('{') || preview.startsWith('<')) {
      throw new TtsAdapterError(
        'invalid-audio',
        `Phản hồi TTS không phải dữ liệu âm thanh hợp lệ: ${preview.slice(0, 140)}`,
        { retryable: false },
      );
    }
  }

  const sampleRate = parseSampleRateFromMime(lowerType, 24_000);
  return {
    audioData: wrapRawPcmAsWav(bytes, sampleRate, 1, 16),
    mimeType: 'audio/wav',
    wrappedFromPcm: true,
  };
}

function safeProviderHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

async function extractHttpErrorDetail(response: Response, apiKey: string): Promise<string> {
  try {
    const raw = (await response.text()).trim();
    if (!raw) return '';
    let detail = raw;
    try {
      const parsed = JSON.parse(raw) as {
        error?: { message?: unknown; status?: unknown } | string;
        message?: unknown;
        detail?: unknown;
      };
      if (typeof parsed.error === 'string') {
        detail = parsed.error;
      } else if (parsed.error && typeof parsed.error.message === 'string') {
        detail = parsed.error.message;
      } else if (typeof parsed.message === 'string') {
        detail = parsed.message;
      } else if (typeof parsed.detail === 'string') {
        detail = parsed.detail;
      }
    } catch {
      /* keep raw text snippet */
    }
    return redactApiKey(detail.replace(/\s+/gu, ' ').slice(0, 180), apiKey);
  } catch {
    return '';
  }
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

  const providerHost = safeProviderHost(baseUrl);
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
    const causeMsg = err instanceof Error && err.message ? ` (${err.message})` : '';
    throw new TtsAdapterError(
      'network',
      redactApiKey(
        `Không kết nối được tới ${providerHost}/audio/speech — có thể do chặn CORS từ trình duyệt, sai Base URL hoặc mất mạng${causeMsg}.`,
        apiKey,
      ),
      { retryable: true, cause: err },
    );
  }

  if (!response.ok) {
    const detail = await extractHttpErrorDetail(response, apiKey);
    const suffix = detail ? ` Chi tiết: ${detail}` : '';
    if (response.status === 401 || response.status === 403) {
      throw new TtsAdapterError(
        'auth',
        redactApiKey(
          `Xác thực API TTS thất bại (HTTP ${response.status} — ${providerHost}). Kiểm tra lại API Key hoặc quyền truy cập model "${model}".${suffix}`,
          apiKey,
        ),
        { status: response.status, retryable: false },
      );
    }
    if (response.status === 400) {
      throw new TtsAdapterError(
        'invalid-config',
        `Yêu cầu TTS không hợp lệ (HTTP 400 — ${providerHost}, model "${model}", giọng "${voice}").${suffix}`,
        { status: response.status, retryable: false },
      );
    }
    if (response.status === 404) {
      throw new TtsAdapterError(
        'invalid-config',
        `Endpoint ${providerHost}/audio/speech hoặc model "${model}" không tồn tại (HTTP 404). Hãy dùng nhà cung cấp hỗ trợ OpenAI /audio/speech (như OpenAI hoặc proxy tương thích).${suffix}`,
        { status: response.status, retryable: false },
      );
    }
    if (response.status === 429) {
      throw new TtsAdapterError(
        'rate-limit',
        `API TTS đang giới hạn tần suất hoặc hết hạn mức (HTTP 429 — ${providerHost}).${suffix}`,
        { status: response.status, retryable: true },
      );
    }
    throw new TtsAdapterError(
      'server',
      `API TTS trả về lỗi (HTTP ${response.status} — ${providerHost}, model "${model}").${suffix}`,
      { status: response.status, retryable: response.status >= 500 },
    );
  }

  let rawAudioData: ArrayBuffer;
  try {
    rawAudioData = await response.arrayBuffer();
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

  if (rawAudioData.byteLength === 0) {
    throw new TtsAdapterError('invalid-audio', 'API TTS trả về dữ liệu âm thanh rỗng.', {
      retryable: true,
    });
  }

  if (signal?.aborted) {
    throw new TtsAdapterError('aborted', 'Đã huỷ yêu cầu tổng hợp giọng đọc AI.', {
      retryable: false,
    });
  }

  const rawContentType = response.headers.get('content-type') ?? 'audio/mpeg';
  const normalized = ensureDecodableAudioBuffer(rawAudioData, rawContentType);
  const audioDurationSec = await measureAudioDurationSec(normalized.audioData, input, speed);

  return {
    audioData: normalized.audioData,
    mimeType: normalized.mimeType,
    audioDurationSec,
    isFallback: false,
    model,
    voice,
    speed,
  };
}
