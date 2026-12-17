/**
 * TASK-008: AI Script & Hook Generator Adapter (OpenAI-compatible BYOK).
 *
 * Security & Architecture Rules (docs/SECURITY.md, AGENTS.md):
 *  - Pure TypeScript, zero React/Ant Design imports.
 *  - API keys are NEVER written to `localStorage`, `.env`, or `DRAFT_STORAGE_KEY`.
 *  - BYOK credentials live ONLY in `sessionStorage` (cleared when the browser tab closes)
 *    and can be wiped immediately via `clearAiProviderConfig()`.
 *  - Every AI response is normalized, clamped to `source.durationSec`, assigned safe
 *    overlay defaults, and MUST pass `validateVideoScriptList()` before returning.
 */
import {
  DEFAULT_OVERLAY_STYLE,
  LIMITS,
  OVERLAY_BACKDROP_STYLES,
  OVERLAY_POSITIONS,
  type BatchConfigContract,
  type OverlayBackdropStyle,
  type OverlayPosition,
  type SourceAssetContract,
  type ValidationIssue,
  type VideoScriptItem,
} from '../domain/contracts';
import { isRecord, validateVideoScriptList } from '../domain/validators';

export const AI_BYOK_SESSION_KEY = 'ai-video-batch-studio:ai-byok:session';

export const AI_TONES = ['direct-sales', 'experience-review', 'mistake-warning'] as const;
export type AiTone = (typeof AI_TONES)[number];

export const AI_TONE_LABELS: Record<AiTone, string> = {
  'direct-sales': 'Bán hàng trực diện',
  'experience-review': 'Review trải nghiệm',
  'mistake-warning': 'Cảnh báo sai lầm',
};

export interface AiProviderConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
}

export const DEFAULT_AI_PROVIDER_CONFIG: Readonly<AiProviderConfig> = Object.freeze({
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  apiKey: '',
});

export interface AiScriptBrief {
  productName: string;
  usp: string;
  targetAudience: string;
  tone: AiTone;
  count: number;
}

export interface GenerateScriptsRequest {
  provider: AiProviderConfig;
  brief: AiScriptBrief;
  config: Pick<BatchConfigContract, 'clipDurationSec' | 'aspectRatio'>;
  source: Pick<SourceAssetContract, 'durationSec'> | null;
  signal?: AbortSignal;
  /** Optional fetch override for deterministic unit tests. */
  fetchImpl?: typeof fetch;
}

export interface GenerateScriptsResult {
  scripts: VideoScriptItem[];
  warnings: ValidationIssue[];
  model: string;
}

export type ScriptGeneratorErrorCode =
  | 'invalid-config'
  | 'auth'
  | 'rate-limit'
  | 'server'
  | 'network'
  | 'invalid-json'
  | 'contract-violation'
  | 'aborted';

export class ScriptGeneratorError extends Error {
  readonly code: ScriptGeneratorErrorCode;
  readonly status?: number;
  readonly issues: ValidationIssue[];

  constructor(
    code: ScriptGeneratorErrorCode,
    message: string,
    options: { status?: number; issues?: ValidationIssue[]; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'ScriptGeneratorError';
    this.code = code;
    this.status = options.status;
    this.issues = options.issues ?? [];
  }
}

// ─── BYOK Session Storage (sessionStorage ONLY — never localStorage) ──────────

function resolveSessionStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadAiProviderConfig(storageOverride?: Storage | null): AiProviderConfig {
  const store = resolveSessionStorage(storageOverride);
  if (!store) return { ...DEFAULT_AI_PROVIDER_CONFIG };
  try {
    const raw = store.getItem(AI_BYOK_SESSION_KEY);
    if (!raw) return { ...DEFAULT_AI_PROVIDER_CONFIG };
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_AI_PROVIDER_CONFIG };
    return {
      baseUrl:
        typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
          ? parsed.baseUrl.trim()
          : DEFAULT_AI_PROVIDER_CONFIG.baseUrl,
      model:
        typeof parsed.model === 'string' && parsed.model.trim()
          ? parsed.model.trim()
          : DEFAULT_AI_PROVIDER_CONFIG.model,
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    };
  } catch {
    return { ...DEFAULT_AI_PROVIDER_CONFIG };
  }
}

