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
import {
  DEFAULT_CLOUD_TTS_BASE_URL,
  DEFAULT_LOCAL_TTS_BASE_URL,
  DEFAULT_VOICE_CONFIG,
  LIMITS,
  TTS_PROVIDER_MODES,
  TTS_VOICES,
  type TtsProviderMode,
  type TtsVoice,
  type TtsWordTimingContract,
  type VoiceConfigContract,
} from '../domain/contracts';
import { countWords } from '../domain/validators';
import {
  AI_BYOK_SESSION_KEY,
  loadAiProviderConfig,
  type AiProviderConfig,
} from './scriptGeneratorAdapter';

export { AI_BYOK_SESSION_KEY };

export const TTS_SETTINGS_LOCAL_KEY = 'ai-video-batch-studio:tts-settings:v1';

/** Non-secret TTS preferences persisted in `localStorage` across page reloads & new tabs. */
export interface TtsSettings {
  providerMode: TtsProviderMode;
  localBaseUrl: string;
  cloudBaseUrl: string;
  ttsModel: string;
  voice: TtsVoice;
  speed: number;
  fallbackToNoVoiceOnError: boolean;
}

export interface LocalTtsHealthResult {
  ok: boolean;
  voices: string[];
  error?: string;
}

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
  /** TTS backend mode (`'local-free'` never requires BYOK API key; `'byok-cloud'` uses sessionStorage key). */
  providerMode?: TtsProviderMode;
  /** Local OpenAI-compatible server base URL (default `'http://127.0.0.1:5050/v1'`). */
  localBaseUrl?: string;
  /** Cloud BYOK OpenAI-compatible base URL (default `'https://api.openai.com/v1'`). */
  cloudBaseUrl?: string;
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
  /** Optional real per-word timestamps aligned to the original display script (TASK-021). */
  wordTimings?: TtsWordTimingContract[];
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

function resolveLocalStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Loads non-secret TTS settings (`providerMode`, URLs, voice, speed, fallback) from `localStorage`.
 * API keys are NEVER read or written here — they live strictly in `sessionStorage`.
 */