export function saveAiProviderConfig(
  config: AiProviderConfig,
  storageOverride?: Storage | null,
): void {
  const store = resolveSessionStorage(storageOverride);
  if (!store) return;
  try {
    store.setItem(
      AI_BYOK_SESSION_KEY,
      JSON.stringify({
        baseUrl: config.baseUrl.trim(),
        model: config.model.trim(),
        apiKey: config.apiKey,
      }),
    );
  } catch {
    /* ignore quota/private-mode errors */
  }
}

export function clearAiProviderConfig(storageOverride?: Storage | null): void {
  const store = resolveSessionStorage(storageOverride);
  if (!store) return;
  try {
    store.removeItem(AI_BYOK_SESSION_KEY);
  } catch {
    /* ignore */
  }
}

// ─── Normalization & Clamping Helpers ─────────────────────────────────────────

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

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

function clampString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function resolveStartOffset(
  item: Record<string, unknown>,
  clipDurationSec: number,
  sourceDurationSec: number | null,
): number | null {
  const rawStart = item.startOffsetSec ?? item.startTimeSec ?? item.startSec;
  const rawEnd = item.endTimeSec ?? item.endSec;

  let candidate: number | null = null;
  if (typeof rawStart === 'number' && Number.isFinite(rawStart)) {
    candidate = rawStart;
  } else if (typeof rawEnd === 'number' && Number.isFinite(rawEnd)) {
    candidate = rawEnd - clipDurationSec;
  }

  if (candidate === null) return null;
  const nonNegative = Math.max(0, candidate);
  if (sourceDurationSec === null) return round3(nonNegative);

  const maxStart = Math.max(0, sourceDurationSec - clipDurationSec);
  return round3(Math.min(maxStart, nonNegative));
}

function normalizeOverlay(rawOverlay: unknown): VideoScriptItem['overlay'] {
  if (!isRecord(rawOverlay)) return { ...DEFAULT_OVERLAY_STYLE };

  const position = (OVERLAY_POSITIONS as readonly string[]).includes(String(rawOverlay.position))
    ? (rawOverlay.position as OverlayPosition)
    : DEFAULT_OVERLAY_STYLE.position;

  const backdropStyle = (OVERLAY_BACKDROP_STYLES as readonly string[]).includes(
    String(rawOverlay.backdropStyle),
  )
    ? (rawOverlay.backdropStyle as OverlayBackdropStyle)
    : DEFAULT_OVERLAY_STYLE.backdropStyle;

  const textColor =
    typeof rawOverlay.textColor === 'string' && HEX_COLOR_RE.test(rawOverlay.textColor.trim())
      ? rawOverlay.textColor.trim()
      : DEFAULT_OVERLAY_STYLE.textColor;

  const highlightColor =
    typeof rawOverlay.highlightColor === 'string' &&
    HEX_COLOR_RE.test(rawOverlay.highlightColor.trim())
      ? rawOverlay.highlightColor.trim()
      : DEFAULT_OVERLAY_STYLE.highlightColor;

  return {
    ...DEFAULT_OVERLAY_STYLE,
    position,
    subtitlePosition: 'bottom',
    bottomMarginPct: round3(
      clampNumber(
        rawOverlay.bottomMarginPct,
        LIMITS.minBottomMarginPct,
        LIMITS.maxBottomMarginPct,
        DEFAULT_OVERLAY_STYLE.bottomMarginPct,
      ),
    ),
    karaokeHighlight:
      typeof rawOverlay.karaokeHighlight === 'boolean'
        ? rawOverlay.karaokeHighlight
        : DEFAULT_OVERLAY_STYLE.karaokeHighlight,
    highlightColor,
    backdropStyle,
    textColor,
    fontScale: round3(
      clampNumber(
        rawOverlay.fontScale,
        LIMITS.minFontScale,
        LIMITS.maxFontScale,
        DEFAULT_OVERLAY_STYLE.fontScale,
      ),
    ),
    backgroundOpacity: round3(
      clampNumber(rawOverlay.backgroundOpacity, 0, 1, DEFAULT_OVERLAY_STYLE.backgroundOpacity),
    ),
  };
}

function stripJsonCodeFence(content: string): string {
  const trimmed = content.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  return match ? (match[1] ?? '').trim() : trimmed;
}