export function loadTtsSettings(
  localStorageOverride?: Storage | null,
): Partial<VoiceConfigContract> | null {
  const store = resolveLocalStorage(localStorageOverride);
  if (!store) return null;
  try {
    const raw = store.getItem(TTS_SETTINGS_LOCAL_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    const result: Partial<VoiceConfigContract> = {};

    if (
      typeof rec.providerMode === 'string' &&
      (TTS_PROVIDER_MODES as readonly string[]).includes(rec.providerMode)
    ) {
      result.providerMode = rec.providerMode as TtsProviderMode;
    }
    if (typeof rec.localBaseUrl === 'string' && rec.localBaseUrl.trim()) {
      result.localBaseUrl = rec.localBaseUrl.trim();
    }
    if (typeof rec.cloudBaseUrl === 'string' && rec.cloudBaseUrl.trim()) {
      result.cloudBaseUrl = rec.cloudBaseUrl.trim();
    }
    if (typeof rec.ttsModel === 'string' && rec.ttsModel.trim()) {
      result.ttsModel = rec.ttsModel.trim();
    }
    if (typeof rec.voice === 'string' && (TTS_VOICES as readonly string[]).includes(rec.voice)) {
      result.voice = rec.voice as TtsVoice;
    }
    const rawSpeed = typeof rec.speed === 'number' ? rec.speed : rec.speechRate;
    if (
      typeof rawSpeed === 'number' &&
      Number.isFinite(rawSpeed) &&
      rawSpeed >= LIMITS.minSpeechRate &&
      rawSpeed <= LIMITS.maxSpeechRate
    ) {
      result.speechRate = rawSpeed;
    }
    if (typeof rec.fallbackToNoVoiceOnError === 'boolean') {
      result.fallbackToNoVoiceOnError = rec.fallbackToNoVoiceOnError;
    }
    return result;
  } catch {
    return null;
  }
}

/**
 * Persists non-secret TTS settings to `localStorage` so reload / new tabs keep user preferences.
 * Secret API keys are strictly excluded and live ONLY in `sessionStorage`.
 */
export function saveTtsSettings(
  config: Partial<VoiceConfigContract>,
  localStorageOverride?: Storage | null,
): void {
  const store = resolveLocalStorage(localStorageOverride);
  if (!store) return;
  const payload: TtsSettings = {
    providerMode: config.providerMode ?? DEFAULT_VOICE_CONFIG.providerMode,
    localBaseUrl: (config.localBaseUrl ?? DEFAULT_VOICE_CONFIG.localBaseUrl).trim(),
    cloudBaseUrl: (config.cloudBaseUrl ?? DEFAULT_VOICE_CONFIG.cloudBaseUrl).trim(),
    ttsModel:
      (config.ttsModel ?? DEFAULT_VOICE_CONFIG.ttsModel).trim() || DEFAULT_VOICE_CONFIG.ttsModel,
    voice: config.voice ?? DEFAULT_VOICE_CONFIG.voice,
    speed: config.speechRate ?? DEFAULT_VOICE_CONFIG.speechRate,
    fallbackToNoVoiceOnError: Boolean(
      config.fallbackToNoVoiceOnError ?? DEFAULT_VOICE_CONFIG.fallbackToNoVoiceOnError,
    ),
  };
  try {
    store.setItem(TTS_SETTINGS_LOCAL_KEY, JSON.stringify(payload));
  } catch {
    /* ignore quota/private-mode errors */
  }
}

/**
 * Recognizes loopback/local URLs (`localhost`, `127.0.0.1`, `[::1]`) that do not require BYOK keys.
 */
export function isLocalhostUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Normalizes a TTS Base URL:
 *  - Strips trailing slashes (and accidental trailing `/audio/speech`).
 *  - Automatically appends `/v1` when the user only enters an origin (e.g. `http://127.0.0.1:5050`).
 */
export function normalizeTtsBaseUrl(baseUrl: string): string {
  const stripped = baseUrl
    .trim()
    .replace(/\/+$/u, '')
    .replace(/\/audio\/speech$/iu, '');
  if (!stripped) return '';
  try {
    const parsed = new URL(stripped);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return stripped;
    }
    if (parsed.pathname === '' || parsed.pathname === '/') {
      return `${parsed.origin}/v1`;
    }
    return stripped;
  } catch {
    return stripped;
  }
}

function safeProviderOrigin(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin;
  } catch {
    return baseUrl;
  }
}

/** Decodes a Base64 string (standard or data-URI prefixed) into a binary `ArrayBuffer`. */
export function decodeBase64ToArrayBuffer(base64Input: string): ArrayBuffer {
  const cleaned = base64Input
    .trim()
    .replace(/^data:[^;]+;base64,/iu, '')
    .replace(/\s+/gu, '');
  if (!cleaned) return new ArrayBuffer(0);
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function parseRawWordTimings(raw: unknown): TtsWordTimingContract[] {
  if (!Array.isArray(raw)) return [];
  const timings: TtsWordTimingContract[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawText =
      typeof rec.text === 'string' ? rec.text : typeof rec.word === 'string' ? rec.word : '';
    const text = rawText.trim();
    const rawStart = typeof rec.startSec === 'number' ? rec.startSec : rec.start;
    const rawEnd = typeof rec.endSec === 'number' ? rec.endSec : rec.end;
    if (
      text &&
      typeof rawStart === 'number' &&
      Number.isFinite(rawStart) &&
      rawStart >= 0 &&
      typeof rawEnd === 'number' &&
      Number.isFinite(rawEnd) &&
      rawEnd > rawStart
    ) {
      timings.push({
        text,
        startSec: round3(rawStart),
        endSec: round3(rawEnd),
      });
    }
  }
  return timings.sort((a, b) => a.startSec - b.startSec);
}

function displayTokenSpeechWeight(token: string): number {
  const core = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!core) return 0.6;
  // Brand / alphanumeric acronyms (e.g. "3D", "IPX7", "Flyco") expand into multiple spoken syllables.
  const hasDigit = /\d/u.test(core);
  const isAllCapsAcronym = /^[A-Z0-9]{2,}$/u.test(core);
  const isForeignBrand =
    /^[A-Za-z]{4,}$/u.test(core) &&
    !/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/iu.test(core);
  let weight: number;
  if (isAllCapsAcronym || hasDigit) {
    weight = Math.max(1.5, Math.min(4, core.length * 0.85));
  } else if (isForeignBrand) {
    weight = Math.max(1.4, Math.min(3, core.length / 2.6));
  } else {
    weight = Math.max(0.85, Math.min(1.6, core.length / 4.2));
  }
  if (/[.!?…;]$/u.test(token)) weight += 0.45;
  else if (/[,:]$/u.test(token)) weight += 0.2;
  return weight;
}

/**
 * Aligns spoken word timings returned by Local TTS Server v2 (which may speak
 * phonetic forms such as `"flai cô"`, `"ba đê"`) back onto the clean display tokens
 * of `originalScript` (`"Flyco"`, `"3D"`, `"IPX7"`), preserving real speech start/end
 * timestamps and natural inter-clause pauses (TASK-021).
 */
export function alignWordTimingsToOriginalScript(
  rawTimings: readonly TtsWordTimingContract[],
  originalScript: string,
): TtsWordTimingContract[] {
  const displayTokens = originalScript.trim().split(/\s+/u).filter(Boolean);
  if (rawTimings.length === 0 || displayTokens.length === 0) return [];

  // Exact 1-to-1 token match: keep original clean typography with exact raw timestamps.
  if (displayTokens.length === rawTimings.length) {
    return displayTokens.map((text, idx) => ({
      text,
      startSec: round3(rawTimings[idx]!.startSec),
      endSec: round3(rawTimings[idx]!.endSec),
    }));
  }

  // Piecewise-linear projection over the real rawTimings curve preserves real TTS pauses & pacing.
  const timeAtRatio = (ratio: number): number => {
    const clamped = Math.min(1, Math.max(0, ratio));
    const n = rawTimings.length;
    if (clamped <= 0) return rawTimings[0]!.startSec;
    if (clamped >= 1) return rawTimings[n - 1]!.endSec;
    const pos = clamped * n;
    const idx = Math.min(n - 1, Math.floor(pos));
    const localFrac = pos - idx;
    const slot = rawTimings[idx]!;
    return slot.startSec + (slot.endSec - slot.startSec) * localFrac;
  };

  const weights = displayTokens.map(displayTokenSpeechWeight);
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || displayTokens.length;

  let cumulative = 0;
  return displayTokens.map((text, idx) => {
    const startRatio = cumulative / totalWeight;
    cumulative += weights[idx]!;
    const endRatio = idx === displayTokens.length - 1 ? 1 : cumulative / totalWeight;
    const startSec = round3(timeAtRatio(startRatio));
    const rawEndSec = round3(timeAtRatio(endRatio));
    const endSec = round3(Math.max(startSec + 0.04, rawEndSec));
    return { text, startSec, endSec };
  });
}

/**
 * Probes the local TTS server origin (e.g. `GET http://127.0.0.1:5050/`) with a 2500ms timeout
 * to verify whether the local uvicorn/FastAPI voice service is live.
 */