function buildPrompts(req: GenerateScriptsRequest): { system: string; user: string } {
  const { brief, config, source } = req;
  const maxWords = Math.max(8, Math.floor(config.clipDurationSec * 2.8));
  const durationHint = source
    ? `Video nguồn dài ${source.durationSec.toFixed(1)} giây. Nếu gợi ý startOffsetSec, phải nằm trong [0, ${Math.max(0, source.durationSec - config.clipDurationSec).toFixed(1)}].`
    : 'Chưa cố định độ dài video nguồn nên hãy đặt startOffsetSec là null.';

  const system = [
    'Bạn là chuyên gia viết kịch bản video ngắn chuyển đổi cao cho TikTok, Reels và Shopee Video bằng tiếng Việt.',
    'Luôn trả về DUY NHẤT một JSON object hợp lệ dạng {"scripts": [...]} không kèm văn bản giải thích bên ngoài.',
    `Mỗi phần tử trong "scripts" phải có đủ các trường: "title" (<= ${LIMITS.maxTitleLength} ký tự), "hook" (câu mở đầu 3 giây đầu, <= ${LIMITS.maxHookLength} ký tự), "body" (lời thoại thân bài ngắn gọn khoảng <= ${maxWords} từ, chia câu rõ ràng bằng dấu chấm), "caption" (CTA cuối video, <= ${LIMITS.maxCaptionLength} ký tự), "startOffsetSec" (số >= 0 hoặc null), "overlay" ({"position": "top"|"center"|"bottom", "backdropStyle": "solid-pill"|"outline-shadow"|"subtitle-bar", "textColor": "#ffffff", "fontScale": 1, "backgroundOpacity": 0.55}).`,
    'Mỗi biến thể bắt buộc có góc tiếp cận và câu Hook khác nhau rõ rệt.',
  ].join('\n');

  const user = [
    `Hãy tạo đúng ${brief.count} biến thể kịch bản video ngắn khác nhau:`,
    `- Sản phẩm / Chủ đề: ${brief.productName.trim()}`,
    `- Điểm nổi bật (USP): ${brief.usp.trim() || 'Tập trung lợi ích thực tế, dễ hiểu'}`,
    `- Tệp khách hàng: ${brief.targetAudience.trim() || 'Người tiêu dùng phổ thông trên mạng xã hội'}`,
    `- Giọng điệu: ${AI_TONE_LABELS[brief.tone]}`,
    `- Thời lượng mục tiêu mỗi video: ${config.clipDurationSec} giây (tỉ lệ ${config.aspectRatio})`,
    `- ${durationHint}`,
  ].join('\n');

  return { system, user };
}

function isAbortLike(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

// ─── Main OpenAI-compatible Chat Completions Adapter ──────────────────────────

export async function generateScriptsWithAiAdapter(
  req: GenerateScriptsRequest,
): Promise<GenerateScriptsResult> {
  const { provider, brief, config, source, signal } = req;

  if (signal?.aborted) {
    throw new ScriptGeneratorError('aborted', 'Đã huỷ yêu cầu tạo kịch bản AI.');
  }

  const baseUrl = provider.baseUrl.trim().replace(/\/+$/u, '');
  const model = provider.model.trim();
  const apiKey = provider.apiKey.trim();

  if (!/^https?:\/\//iu.test(baseUrl)) {
    throw new ScriptGeneratorError(
      'invalid-config',
      'Base URL không hợp lệ (phải bắt đầu bằng http:// hoặc https://).',
    );
  }
  if (!model) {
    throw new ScriptGeneratorError('invalid-config', 'Vui lòng nhập tên Model AI.');
  }
  if (!apiKey && !isLocalEndpoint(baseUrl)) {
    throw new ScriptGeneratorError(
      'invalid-config',
      'Vui lòng nhập API Key (hoặc dùng endpoint Ollama localhost).',
    );
  }
  if (!brief.productName.trim()) {
    throw new ScriptGeneratorError(
      'invalid-config',
      'Vui lòng nhập tên sản phẩm hoặc chủ đề video.',
    );
  }
  if (
    !Number.isInteger(brief.count) ||
    brief.count < LIMITS.minVideoCount ||
    brief.count > LIMITS.maxVideoCount
  ) {
    throw new ScriptGeneratorError(
      'invalid-config',
      `Số lượng biến thể phải là số nguyên trong khoảng ${LIMITS.minVideoCount}–${LIMITS.maxVideoCount}.`,
    );
  }

  const fetchFn = req.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new ScriptGeneratorError('network', 'Môi trường hiện tại không hỗ trợ fetch.');
  }

  const { system, user } = buildPrompts(req);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  let response: Response;
  try {
    response = await fetchFn(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.8,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted || isAbortLike(err)) {
      throw new ScriptGeneratorError('aborted', 'Đã huỷ yêu cầu tạo kịch bản AI.', { cause: err });
    }
    throw new ScriptGeneratorError(
      'network',
      'Không kết nối được tới API AI (kiểm tra Base URL, CORS hoặc mạng).',
      { cause: err },
    );
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ScriptGeneratorError(
        'auth',
        `Xác thực API thất bại (HTTP ${response.status}). Vui lòng kiểm tra lại API Key hoặc quyền truy cập model.`,
        { status: response.status },
      );
    }
    if (response.status === 429) {
      throw new ScriptGeneratorError(
        'rate-limit',
        'API AI đang giới hạn tần suất hoặc đã hết hạn mức (HTTP 429). Vui lòng thử lại sau.',
        { status: response.status },
      );
    }
    throw new ScriptGeneratorError(
      'server',
      `API AI trả về lỗi máy chủ (HTTP ${response.status}). Vui lòng thử lại sau.`,
      { status: response.status },
    );
  }

  let envelope: unknown;
  try {
    envelope = await response.json();
  } catch (err) {
    throw new ScriptGeneratorError('invalid-json', 'Phản hồi từ API AI không phải JSON hợp lệ.', {
      cause: err,
    });
  }

  const content =
    isRecord(envelope) &&
    Array.isArray(envelope.choices) &&
    isRecord(envelope.choices[0]) &&
    isRecord(envelope.choices[0].message) &&
    typeof envelope.choices[0].message.content === 'string'
      ? envelope.choices[0].message.content
      : null;

  if (!content) {
    throw new ScriptGeneratorError(
      'invalid-json',
      'Phản hồi API thiếu trường choices[0].message.content.',
    );
  }

  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(stripJsonCodeFence(content));
  } catch (err) {
    throw new ScriptGeneratorError(
      'invalid-json',
      'Nội dung AI trả về không phải JSON đúng định dạng.',
      { cause: err },
    );
  }

  const rawList =
    isRecord(parsedPayload) && Array.isArray(parsedPayload.scripts)
      ? parsedPayload.scripts
      : Array.isArray(parsedPayload)
        ? parsedPayload
        : null;

  if (!rawList || rawList.length === 0) {
    throw new ScriptGeneratorError(
      'invalid-json',
      'JSON AI trả về không chứa mảng "scripts" hợp lệ.',
    );
  }

  const sliced = rawList.slice(0, brief.count);
  const candidates = sliced.map((entry: unknown, index) => {
    if (!isRecord(entry)) return entry;
    const rawOverlay = entry.overlay ?? entry.overlayStyle;
    const title = clampString(entry.title, LIMITS.maxTitleLength) || `Video #${index + 1}`;
    return {
      slotIndex: index,
      title,
      hook: clampString(entry.hook, LIMITS.maxHookLength),
      body: clampString(entry.body ?? entry.script, LIMITS.maxBodyLength),
      caption: clampString(entry.caption ?? entry.cta, LIMITS.maxCaptionLength),
      startOffsetSec: resolveStartOffset(
        entry,
        config.clipDurationSec,
        source?.durationSec ?? null,
      ),
      overlay: normalizeOverlay(rawOverlay),
    };
  });

  // Mandatory DATA-CONTRACT validation gate before any data enters the store
  const validated = validateVideoScriptList(
    candidates,
    { videoCount: brief.count, clipDurationSec: config.clipDurationSec },
    source,
  );

  if (!validated.ok) {
    throw new ScriptGeneratorError(
      'contract-violation',
      `Kịch bản AI sinh ra không đạt chuẩn DATA-CONTRACT (${validated.issues.length} lỗi).`,
      { issues: validated.issues },
    );
  }

  return {
    scripts: validated.value,
    warnings: validated.warnings,
    model,
  };
}