export async function checkLocalTtsHealth(
  baseUrl: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<LocalTtsHealthResult> {
  const trimmed = baseUrl.trim();
  let origin: string;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        voices: [],
        error: 'Local URL không hợp lệ (phải bắt đầu bằng http:// hoặc https://).',
      };
    }
    origin = parsed.origin;
  } catch {
    return {
      ok: false,
      voices: [],
      error: 'Local URL không hợp lệ (ví dụ: http://127.0.0.1:5050/v1).',
    };
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return { ok: false, voices: [], error: 'Môi trường hiện tại không hỗ trợ fetch.' };
  }

  const timeoutMs = options.timeoutMs ?? 2500;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchFn(`${origin}/`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        ok: false,
        voices: [],
        error: `Server giọng đọc cục bộ tại ${origin} phản hồi HTTP ${response.status}.`,
      };
    }
    let voices: string[] = [];
    try {
      const payload: unknown = await response.json();
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'voices' in payload &&
        Array.isArray((payload as { voices: unknown }).voices)
      ) {
        voices = (payload as { voices: unknown[] }).voices.filter(
          (item): item is string => typeof item === 'string' && item.trim().length > 0,
        );
      }
    } catch {
      // Non-JSON 200 response still counts as reachable.
    }
    return { ok: true, voices };
  } catch {
    if (timedOut) {
      return {
        ok: false,
        voices: [],
        error: `Quá thời gian chờ (${timeoutMs}ms) khi kiểm tra server giọng đọc cục bộ tại ${origin}. Hãy kiểm tra cửa sổ PowerShell chạy uvicorn đã mở chưa.`,
      };
    }
    if (options.signal?.aborted) {
      return { ok: false, voices: [], error: 'Đã huỷ kiểm tra kết nối server cục bộ.' };
    }
    return {
      ok: false,
      voices: [],
      error: `Không kết nối được server giọng đọc cục bộ tại ${origin}. Hãy kiểm tra cửa sổ PowerShell chạy uvicorn đã mở chưa.`,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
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

  const providerMode = req.providerMode;
  let rawBaseUrl: string;
  let apiKey = '';

  if (providerMode === 'local-free') {
    // Local-free mode NEVER requires BYOK credentials or sessionStorage access.
    rawBaseUrl = req.localBaseUrl ?? req.provider?.baseUrl ?? DEFAULT_LOCAL_TTS_BASE_URL;
  } else if (providerMode === 'byok-cloud') {
    const storedProvider = loadAiProviderConfig(req.storageOverride);
    rawBaseUrl =
      req.cloudBaseUrl ??
      req.provider?.baseUrl ??
      storedProvider.baseUrl ??
      DEFAULT_CLOUD_TTS_BASE_URL;
    apiKey = (req.provider?.apiKey ?? storedProvider.apiKey).trim();
  } else {
    // Legacy callers without explicit providerMode: preserve backward compatibility.
    const storedProvider = loadAiProviderConfig(req.storageOverride);
    rawBaseUrl = req.provider?.baseUrl ?? storedProvider.baseUrl;
    apiKey = (req.provider?.apiKey ?? storedProvider.apiKey).trim();
  }

  const baseUrl = normalizeTtsBaseUrl(rawBaseUrl);
  const isLocalRequest = providerMode === 'local-free' || isLocalhostUrl(baseUrl);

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
  if (!apiKey && !isLocalRequest) {
    throw new TtsAdapterError(
      'invalid-config',
      'Chưa cấu hình API Key BYOK trong phiên (sessionStorage). Hãy nhập API Key ngay tại Mục 3 hoặc chuyển sang chế độ Server Local (miễn phí).',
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
  if (isLocalRequest) {
    headers.Authorization = `Bearer ${apiKey || 'local-free'}`;
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const providerHost = safeProviderHost(baseUrl);
  const providerOrigin = safeProviderOrigin(baseUrl);
  const requestBody = JSON.stringify({
    model,
    input,
    voice,
    speed,
    response_format: 'mp3',
  });

  // TASK-021: For Local TTS Server v2, try `/audio/speech-with-timings` first; fall back cleanly on 404.
  if (isLocalRequest) {
    let timingsResponse: Response;
    try {
      timingsResponse = await fetchFn(`${baseUrl}/audio/speech-with-timings`, {
        method: 'POST',
        headers,
        body: requestBody,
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
        `Không kết nối được server giọng đọc cục bộ tại ${providerOrigin}. Hãy kiểm tra cửa sổ PowerShell chạy uvicorn đã mở chưa.`,
        { retryable: true, cause: err },
      );
    }

    if (timingsResponse.ok) {
      try {
        const jsonPayload = (await timingsResponse.json()) as Record<string, unknown>;
        const audioBase64 =
          typeof jsonPayload.audioBase64 === 'string'
            ? jsonPayload.audioBase64
            : typeof jsonPayload.audio_base64 === 'string'
              ? jsonPayload.audio_base64
              : '';
        const rawTimings = parseRawWordTimings(jsonPayload.timings);
        if (audioBase64) {
          const decodedBytes = decodeBase64ToArrayBuffer(audioBase64);
          if (decodedBytes.byteLength > 0) {
            const payloadMime =
              typeof jsonPayload.mimeType === 'string' && jsonPayload.mimeType.trim()
                ? jsonPayload.mimeType.trim()
                : typeof jsonPayload.mime_type === 'string' && jsonPayload.mime_type.trim()
                  ? jsonPayload.mime_type.trim()
                  : 'audio/mpeg';
            const normalized = ensureDecodableAudioBuffer(decodedBytes, payloadMime);
            const measuredDuration = await measureAudioDurationSec(
              normalized.audioData,
              input,
              speed,
            );
            const alignedTimings = alignWordTimingsToOriginalScript(rawTimings, input);
            const timingEndSec =
              alignedTimings.length > 0 ? alignedTimings[alignedTimings.length - 1]!.endSec : 0;
            const jsonDuration =
              typeof jsonPayload.durationSec === 'number' &&
              Number.isFinite(jsonPayload.durationSec) &&
              jsonPayload.durationSec > 0
                ? round3(jsonPayload.durationSec)
                : 0;
            const audioDurationSec = round3(Math.max(measuredDuration, timingEndSec, jsonDuration));
            return {
              audioData: normalized.audioData,
              mimeType: normalized.mimeType,
              audioDurationSec,
              isFallback: false,
              model,
              voice,
              speed,
              ...(alignedTimings.length > 0 ? { wordTimings: alignedTimings } : {}),
            };
          }
        }
      } catch (parseErr) {
        if (signal?.aborted || isAbortLike(parseErr)) {
          throw new TtsAdapterError('aborted', 'Đã huỷ yêu cầu tổng hợp giọng đọc AI.', {
            retryable: false,
            cause: parseErr,
          });
        }
        // If response wasn't valid speech-with-timings JSON, fall through cleanly to standard `/audio/speech`.
      }
    } else if (timingsResponse.status !== 404) {
      // Non-404 error from local server -> reuse standard HTTP error path by falling through only on 404.
      const detail = await extractHttpErrorDetail(timingsResponse, apiKey);
      const suffix = detail ? ` Chi tiết: ${detail}` : '';
      throw new TtsAdapterError(
        timingsResponse.status === 429 ? 'rate-limit' : 'server',
        `Server TTS cục bộ trả về lỗi (HTTP ${timingsResponse.status} — ${providerHost}).${suffix}`,
        { status: timingsResponse.status, retryable: timingsResponse.status >= 500 },
      );
    }
  }

  let response: Response;
  try {
    response = await fetchFn(`${baseUrl}/audio/speech`, {
      method: 'POST',
      headers,
      body: requestBody,
      signal,
    });
  } catch (err) {
    if (signal?.aborted || isAbortLike(err)) {
      throw new TtsAdapterError('aborted', 'Đã huỷ yêu cầu tổng hợp giọng đọc AI.', {
        retryable: false,
        cause: err,
      });
    }
    if (isLocalRequest) {
      throw new TtsAdapterError(
        'network',
        `Không kết nối được server giọng đọc cục bộ tại ${providerOrigin}. Hãy kiểm tra cửa sổ PowerShell chạy uvicorn đã mở chưa.`,
        { retryable: true, cause: err },
      );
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
