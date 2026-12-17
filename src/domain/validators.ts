/**
 * DATA-CONTRACT Gatekeeper.
 *
 * Pure TypeScript validators for all 4 core contracts:
 *  - validateSourceAssetContract
 *  - validateBatchConfigContract
 *  - validateVideoScriptItem / validateVideoScriptList
 *  - validateRenderJobContract
 *
 * Plus the mandatory batch gate (`validateBatchManifest` + `assertValidatedManifest`)
 * that prevents unvalidated data from ever entering the production queue.
 */
import {
  ANALYZED_SCENE_ROLE_TAGS,
  ASPECT_RATIOS,
  COLOR_GRADE_PRESETS,
  CONTRACT_VERSION,
  DEFAULT_BATCH_CONFIG,
  DEFAULT_BGM_CONFIG,
  DEFAULT_BRAND_KIT,
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_PRODUCT_BRIEF,
  DEFAULT_VOICE_CONFIG,
  EDIT_STYLE_PRESETS,
  FRAME_RATES,
  JOB_STATUSES,
  LIMITS,
  LOGO_POSITIONS,
  MARKETING_ANGLES,
  MULTI_SOURCE_STRATEGIES,
  NARRATIVE_BEAT_INTENTS,
  OUTPUT_FORMATS,
  OVERLAY_BACKDROP_STYLES,
  OVERLAY_POSITIONS,
  PRODUCT_TONE_STYLES,
  SEGMENT_STRATEGIES,
  SHOT_MOTION_EFFECTS,
  SHOT_TRANSITIONS,
  SUBTITLE_POSITIONS,
  SUPPORTED_SOURCE_MIME_TYPES,
  TTS_PROVIDER_MODES,
  TTS_VOICES,
  type AnalyzedSceneContract,
  type AnalyzedSceneRoleTag,
  type BatchConfigContract,
  type BatchManifestContract,
  type BgmConfigContract,
  type BrandKitContract,
  type ColorGradePreset,
  type JobStatus,
  type LogoPosition,
  type MarketingAngle,
  type MultiSourceStrategy,
  type NarrativeBeatIntent,
  type OverlayBackdropStyle,
  type OverlayStyle,
  type ProductBriefContract,
  type ProductToneStyle,
  type RenderJobContract,
  type RenderOutputMeta,
  type SceneShotContract,
  type SessionDraft,
  type SourceAnalysisContract,
  type SourceAssetContract,
  type SourceMimeType,
  type SubtitlePosition,
  type TimeSegment,
  type TtsProviderMode,
  type TtsVoice,
  type ValidatedBatchManifest,
  type ValidationCode,
  type ValidationIssue,
  type ValidationResult,
  type VideoEditPlanContract,
  type VideoScriptItem,
  type VoiceConfigContract,
} from './contracts';

// ─── Error Type ───────────────────────────────────────────────────────────────

export class ContractViolationError extends Error {
  readonly issues: ValidationIssue[];

  constructor(message: string, issues: ValidationIssue[] = []) {
    super(message);
    this.name = 'ContractViolationError';
    this.issues = issues;
  }
}

// ─── Primitive Guards & Collector ─────────────────────────────────────────────

type UnknownRecord = Record<string, unknown>;

export const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isString = (value: unknown): value is string => typeof value === 'string';

const isIsoTimestamp = (value: unknown): value is string =>
  isString(value) && value.trim().length > 0 && !Number.isNaN(Date.parse(value));

const includes = <T extends string | number>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value);

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const MIME_TYPE_RE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:\s*;.*)?$/i;

/** Approximate speaking rate threshold (words/sec) used for non-blocking script warnings. */
const MAX_WORDS_PER_SECOND = 3.2;

class IssueCollector {
  readonly issues: ValidationIssue[] = [];

  error(path: string, code: ValidationCode, message: string): void {
    this.issues.push({ path, code, message, severity: 'error' });
  }

  warn(path: string, code: ValidationCode, message: string): void {
    this.issues.push({ path, code, message, severity: 'warning' });
  }

  merge(other: readonly ValidationIssue[]): void {
    this.issues.push(...other);
  }

  get hasErrors(): boolean {
    return this.issues.some((issue) => issue.severity === 'error');
  }

  get warnings(): ValidationIssue[] {
    return this.issues.filter((issue) => issue.severity === 'warning');
  }

  result<T>(build: () => T): ValidationResult<T> {
    return this.hasErrors
      ? { ok: false, issues: this.issues }
      : { ok: true, value: build(), warnings: this.warnings };
  }
}

function checkInt(
  collector: IssueCollector,
  path: string,
  value: unknown,
  min: number,
  max: number,
  label: string,
): value is number {
  if (!isFiniteNumber(value)) {
    collector.error(path, 'type', `${label} phải là số.`);
    return false;
  }
  if (!Number.isInteger(value)) {
    collector.error(path, 'integer', `${label} phải là số nguyên.`);
    return false;
  }
  if (value < min || value > max) {
    collector.error(path, 'range', `${label} phải nằm trong khoảng ${min}–${max}.`);
    return false;
  }
  return true;
}

function checkNumber(
  collector: IssueCollector,
  path: string,
  value: unknown,
  min: number,
  max: number,
  label: string,
): value is number {
  if (!isFiniteNumber(value)) {
    collector.error(path, 'type', `${label} phải là số hữu hạn.`);
    return false;
  }
  if (value < min || value > max) {
    collector.error(path, 'range', `${label} phải nằm trong khoảng ${min}–${max}.`);
    return false;
  }
  return true;
}

function checkText(
  collector: IssueCollector,
  path: string,
  value: unknown,
  maxLength: number,
  label: string,
  required = false,
): value is string {
  if (!isString(value)) {
    collector.error(path, 'type', `${label} phải là chuỗi ký tự.`);
    return false;
  }
  if (required && value.trim().length === 0) {
    collector.error(path, 'required', `${label} không được để trống.`);
    return false;
  }
  if (value.length > maxLength) {
    collector.error(
      path,
      'length',
      `${label} tối đa ${maxLength} ký tự (hiện tại ${value.length}).`,
    );
    return false;
  }
  return true;
}

function checkEnum<T extends string | number>(
  collector: IssueCollector,
  path: string,
  value: unknown,
  list: readonly T[],
  label: string,
): value is T {
  if (!includes(list, value)) {
    collector.error(path, 'enum', `${label} phải là một trong: ${list.join(', ')}.`);
    return false;
  }
  return true;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed.length === 0 ? 0 : trimmed.split(/\s+/u).length;
}

// ─── 1. SourceAssetContract ───────────────────────────────────────────────────

export function validateSourceAssetContract(
  input: unknown,
  path = 'source',
): ValidationResult<SourceAssetContract> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'required', 'Chưa có video suộc gốc.');
    return c.result(() => input as never);
  }

  const { id, fileName, mimeType, sizeBytes, durationSec, width, height, lastModified } = input;

  checkText(c, `${path}.id`, id, LIMITS.maxIdLength, 'ID video nguồn', true);
  const fileNameOk = checkText(
    c,
    `${path}.fileName`,
    fileName,
    LIMITS.maxFileNameLength,
    'Tên file nguồn',
    true,
  );
  checkEnum(c, `${path}.mimeType`, mimeType, SUPPORTED_SOURCE_MIME_TYPES, 'Định dạng video nguồn');
  const displayName = fileNameOk ? `"${fileName.trim()}"` : 'video nguồn';
  if (mimeType !== 'video/mp4') {
    c.error(
      `${path}.mimeType`,
      'format',
      `File ${displayName} không hợp lệ: chỉ chấp nhận định dạng MP4 (video/mp4).`,
    );
  }
  if (fileNameOk && !fileName.trim().toLowerCase().endsWith('.mp4')) {
    c.error(`${path}.fileName`, 'format', `File ${displayName} phải có phần mở rộng .mp4.`);
  }
  checkInt(c, `${path}.sizeBytes`, sizeBytes, 1, LIMITS.maxSourceSizeBytes, 'Dung lượng file');
  checkNumber(
    c,
    `${path}.durationSec`,
    durationSec,
    LIMITS.minClipDurationSec,
    LIMITS.maxSourceDurationSec,
    'Thời lượng video nguồn (giây)',
  );
  checkInt(
    c,
    `${path}.width`,
    width,
    LIMITS.minSourceDimensionPx,
    LIMITS.maxSourceDimensionPx,
    'Chiều rộng video nguồn',
  );
  checkInt(
    c,
    `${path}.height`,
    height,
    LIMITS.minSourceDimensionPx,
    LIMITS.maxSourceDimensionPx,
    'Chiều cao video nguồn',
  );
  checkNumber(c, `${path}.lastModified`, lastModified, 0, Number.MAX_SAFE_INTEGER, 'lastModified');

  return c.result(() => ({
    id: (id as string).trim(),
    fileName: (fileName as string).trim(),
    mimeType: mimeType as SourceMimeType,
    sizeBytes: sizeBytes as number,
    durationSec: durationSec as number,
    width: width as number,
    height: height as number,
    lastModified: lastModified as number,
  }));
}

/** Validates a multi-source MP4 pool (1..20 files, every item strictly `video/mp4` + `.mp4`). */
export function validateSourceAssetList(
  input: unknown,
  path = 'sourceAssets',
): ValidationResult<SourceAssetContract[]> {
  const c = new IssueCollector();
  if (!Array.isArray(input) || input.length === 0) {
    c.error(path, 'required', 'Kho video nguồn phải có ít nhất 1 file .mp4.');
    return c.result(() => [] as SourceAssetContract[]);
  }
  if (input.length > LIMITS.maxSourceAssets) {
    c.error(
      path,
      'range',
      `Kho video nguồn tối đa ${LIMITS.maxSourceAssets} file .mp4 (hiện có ${input.length}).`,
    );
  }

  const assets: SourceAssetContract[] = [];
  input.forEach((item, index) => {
    const res = validateSourceAssetContract(item, `${path}[${index}]`);
    if (res.ok) {
      assets.push(res.value);
      c.merge(res.warnings);
    } else {
      c.merge(res.issues);
    }
  });

  return c.result(() => assets);
}

// ─── 2. BatchConfigContract ───────────────────────────────────────────────────

export function validateVoiceConfig(
  input: unknown,
  path = 'config.voiceConfig',
): ValidationResult<VoiceConfigContract> {
  const c = new IssueCollector();
  if (input === undefined) {
    return c.result(() => ({ ...DEFAULT_VOICE_CONFIG }));
  }
  if (!isRecord(input)) {
    c.error(path, 'type', 'voiceConfig phải là một object hợp lệ.');
    return c.result(() => input as never);
  }

  const {
    enabled = DEFAULT_VOICE_CONFIG.enabled,
    providerMode = DEFAULT_VOICE_CONFIG.providerMode,
    localBaseUrl = DEFAULT_VOICE_CONFIG.localBaseUrl,
    cloudBaseUrl = DEFAULT_VOICE_CONFIG.cloudBaseUrl,
    ttsModel = DEFAULT_VOICE_CONFIG.ttsModel,
    voice = DEFAULT_VOICE_CONFIG.voice,
    speechRate = DEFAULT_VOICE_CONFIG.speechRate,
    sourceAudioVolume = DEFAULT_VOICE_CONFIG.sourceAudioVolume,
    syncDurationToVoice = DEFAULT_VOICE_CONFIG.syncDurationToVoice,
    fallbackToNoVoiceOnError = DEFAULT_VOICE_CONFIG.fallbackToNoVoiceOnError ?? false,
  } = input;

  if (typeof enabled !== 'boolean') {
    c.error(`${path}.enabled`, 'type', 'voiceConfig.enabled phải là giá trị boolean.');
  }
  checkEnum(
    c,
    `${path}.providerMode`,
    providerMode,
    TTS_PROVIDER_MODES,
    'Chế độ nguồn giọng đọc TTS',
  );
  const localUrlOk = checkText(
    c,
    `${path}.localBaseUrl`,
    localBaseUrl,
    LIMITS.maxBaseUrlLength,
    'Local TTS URL',
    enabled === true && providerMode === 'local-free',
  );
  if (
    localUrlOk &&
    enabled === true &&
    providerMode === 'local-free' &&
    !/^https?:\/\//iu.test(localBaseUrl.trim())
  ) {
    c.error(
      `${path}.localBaseUrl`,
      'format',
      'Local TTS URL phải bắt đầu bằng http:// hoặc https://.',
    );
  }
  const cloudUrlOk = checkText(
    c,
    `${path}.cloudBaseUrl`,
    cloudBaseUrl,
    LIMITS.maxBaseUrlLength,
    'Cloud TTS Base URL',
    enabled === true && providerMode === 'byok-cloud',
  );
  if (
    cloudUrlOk &&
    enabled === true &&
    providerMode === 'byok-cloud' &&
    !/^https?:\/\//iu.test(cloudBaseUrl.trim())
  ) {
    c.error(
      `${path}.cloudBaseUrl`,
      'format',
      'Cloud TTS Base URL phải bắt đầu bằng http:// hoặc https://.',
    );
  }
  checkText(c, `${path}.ttsModel`, ttsModel, LIMITS.maxTtsModelLength, 'Model TTS', true);
  checkEnum(c, `${path}.voice`, voice, TTS_VOICES, 'Giọng đọc AI');
  checkNumber(
    c,
    `${path}.speechRate`,
    speechRate,
    LIMITS.minSpeechRate,
    LIMITS.maxSpeechRate,
    'Tốc độ đọc AI',
  );
  checkNumber(c, `${path}.sourceAudioVolume`, sourceAudioVolume, 0, 1, 'Âm lượng tiếng gốc video');
  if (typeof syncDurationToVoice !== 'boolean') {
    c.error(
      `${path}.syncDurationToVoice`,
      'type',
      'voiceConfig.syncDurationToVoice phải là giá trị boolean.',
    );
  }
  if (typeof fallbackToNoVoiceOnError !== 'boolean') {
    c.error(
      `${path}.fallbackToNoVoiceOnError`,
      'type',
      'voiceConfig.fallbackToNoVoiceOnError phải là giá trị boolean.',
    );
  }

  return c.result(() => ({
    enabled: enabled as boolean,
    providerMode: providerMode as TtsProviderMode,
    localBaseUrl: (localBaseUrl as string).trim() || DEFAULT_VOICE_CONFIG.localBaseUrl,
    cloudBaseUrl: (cloudBaseUrl as string).trim() || DEFAULT_VOICE_CONFIG.cloudBaseUrl,
    ttsModel: (ttsModel as string).trim(),
    voice: voice as TtsVoice,
    speechRate: speechRate as number,
    sourceAudioVolume: sourceAudioVolume as number,
    syncDurationToVoice: syncDurationToVoice as boolean,
    fallbackToNoVoiceOnError: fallbackToNoVoiceOnError as boolean,
  }));
}

export function validateBgmConfig(
  input: unknown,
  path = 'config.bgmConfig',
): ValidationResult<BgmConfigContract> {
  const c = new IssueCollector();
  if (input === undefined || input === null) {
    return c.result(() => ({ ...DEFAULT_BGM_CONFIG }));
  }
  if (!isRecord(input)) {
    c.error(path, 'type', 'bgmConfig phải là một object hợp lệ.');
    return c.result(() => ({ ...DEFAULT_BGM_CONFIG }));
  }

  const {
    enabled = DEFAULT_BGM_CONFIG.enabled,
    fileName = DEFAULT_BGM_CONFIG.fileName,
    baseVolume = DEFAULT_BGM_CONFIG.baseVolume,
    duckedVolume = DEFAULT_BGM_CONFIG.duckedVolume,
    fadeOutSec = DEFAULT_BGM_CONFIG.fadeOutSec,
  } = input;

  if (typeof enabled !== 'boolean') {
    c.error(`${path}.enabled`, 'type', 'bgmConfig.enabled phải là giá trị boolean.');
  }
  if (fileName !== null) {
    checkText(c, `${path}.fileName`, fileName, LIMITS.maxFileNameLength, 'Tên file nhạc nền', true);
  }
  const baseOk = checkNumber(
    c,
    `${path}.baseVolume`,
    baseVolume,
    0,
    1,
    'Âm lượng nhạc nền (baseVolume)',
  );
  const duckOk = checkNumber(
    c,
    `${path}.duckedVolume`,
    duckedVolume,
    0,
    1,
    'Mức hạ nhạc nền khi có lời (duckedVolume)',
  );
  if (baseOk && duckOk && duckedVolume > baseVolume) {
    c.warn(
      `${path}.duckedVolume`,
      'range',
      'Mức hạ khi có lời (duckedVolume) lớn hơn âm lượng nền — hệ thống sẽ tự kẹp bằng baseVolume.',
    );
  }
  checkNumber(
    c,
    `${path}.fadeOutSec`,
    fadeOutSec,
    0,
    LIMITS.maxBgmFadeOutSec,
    'Thời gian fade-out nhạc nền (giây)',
  );

  return c.result(() => ({
    enabled: enabled as boolean,
    fileName: fileName === null ? null : (fileName as string).trim(),
    baseVolume: baseVolume as number,
    duckedVolume: duckedVolume as number,
    fadeOutSec: fadeOutSec as number,
  }));
}

export function validateBrandKitContract(
  input: unknown,
  path = 'config.brandKit',
): ValidationResult<BrandKitContract> {
  const c = new IssueCollector();
  if (input === undefined || input === null) {
    return c.result(() => ({ ...DEFAULT_BRAND_KIT }));
  }
  if (!isRecord(input)) {
    c.error(path, 'type', 'brandKit phải là một object hợp lệ.');
    return c.result(() => ({ ...DEFAULT_BRAND_KIT }));
  }

  const {
    logoEnabled = DEFAULT_BRAND_KIT.logoEnabled,
    logoFileName = DEFAULT_BRAND_KIT.logoFileName ?? null,
    logoPosition = DEFAULT_BRAND_KIT.logoPosition,
    logoOpacity = DEFAULT_BRAND_KIT.logoOpacity,
    logoScalePct = DEFAULT_BRAND_KIT.logoScalePct,
    endCardEnabled = DEFAULT_BRAND_KIT.endCardEnabled,
    endCardDurationSec = DEFAULT_BRAND_KIT.endCardDurationSec,
    endCardHeadline = DEFAULT_BRAND_KIT.endCardHeadline,
    endCardSubtext = DEFAULT_BRAND_KIT.endCardSubtext,
    endCardAccentColor = DEFAULT_BRAND_KIT.endCardAccentColor,
  } = input;

  if (typeof logoEnabled !== 'boolean') {
    c.error(`${path}.logoEnabled`, 'type', 'brandKit.logoEnabled phải là boolean.');
  }
  if (logoFileName !== null && logoFileName !== undefined) {
    checkText(
      c,
      `${path}.logoFileName`,
      logoFileName,
      LIMITS.maxFileNameLength,
      'Tên file logo',
      true,
    );
  }
  checkEnum(c, `${path}.logoPosition`, logoPosition, LOGO_POSITIONS, 'Vị trí logo watermark');
  checkNumber(
    c,
    `${path}.logoOpacity`,
    logoOpacity,
    LIMITS.minLogoOpacity,
    LIMITS.maxLogoOpacity,
    'Độ mờ logo',
  );
  checkNumber(
    c,
    `${path}.logoScalePct`,
    logoScalePct,
    LIMITS.minLogoScalePct,
    LIMITS.maxLogoScalePct,
    'Kích thước logo (%)',
  );
  if (typeof endCardEnabled !== 'boolean') {
    c.error(`${path}.endCardEnabled`, 'type', 'brandKit.endCardEnabled phải là boolean.');
  }
  checkNumber(
    c,
    `${path}.endCardDurationSec`,
    endCardDurationSec,
    LIMITS.minEndCardDurationSec,
    LIMITS.maxEndCardDurationSec,
    'Thời lượng End-Card (giây)',
  );
  checkText(
    c,
    `${path}.endCardHeadline`,
    endCardHeadline,
    LIMITS.maxEndCardHeadlineLength,
    'Tiêu đề End-Card',
    endCardEnabled === true,
  );
  checkText(
    c,
    `${path}.endCardSubtext`,
    endCardSubtext,
    LIMITS.maxEndCardSubtextLength,
    'Mô tả phụ End-Card',
  );
  if (!isString(endCardAccentColor) || !HEX_COLOR_RE.test(endCardAccentColor)) {
    c.error(
      `${path}.endCardAccentColor`,
      'format',
      'Màu nhấn End-Card phải ở dạng mã hex (#fff hoặc #ffffff).',
    );
  }

  return c.result(() => ({
    logoEnabled: logoEnabled as boolean,
    logoFileName:
      logoFileName === null || logoFileName === undefined ? null : (logoFileName as string).trim(),
    logoPosition: logoPosition as LogoPosition,
    logoOpacity: logoOpacity as number,
    logoScalePct: logoScalePct as number,
    endCardEnabled: endCardEnabled as boolean,
    endCardDurationSec: endCardDurationSec as number,
    endCardHeadline: (endCardHeadline as string).trim(),
    endCardSubtext: (endCardSubtext as string).trim(),
    endCardAccentColor: endCardAccentColor as string,
  }));
}

export function validateBatchConfigContract(
  input: unknown,
  source: Pick<SourceAssetContract, 'durationSec'> | null = null,
  path = 'config',
): ValidationResult<BatchConfigContract> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'required', 'Thiếu cấu hình batch.');
    return c.result(() => input as never);
  }

  const {
    videoCount,
    clipDurationSec,
    outputFormat,
    aspectRatio,
    fps,
    segmentStrategy,
    seed,
    showSafeZoneOverlay = DEFAULT_BATCH_CONFIG.showSafeZoneOverlay,
    colorGradePreset = DEFAULT_BATCH_CONFIG.colorGradePreset ?? 'auto-rotate',
    enableSpeedRamp = DEFAULT_BATCH_CONFIG.enableSpeedRamp ?? true,
    voiceConfig,
    bgmConfig,
    brandKit,
    multiSourceStrategy = DEFAULT_BATCH_CONFIG.multiSourceStrategy ?? 'cross-mix-all',
  } = input;

  const countOk = checkInt(
    c,
    `${path}.videoCount`,
    videoCount,
    LIMITS.minVideoCount,
    LIMITS.maxVideoCount,
    'Số lượng video',
  );
  const durationOk = checkNumber(
    c,
    `${path}.clipDurationSec`,
    clipDurationSec,
    LIMITS.minClipDurationSec,
    LIMITS.maxClipDurationSec,
    'Thời lượng mỗi video (giây)',
  );
  checkEnum(c, `${path}.outputFormat`, outputFormat, OUTPUT_FORMATS, 'Định dạng xuất');
  checkEnum(c, `${path}.aspectRatio`, aspectRatio, ASPECT_RATIOS, 'Tỉ lệ khung hình');
  checkEnum(c, `${path}.fps`, fps, FRAME_RATES, 'FPS');
  const strategyOk = checkEnum(
    c,
    `${path}.segmentStrategy`,
    segmentStrategy,
    SEGMENT_STRATEGIES,
    'Chiến lược cắt đoạn',
  );
  checkInt(c, `${path}.seed`, seed, 0, LIMITS.maxSeed, 'Seed');
  if (typeof showSafeZoneOverlay !== 'boolean') {
    c.error(`${path}.showSafeZoneOverlay`, 'type', 'showSafeZoneOverlay phải là giá trị boolean.');
  }
  checkEnum(
    c,
    `${path}.colorGradePreset`,
    colorGradePreset,
    COLOR_GRADE_PRESETS,
    'Tone màu Cinema',
  );
  if (typeof enableSpeedRamp !== 'boolean') {
    c.error(`${path}.enableSpeedRamp`, 'type', 'enableSpeedRamp phải là giá trị boolean.');
  }

  const voiceResult = validateVoiceConfig(voiceConfig, `${path}.voiceConfig`);
  c.merge(voiceResult.ok ? voiceResult.warnings : voiceResult.issues);

  const bgmResult = validateBgmConfig(bgmConfig, `${path}.bgmConfig`);
  c.merge(bgmResult.ok ? bgmResult.warnings : bgmResult.issues);

  const brandKitResult = validateBrandKitContract(brandKit, `${path}.brandKit`);
  c.merge(brandKitResult.ok ? brandKitResult.warnings : brandKitResult.issues);
  checkEnum(
    c,
    `${path}.multiSourceStrategy`,
    multiSourceStrategy,
    MULTI_SOURCE_STRATEGIES,
    'Chiến lược trộn đa nguồn',
  );

  if (source && durationOk) {
    if (countOk && strategyOk && segmentStrategy !== 'random-seeded') {
      const requiredSec = videoCount * clipDurationSec;
      if (requiredSec > source.durationSec) {
        c.warn(
          `${path}.videoCount`,
          'overflow',
          `Tổng thời lượng cần (${requiredSec}s) vượt nguồn (${source.durationSec.toFixed(1)}s) — các đoạn cắt sẽ chồng lấn hoặc lặp lại.`,
        );
      }
    }
  }

  return c.result(() => ({
    videoCount: videoCount as number,
    clipDurationSec: clipDurationSec as number,
    outputFormat: outputFormat as BatchConfigContract['outputFormat'],
    aspectRatio: aspectRatio as BatchConfigContract['aspectRatio'],
    fps: fps as BatchConfigContract['fps'],
    segmentStrategy: segmentStrategy as BatchConfigContract['segmentStrategy'],
    seed: seed as number,
    showSafeZoneOverlay: showSafeZoneOverlay as boolean,
    colorGradePreset: colorGradePreset as ColorGradePreset,
    enableSpeedRamp: enableSpeedRamp as boolean,
    voiceConfig: (voiceResult as Extract<typeof voiceResult, { ok: true }>).value,
    bgmConfig: (bgmResult as Extract<typeof bgmResult, { ok: true }>).value,
    brandKit: (brandKitResult as Extract<typeof brandKitResult, { ok: true }>).value,
    multiSourceStrategy: multiSourceStrategy as MultiSourceStrategy,
  }));
}

// ─── 3. VideoScriptItem ───────────────────────────────────────────────────────

export function validateOverlayStyle(input: unknown, path: string): ValidationResult<OverlayStyle> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'required', 'Thiếu cấu hình overlay.');
    return c.result(() => input as never);
  }

  const {
    position = DEFAULT_OVERLAY_STYLE.position,
    subtitlePosition = DEFAULT_OVERLAY_STYLE.subtitlePosition,
    bottomMarginPct = DEFAULT_OVERLAY_STYLE.bottomMarginPct,
    karaokeHighlight = DEFAULT_OVERLAY_STYLE.karaokeHighlight,
    highlightColor = DEFAULT_OVERLAY_STYLE.highlightColor,
    backdropStyle = DEFAULT_OVERLAY_STYLE.backdropStyle,
    fontScale,
    textColor,
    backgroundOpacity,
  } = input;
  checkEnum(c, `${path}.position`, position, OVERLAY_POSITIONS, 'Vị trí overlay');
  checkEnum(
    c,
    `${path}.subtitlePosition`,
    subtitlePosition,
    SUBTITLE_POSITIONS,
    'Vị trí khóa phụ đề',
  );
  checkNumber(
    c,
    `${path}.bottomMarginPct`,
    bottomMarginPct,
    LIMITS.minBottomMarginPct,
    LIMITS.maxBottomMarginPct,
    'Khoảng cách đáy phụ đề (%)',
  );
  if (typeof karaokeHighlight !== 'boolean') {
    c.error(`${path}.karaokeHighlight`, 'type', 'Hiệu ứng Karaoke từng từ phải là boolean.');
  }
  if (!isString(highlightColor) || !HEX_COLOR_RE.test(highlightColor)) {
    c.error(
      `${path}.highlightColor`,
      'format',
      'Màu nổi bật Karaoke phải ở dạng mã hex (#fff hoặc #ffffff).',
    );
  }
  checkEnum(
    c,
    `${path}.backdropStyle`,
    backdropStyle,
    OVERLAY_BACKDROP_STYLES,
    'Kiểu nền chữ overlay',
  );
  checkNumber(
    c,
    `${path}.fontScale`,
    fontScale,
    LIMITS.minFontScale,
    LIMITS.maxFontScale,
    'Cỡ chữ',
  );
  if (!isString(textColor) || !HEX_COLOR_RE.test(textColor)) {
    c.error(`${path}.textColor`, 'format', 'Màu chữ phải ở dạng mã hex (#fff hoặc #ffffff).');
  }
  checkNumber(c, `${path}.backgroundOpacity`, backgroundOpacity, 0, 1, 'Độ mờ nền chữ');

  return c.result(() => ({
    position: position as OverlayStyle['position'],
    subtitlePosition: subtitlePosition as SubtitlePosition,
    bottomMarginPct: bottomMarginPct as number,
    karaokeHighlight: karaokeHighlight as boolean,
    highlightColor: highlightColor as string,
    backdropStyle: backdropStyle as OverlayBackdropStyle,
    fontScale: fontScale as number,
    textColor: textColor as string,
    backgroundOpacity: backgroundOpacity as number,
  }));
}

// ─── 1.1. SourceAnalysisContract & AnalyzedSceneContract ──────────────────────

export function validateAnalyzedSceneContract(
  input: unknown,
  maxDurationSec: number | null = null,
  path = 'scene',
): ValidationResult<AnalyzedSceneContract> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'required', 'Thiếu dữ liệu cảnh phân tích.');
    return c.result(() => input as never);
  }

  const {
    sceneId,
    sourceAssetId,
    startSec,
    endSec,
    durationSec,
    motionScore,
    brightnessScore,
    sharpnessScore,
    exposureScore,
    stabilityScore,
    visualSignature,
    bestForIntents,
    audioEnergyScore,
    qualityScore,
    roleTag,
  } = input;

  checkText(c, `${path}.sceneId`, sceneId, LIMITS.maxIdLength, 'Mã cảnh', true);
  if (sourceAssetId !== undefined) {
    checkText(
      c,
      `${path}.sourceAssetId`,
      sourceAssetId,
      LIMITS.maxIdLength,
      'ID video nguồn của cảnh',
      true,
    );
  }
  const startOk = checkNumber(
    c,
    `${path}.startSec`,
    startSec,
    0,
    LIMITS.maxSourceDurationSec,
    'Mốc bắt đầu cảnh',
  );
  const endOk = checkNumber(
    c,
    `${path}.endSec`,
    endSec,
    0,
    LIMITS.maxSourceDurationSec,
    'Mốc kết thúc cảnh',
  );
  const durOk = checkNumber(
    c,
    `${path}.durationSec`,
    durationSec,
    0.05,
    LIMITS.maxSourceDurationSec,
    'Thời lượng cảnh',
  );

  if (startOk && endOk) {
    if (endSec <= startSec) {
      c.error(`${path}.endSec`, 'range', 'Mốc kết thúc cảnh phải lớn hơn mốc bắt đầu.');
    }
    if (maxDurationSec !== null && endSec > maxDurationSec + 0.05) {
      c.error(`${path}.endSec`, 'overflow', 'Mốc kết thúc cảnh vượt quá thời lượng video nguồn.');
    }
    if (durOk && Math.abs(endSec - startSec - durationSec) > 0.05) {
      c.error(`${path}.durationSec`, 'mismatch', 'durationSec không khớp endSec - startSec.');
    }
  }

  checkNumber(c, `${path}.motionScore`, motionScore, 0, 100, 'Điểm chuyển động');
  checkNumber(c, `${path}.brightnessScore`, brightnessScore, 0, 100, 'Điểm độ sáng');
  checkNumber(c, `${path}.sharpnessScore`, sharpnessScore, 0, 100, 'Điểm độ nét');
  if (exposureScore !== undefined) {
    checkNumber(c, `${path}.exposureScore`, exposureScore, 0, 100, 'Điểm cân bằng sáng');
  }
  if (stabilityScore !== undefined) {
    checkNumber(c, `${path}.stabilityScore`, stabilityScore, 0, 100, 'Điểm ổn định khung hình');
  }
  let validSignature: number[] | undefined;
  if (visualSignature !== undefined) {
    if (
      !Array.isArray(visualSignature) ||
      visualSignature.length === 0 ||
      visualSignature.length > 32
    ) {
      c.error(
        `${path}.visualSignature`,
        'type',
        'visualSignature phải là mảng 1–32 số trong khoảng [0, 1].',
      );
    } else {
      const normalizedSig: number[] = [];
      visualSignature.forEach((val, idx) => {
        if (checkNumber(c, `${path}.visualSignature[${idx}]`, val, 0, 1, 'Chữ ký thị giác')) {
          normalizedSig.push(val);
        }
      });
      validSignature = normalizedSig;
    }
  }
  let validIntents: NarrativeBeatIntent[] | undefined;
  if (bestForIntents !== undefined) {
    if (!Array.isArray(bestForIntents)) {
      c.error(`${path}.bestForIntents`, 'type', 'bestForIntents phải là một mảng ý định.');
    } else {
      const intents: NarrativeBeatIntent[] = [];
      bestForIntents.forEach((intent, idx) => {
        if (
          checkEnum(
            c,
            `${path}.bestForIntents[${idx}]`,
            intent,
            NARRATIVE_BEAT_INTENTS,
            'Ý định hình ảnh',
          )
        ) {
          intents.push(intent);
        }
      });
      validIntents = intents;
    }
  }
  checkNumber(c, `${path}.audioEnergyScore`, audioEnergyScore, 0, 100, 'Điểm năng lượng âm thanh');
  checkNumber(c, `${path}.qualityScore`, qualityScore, 0, 100, 'Điểm chất lượng tổng hợp');
  checkEnum(c, `${path}.roleTag`, roleTag, ANALYZED_SCENE_ROLE_TAGS, 'Nhãn vai trò cảnh');

  return c.result(() => ({
    sceneId: (sceneId as string).trim(),
    ...(isString(sourceAssetId) ? { sourceAssetId: sourceAssetId.trim() } : {}),
    startSec: startSec as number,
    endSec: endSec as number,
    durationSec: durationSec as number,
    motionScore: motionScore as number,
    brightnessScore: brightnessScore as number,
    sharpnessScore: sharpnessScore as number,
    ...(exposureScore !== undefined ? { exposureScore: exposureScore as number } : {}),
    ...(stabilityScore !== undefined ? { stabilityScore: stabilityScore as number } : {}),
    ...(validSignature ? { visualSignature: validSignature } : {}),
    ...(validIntents ? { bestForIntents: validIntents } : {}),
    audioEnergyScore: audioEnergyScore as number,
    qualityScore: qualityScore as number,
    roleTag: roleTag as AnalyzedSceneRoleTag,
  }));
}

export function validateSourceAnalysisContract(
  input: unknown,
  path = 'sourceAnalysis',
): ValidationResult<SourceAnalysisContract> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'required', 'Thiếu kết quả phân tích video nguồn.');
    return c.result(() => input as never);
  }

  const { sourceId, durationSec, analyzedAt, sampleIntervalSec, scenes, audioPeakTimestampsSec } =
    input;
  checkText(c, `${path}.sourceId`, sourceId, LIMITS.maxIdLength, 'ID nguồn phân tích', true);
  const durationOk = checkNumber(
    c,
    `${path}.durationSec`,
    durationSec,
    LIMITS.minClipDurationSec,
    LIMITS.maxSourceDurationSec,
    'Thời lượng phân tích (giây)',
  );
  if (!isIsoTimestamp(analyzedAt)) {
    c.error(`${path}.analyzedAt`, 'format', 'analyzedAt phải là ISO-8601.');
  }
  checkNumber(c, `${path}.sampleIntervalSec`, sampleIntervalSec, 0.1, 5, 'Chu kỳ lấy mẫu (giây)');

  const validScenes: AnalyzedSceneContract[] = [];
  if (!Array.isArray(scenes) || scenes.length === 0) {
    c.error(`${path}.scenes`, 'required', 'Danh sách cảnh phân tích phải là mảng không rỗng.');
  } else {
    scenes.forEach((scene, idx) => {
      const res = validateAnalyzedSceneContract(
        scene,
        durationOk ? durationSec : null,
        `${path}.scenes[${idx}]`,
      );
      if (res.ok) validScenes.push(res.value);
      else c.merge(res.issues);
    });
  }

  const validPeaks: number[] = [];
  if (!Array.isArray(audioPeakTimestampsSec)) {
    c.error(`${path}.audioPeakTimestampsSec`, 'type', 'audioPeakTimestampsSec phải là mảng số.');
  } else {
    audioPeakTimestampsSec.forEach((peak, idx) => {
      const maxPeak = durationOk ? durationSec : LIMITS.maxSourceDurationSec;
      if (
        checkNumber(
          c,
          `${path}.audioPeakTimestampsSec[${idx}]`,
          peak,
          0,
          maxPeak,
          'Mốc đỉnh âm thanh',
        )
      ) {
        validPeaks.push(peak);
      }
    });
  }

  return c.result(() => ({
    sourceId: (sourceId as string).trim(),
    durationSec: durationSec as number,
    analyzedAt: analyzedAt as string,
    sampleIntervalSec: sampleIntervalSec as number,
    scenes: validScenes,
    audioPeakTimestampsSec: validPeaks,
    summary: {
      totalScenes: validScenes.length,
      highlightScenes: validScenes.filter(
        (scene) => scene.roleTag === 'hook-candidate' || scene.roleTag === 'action-highlight',
      ).length,
      filteredLowQualityScenes: validScenes.filter((scene) => scene.roleTag === 'low-quality')
        .length,
    },
  }));
}

export function validateProductBrief(
  input: unknown,
  path = 'productBrief',
): ValidationResult<ProductBriefContract> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'required', 'Thiếu thông tin sản phẩm (ProductBriefContract).');
    return c.result(() => input as never);
  }

  const {
    productName,
    targetAudience = DEFAULT_PRODUCT_BRIEF.targetAudience,
    uspList,
    offerCta = DEFAULT_PRODUCT_BRIEF.offerCta,
    toneStyle = DEFAULT_PRODUCT_BRIEF.toneStyle,
    autoRotateVoices = DEFAULT_PRODUCT_BRIEF.autoRotateVoices,
    selectedAngles = [...MARKETING_ANGLES],
  } = input;

  checkText(
    c,
    `${path}.productName`,
    productName,
    LIMITS.maxProductNameLength,
    'Tên sản phẩm',
    true,
  );
  checkText(
    c,
    `${path}.targetAudience`,
    targetAudience,
    LIMITS.maxTargetAudienceLength,
    'Khách hàng mục tiêu',
  );
  checkText(c, `${path}.offerCta`, offerCta, LIMITS.maxOfferCtaLength, 'Ưu đãi / CTA');
  checkEnum(c, `${path}.toneStyle`, toneStyle, PRODUCT_TONE_STYLES, 'Phong cách lời thoại');
  if (typeof autoRotateVoices !== 'boolean') {
    c.error(`${path}.autoRotateVoices`, 'type', 'autoRotateVoices phải là giá trị boolean.');
  }

  const normalizedUsps: [string, string, string] = ['', '', ''];
  if (!Array.isArray(uspList)) {
    c.error(`${path}.uspList`, 'type', 'Danh sách điểm mạnh (uspList) phải là mảng 3 phần tử.');
  } else {
    if (uspList.length > 3) {
      c.error(`${path}.uspList`, 'range', 'uspList tối đa gồm 3 điểm mạnh cốt lõi.');
    }
    for (let idx = 0; idx < 3; idx += 1) {
      const rawUsp = uspList[idx] ?? '';
      if (
        checkText(
          c,
          `${path}.uspList[${idx}]`,
          rawUsp,
          LIMITS.maxUspLength,
          `Điểm mạnh #${idx + 1}`,
        )
      ) {
        normalizedUsps[idx] = rawUsp.trim();
      }
    }
    const nonEmptyCount = normalizedUsps.filter((item) => item.length > 0).length;
    if (nonEmptyCount === 0) {
      c.error(
        `${path}.uspList`,
        'required',
        'Cần nhập ít nhất 1 điểm mạnh (USP) không rỗng cho sản phẩm.',
      );
    }
  }

  const normalizedAngles: MarketingAngle[] = [];
  if (!Array.isArray(selectedAngles)) {
    c.error(`${path}.selectedAngles`, 'type', 'selectedAngles phải là mảng góc bán hàng.');
  } else {
    selectedAngles.forEach((angle, idx) => {
      if (
        checkEnum(c, `${path}.selectedAngles[${idx}]`, angle, MARKETING_ANGLES, 'Góc bán hàng') &&
        !normalizedAngles.includes(angle)
      ) {
        normalizedAngles.push(angle);
      }
    });
  }

  return c.result(() => ({
    productName: (productName as string).trim(),
    targetAudience: (targetAudience as string).trim(),
    uspList: normalizedUsps,
    offerCta: (offerCta as string).trim(),
    toneStyle: toneStyle as ProductToneStyle,
    autoRotateVoices: autoRotateVoices as boolean,
    selectedAngles: normalizedAngles.length > 0 ? normalizedAngles : [...MARKETING_ANGLES],
  }));
}

export interface VideoScriptValidationContext {
  expectedIndex: number;
  config?: Pick<BatchConfigContract, 'clipDurationSec'> | null;
  source?: Pick<SourceAssetContract, 'durationSec'> | null;
}

export function validateVideoScriptItem(
  input: unknown,
  ctx: VideoScriptValidationContext,
  path = `scripts[${ctx.expectedIndex}]`,
): ValidationResult<VideoScriptItem> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'required', `Thiếu kịch bản cho video #${ctx.expectedIndex + 1}.`);
    return c.result(() => input as never);
  }

  const { slotIndex, title, startOffsetSec, overlay, marketingAngle, voiceOverride } = input;
  const hook = input.hook ?? '';
  const body = input.body ?? '';
  const caption = input.caption ?? '';
  const targetDurationSec =
    input.targetDurationSec ?? ctx.config?.clipDurationSec ?? DEFAULT_BATCH_CONFIG.clipDurationSec;
  const contentText =
    input.contentText ??
    [hook, body, caption]
      .filter((value): value is string => isString(value) && value.trim().length > 0)
      .join(' ');

  if (slotIndex !== ctx.expectedIndex) {
    c.error(
      `${path}.slotIndex`,
      'sequence',
      `slotIndex phải là ${ctx.expectedIndex} (liên tục từ 0), nhận được ${String(slotIndex)}.`,
    );
  }

  checkText(c, `${path}.title`, title, LIMITS.maxTitleLength, 'Tiêu đề', true);
  const hookOk = checkText(c, `${path}.hook`, hook, LIMITS.maxHookLength, 'Hook');
  const bodyOk = checkText(c, `${path}.body`, body, LIMITS.maxBodyLength, 'Lời thoại');
  const captionOk = checkText(c, `${path}.caption`, caption, LIMITS.maxCaptionLength, 'Caption');
  checkNumber(
    c,
    `${path}.targetDurationSec`,
    targetDurationSec,
    LIMITS.minClipDurationSec,
    LIMITS.maxClipDurationSec,
    'Thời lượng riêng của video (giây)',
  );
  const contentOk = checkText(
    c,
    `${path}.contentText`,
    contentText,
    LIMITS.maxBodyLength,
    'Nội dung video',
    true,
  );
  const contentValue = contentOk ? contentText : isString(contentText) ? contentText : '';

  if (hookOk && bodyOk && captionOk) {
    if (
      hook.trim() === '' &&
      body.trim() === '' &&
      caption.trim() === '' &&
      contentValue.trim() === ''
    ) {
      c.error(
        path,
        'required',
        `Video #${ctx.expectedIndex + 1}: cần ít nhất một nội dung trong Hook, Lời thoại hoặc Caption.`,
      );
    } else if (hook.trim() === '') {
      c.warn(`${path}.hook`, 'required', `Video #${ctx.expectedIndex + 1} chưa có hook mở đầu.`);
    }

    const clipDuration =
      typeof targetDurationSec === 'number' ? targetDurationSec : ctx.config?.clipDurationSec;
    if (clipDuration && countWords(body) / clipDuration > MAX_WORDS_PER_SECOND) {
      c.warn(
        `${path}.body`,
        'overflow',
        `Lời thoại ${countWords(body)} từ có thể quá dày cho ${clipDuration}s (khuyến nghị ≤ ${Math.floor(clipDuration * MAX_WORDS_PER_SECOND)} từ).`,
      );
    }
  }

  if (startOffsetSec !== null) {
    if (!isFiniteNumber(startOffsetSec) || startOffsetSec < 0) {
      c.error(`${path}.startOffsetSec`, 'range', 'Điểm bắt đầu phải là số ≥ 0 hoặc null.');
    } else if (ctx.source) {
      if (startOffsetSec >= ctx.source.durationSec) {
        c.error(
          `${path}.startOffsetSec`,
          'overflow',
          `Điểm bắt đầu ${startOffsetSec}s vượt quá thời lượng video nguồn (${ctx.source.durationSec.toFixed(1)}s).`,
        );
      }
    }
  }

  if (marketingAngle !== undefined) {
    checkEnum(c, `${path}.marketingAngle`, marketingAngle, MARKETING_ANGLES, 'Góc bán hàng');
  }
  if (voiceOverride !== undefined) {
    checkEnum(c, `${path}.voiceOverride`, voiceOverride, TTS_VOICES, 'Giọng đọc riêng');
  }

  const overlayResult = validateOverlayStyle(overlay, `${path}.overlay`);
  c.merge(overlayResult.ok ? overlayResult.warnings : overlayResult.issues);

  return c.result(() => ({
    slotIndex: slotIndex as number,
    title: (title as string).trim(),
    hook: (hook as string).trim(),
    body: (body as string).trim(),
    caption: (caption as string).trim(),
    targetDurationSec: targetDurationSec as number,
    contentText: (contentText as string).trim(),
    startOffsetSec: startOffsetSec as number | null,
    overlay: (overlayResult as Extract<typeof overlayResult, { ok: true }>).value,
    ...(marketingAngle !== undefined ? { marketingAngle: marketingAngle as MarketingAngle } : {}),
    ...(voiceOverride !== undefined ? { voiceOverride: voiceOverride as TtsVoice } : {}),
  }));
}

export function validateVideoScriptList(
  input: unknown,
  config: Pick<BatchConfigContract, 'videoCount' | 'clipDurationSec'> | null,
  source: Pick<SourceAssetContract, 'durationSec'> | null = null,
  path = 'scripts',
): ValidationResult<VideoScriptItem[]> {
  const c = new IssueCollector();
  if (!Array.isArray(input)) {
    c.error(path, 'type', 'Danh sách kịch bản phải là một mảng.');
    return c.result(() => [] as VideoScriptItem[]);
  }

  if (config && input.length !== config.videoCount) {
    c.error(
      path,
      'mismatch',
      `Số kịch bản (${input.length}) phải khớp số lượng video cần xuất (${config.videoCount}).`,
    );
  }

  const items: VideoScriptItem[] = [];
  input.forEach((slot, index) => {
    const res = validateVideoScriptItem(
      slot,
      { expectedIndex: index, config, source },
      `${path}[${index}]`,
    );
    if (res.ok) {
      items.push(res.value);
      c.merge(res.warnings);
    } else {
      c.merge(res.issues);
    }
  });

  return c.result(() => items);
}

function validateSceneShot(
  input: unknown,
  source: Pick<SourceAssetContract, 'durationSec'>,
  path: string,
  sourcesById?: ReadonlyMap<string, Pick<SourceAssetContract, 'durationSec'>>,
): ValidationResult<SceneShotContract> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'type', 'Cảnh dựng phải là một object hợp lệ.');
    return c.result(() => input as never);
  }
  const {
    sourceAssetId,
    sourceStartSec,
    sourceEndSec,
    durationSec,
    playbackRate,
    transitionIn,
    motionEffect,
    roleTag,
    matchedBeatIndex,
    matchedBeatText,
    matchedIntent,
    qualityScore,
    selectionReason,
  } = input;
  if (sourceAssetId !== undefined) {
    checkText(
      c,
      `${path}.sourceAssetId`,
      sourceAssetId,
      LIMITS.maxIdLength,
      'ID video nguồn của shot',
      true,
    );
  }
  const targetSource =
    isString(sourceAssetId) && sourcesById?.has(sourceAssetId.trim())
      ? sourcesById.get(sourceAssetId.trim())!
      : source;
  const startOk = checkNumber(
    c,
    `${path}.sourceStartSec`,
    sourceStartSec,
    0,
    targetSource.durationSec,
    'Mốc đầu cảnh',
  );
  const endOk = checkNumber(
    c,
    `${path}.sourceEndSec`,
    sourceEndSec,
    0,
    targetSource.durationSec,
    'Mốc cuối cảnh',
  );
  checkNumber(
    c,
    `${path}.durationSec`,
    durationSec,
    LIMITS.minShotDurationSec,
    LIMITS.maxShotDurationSec,
    'Thời lượng cảnh',
  );
  checkNumber(
    c,
    `${path}.playbackRate`,
    playbackRate,
    LIMITS.minShotPlaybackRate,
    LIMITS.maxShotPlaybackRate,
    'Tốc độ phát cảnh',
  );
  checkEnum(c, `${path}.transitionIn`, transitionIn, SHOT_TRANSITIONS, 'Kiểu chuyển cảnh');
  checkEnum(c, `${path}.motionEffect`, motionEffect, SHOT_MOTION_EFFECTS, 'Hiệu ứng chuyển động');
  if (roleTag !== undefined) {
    checkEnum(c, `${path}.roleTag`, roleTag, ANALYZED_SCENE_ROLE_TAGS, 'Nhãn vai trò cảnh');
  }
  if (matchedBeatIndex !== undefined) {
    checkInt(c, `${path}.matchedBeatIndex`, matchedBeatIndex, 0, 1000, 'Chỉ số nhịp kịch bản');
  }
  if (matchedBeatText !== undefined) {
    checkText(c, `${path}.matchedBeatText`, matchedBeatText, 600, 'Câu kịch bản khớp');
  }
  if (matchedIntent !== undefined) {
    checkEnum(c, `${path}.matchedIntent`, matchedIntent, NARRATIVE_BEAT_INTENTS, 'Ý định khớp');
  }
  if (qualityScore !== undefined) {
    checkNumber(c, `${path}.qualityScore`, qualityScore, 0, 100, 'Điểm chất lượng cảnh');
  }
  if (selectionReason !== undefined) {
    checkText(c, `${path}.selectionReason`, selectionReason, 400, 'Lý do chọn cảnh');
  }
  if (startOk && endOk && sourceEndSec <= sourceStartSec) {
    c.error(`${path}.sourceEndSec`, 'range', 'Mốc cuối cảnh phải lớn hơn mốc đầu cảnh.');
  }
  return c.result(() => ({
    ...(isString(sourceAssetId) ? { sourceAssetId: sourceAssetId.trim() } : {}),
    sourceStartSec: sourceStartSec as number,
    sourceEndSec: sourceEndSec as number,
    durationSec: durationSec as number,
    playbackRate: playbackRate as number,
    transitionIn: transitionIn as SceneShotContract['transitionIn'],
    motionEffect: motionEffect as SceneShotContract['motionEffect'],
    ...(roleTag !== undefined ? { roleTag: roleTag as AnalyzedSceneRoleTag } : {}),
    ...(matchedBeatIndex !== undefined ? { matchedBeatIndex: matchedBeatIndex as number } : {}),
    ...(isString(matchedBeatText) ? { matchedBeatText: matchedBeatText.trim() } : {}),
    ...(matchedIntent !== undefined ? { matchedIntent: matchedIntent as NarrativeBeatIntent } : {}),
    ...(qualityScore !== undefined ? { qualityScore: qualityScore as number } : {}),
    ...(isString(selectionReason) ? { selectionReason: selectionReason.trim() } : {}),
  }));
}

function validateEditPlans(
  input: unknown,
  scripts: readonly VideoScriptItem[],
  source: SourceAssetContract,
  sourcesById?: ReadonlyMap<string, Pick<SourceAssetContract, 'durationSec'>>,
): ValidationResult<VideoEditPlanContract[]> {
  const c = new IssueCollector();
  if (!Array.isArray(input)) {
    c.error('editPlans', 'type', 'Danh sách kế hoạch dựng phải là một mảng.');
    return c.result(() => []);
  }
  if (input.length !== scripts.length) {
    c.error('editPlans', 'mismatch', 'Mỗi video phải có đúng một kế hoạch dựng cảnh.');
  }

  const plans: VideoEditPlanContract[] = [];
  input.forEach((value, index) => {
    const path = `editPlans[${index}]`;
    const slot = scripts[index];
    if (!isRecord(value) || !slot) {
      c.error(path, 'type', 'Kế hoạch dựng không khớp video tương ứng.');
      return;
    }
    const {
      variationId,
      variationSignature,
      stylePreset,
      colorGradePreset,
      colorFilter,
      shots,
      captions,
    } = value;
    checkText(c, `${path}.variationId`, variationId, LIMITS.maxIdLength, 'variationId', true);
    checkText(
      c,
      `${path}.variationSignature`,
      variationSignature,
      LIMITS.maxIdLength,
      'variationSignature',
      true,
    );
    checkEnum(c, `${path}.stylePreset`, stylePreset, EDIT_STYLE_PRESETS, 'Phong cách dựng');
    if (colorGradePreset !== undefined) {
      checkEnum(
        c,
        `${path}.colorGradePreset`,
        colorGradePreset,
        COLOR_GRADE_PRESETS.filter((preset) => preset !== 'auto-rotate'),
        'Tone màu Cinema của biến thể',
      );
    }

    let normalizedFilter: VideoEditPlanContract['colorFilter'] = {
      contrast: 1,
      saturate: 1,
      brightness: 1,
      sepia: 0,
      tone: 'neutral',
    };
    if (!isRecord(colorFilter)) {
      c.error(`${path}.colorFilter`, 'type', 'Bộ lọc màu phải là object hợp lệ.');
    } else {
      const { contrast, saturate, brightness, sepia, tone } = colorFilter;
      checkNumber(c, `${path}.colorFilter.contrast`, contrast, 0.5, 2, 'Contrast');
      checkNumber(c, `${path}.colorFilter.saturate`, saturate, 0.5, 2, 'Saturate');
      checkNumber(c, `${path}.colorFilter.brightness`, brightness, 0.5, 2, 'Brightness');
      checkNumber(c, `${path}.colorFilter.sepia`, sepia, 0, 1, 'Sepia');
      checkEnum(c, `${path}.colorFilter.tone`, tone, ['warm', 'cool', 'neutral'], 'Tone màu');
      normalizedFilter = {
        contrast: contrast as number,
        saturate: saturate as number,
        brightness: brightness as number,
        sepia: sepia as number,
        tone: tone as VideoEditPlanContract['colorFilter']['tone'],
      };
    }

    const normalizedShots: SceneShotContract[] = [];
    if (!Array.isArray(shots) || shots.length === 0) {
      c.error(`${path}.shots`, 'required', 'Mỗi kế hoạch phải có ít nhất một cảnh.');
    } else {
      shots.forEach((shot, shotIndex) => {
        const shotResult = validateSceneShot(
          shot,
          source,
          `${path}.shots[${shotIndex}]`,
          sourcesById,
        );
        if (shotResult.ok) normalizedShots.push(shotResult.value);
        else c.merge(shotResult.issues);
      });
      if (normalizedShots.length === shots.length) {
        const totalDuration = normalizedShots.reduce((total, shot) => total + shot.durationSec, 0);
        if (Math.abs(totalDuration - slot.targetDurationSec) > 0.001) {
          c.error(
            `${path}.shots`,
            'mismatch',
            `Tổng thời lượng cảnh (${totalDuration.toFixed(3)}s) phải khớp ${slot.targetDurationSec}s.`,
          );
        }
      }
    }

    const normalizedCaptions: VideoEditPlanContract['captions'] = [];
    if (!Array.isArray(captions)) {
      c.error(`${path}.captions`, 'type', 'Danh sách phụ đề phải là một mảng.');
    } else {
      captions.forEach((caption, captionIndex) => {
        const captionPath = `${path}.captions[${captionIndex}]`;
        if (!isRecord(caption)) {
          c.error(captionPath, 'type', 'Phụ đề phải là một object hợp lệ.');
          return;
        }
        const { kind, text, startSec, endSec, backdropStyle } = caption;
        checkEnum(c, `${captionPath}.kind`, kind, ['hook', 'body', 'cta'], 'Loại phụ đề');
        checkText(c, `${captionPath}.text`, text, LIMITS.maxBodyLength, 'Nội dung phụ đề', true);
        checkNumber(
          c,
          `${captionPath}.startSec`,
          startSec,
          0,
          slot.targetDurationSec,
          'Thời điểm bắt đầu phụ đề',
        );
        checkNumber(
          c,
          `${captionPath}.endSec`,
          endSec,
          0,
          slot.targetDurationSec,
          'Thời điểm kết thúc phụ đề',
        );
        checkEnum(
          c,
          `${captionPath}.backdropStyle`,
          backdropStyle,
          OVERLAY_BACKDROP_STYLES,
          'Kiểu nền phụ đề',
        );
        if (isFiniteNumber(startSec) && isFiniteNumber(endSec) && endSec <= startSec) {
          c.error(`${captionPath}.endSec`, 'range', 'Phụ đề phải có thời lượng lớn hơn 0.');
        }
        normalizedCaptions.push({
          kind: kind as VideoEditPlanContract['captions'][number]['kind'],
          text: text as string,
          startSec: startSec as number,
          endSec: endSec as number,
          backdropStyle: backdropStyle as OverlayStyle['backdropStyle'],
        });
      });
    }

    plans.push({
      variationId: variationId as string,
      variationSignature: variationSignature as string,
      stylePreset: stylePreset as VideoEditPlanContract['stylePreset'],
      ...(colorGradePreset !== undefined
        ? {
            colorGradePreset: colorGradePreset as Exclude<ColorGradePreset, 'auto-rotate'>,
          }
        : {}),
      colorFilter: normalizedFilter,
      shots: normalizedShots,
      captions: normalizedCaptions,
    });
  });
  return c.result(() => plans);
}

// ─── 4. RenderJobContract ─────────────────────────────────────────────────────

function validateTimeSegment(
  input: unknown,
  source: Pick<SourceAssetContract, 'durationSec'> | null,
  path: string,
): ValidationResult<TimeSegment> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'required', 'Thiếu khoảng thời gian cắt (segment).');
    return c.result(() => input as never);
  }
  const { startSec, endSec } = input;
  const startOk = checkNumber(
    c,
    `${path}.startSec`,
    startSec,
    0,
    LIMITS.maxSourceDurationSec,
    'startSec',
  );
  const endOk = checkNumber(c, `${path}.endSec`, endSec, 0, LIMITS.maxSourceDurationSec, 'endSec');

  if (startOk && endOk) {
    if (endSec <= startSec) {
      c.error(`${path}.endSec`, 'range', 'endSec phải lớn hơn startSec.');
    }
    if (source && endSec > source.durationSec + 1e-6) {
      c.error(
        `${path}.endSec`,
        'overflow',
        `Đoạn cắt kết thúc tại ${endSec}s vượt quá thời lượng video nguồn (${source.durationSec.toFixed(1)}s).`,
      );
    }
  }

  return c.result(() => ({ startSec: startSec as number, endSec: endSec as number }));
}

function validateRenderOutputMeta(
  input: unknown,
  path: string,
): ValidationResult<RenderOutputMeta> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'type', 'output phải là object hợp lệ.');
    return c.result(() => input as never);
  }
  const { fileName, mimeType, sizeBytes, durationSec, width, height } = input;
  checkText(c, `${path}.fileName`, fileName, LIMITS.maxFileNameLength, 'Tên file xuất', true);
  if (!isString(mimeType) || !MIME_TYPE_RE.test(mimeType)) {
    c.error(`${path}.mimeType`, 'format', 'mimeType đầu ra không hợp lệ.');
  }
  checkInt(c, `${path}.sizeBytes`, sizeBytes, 1, LIMITS.maxSourceSizeBytes, 'Dung lượng đầu ra');
  checkNumber(
    c,
    `${path}.durationSec`,
    durationSec,
    0.1,
    LIMITS.maxClipDurationSec,
    'Thời lượng đầu ra (giây)',
  );
  checkInt(
    c,
    `${path}.width`,
    width,
    LIMITS.minSourceDimensionPx,
    LIMITS.maxSourceDimensionPx,
    'Chiều rộng đầu ra',
  );
  checkInt(
    c,
    `${path}.height`,
    height,
    LIMITS.minSourceDimensionPx,
    LIMITS.maxSourceDimensionPx,
    'Chiều cao đầu ra',
  );

  return c.result(() => ({
    fileName: (fileName as string).trim(),
    mimeType: mimeType as string,
    sizeBytes: sizeBytes as number,
    durationSec: durationSec as number,
    width: width as number,
    height: height as number,
  }));
}

export function validateRenderJobContract(
  input: unknown,
  source: Pick<SourceAssetContract, 'durationSec'> | null = null,
  path = 'job',
): ValidationResult<RenderJobContract> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error(path, 'required', 'Thiếu dữ liệu RenderJobContract.');
    return c.result(() => input as never);
  }

  const {
    id,
    batchId,
    slotIndex,
    title,
    segment,
    status,
    progress,
    attempts,
    error,
    output,
    startedAt,
    finishedAt,
    stageLabel,
  } = input;

  checkText(c, `${path}.id`, id, LIMITS.maxIdLength, 'ID job', true);
  checkText(c, `${path}.batchId`, batchId, LIMITS.maxIdLength, 'ID batch', true);
  checkInt(c, `${path}.slotIndex`, slotIndex, 0, LIMITS.maxVideoCount - 1, 'slotIndex');
  checkText(c, `${path}.title`, title, LIMITS.maxTitleLength, 'Tiêu đề job', true);

  const segmentResult = validateTimeSegment(segment, source, `${path}.segment`);
  c.merge(segmentResult.ok ? segmentResult.warnings : segmentResult.issues);

  const statusOk = checkEnum(c, `${path}.status`, status, JOB_STATUSES, 'Trạng thái job');
  const progressOk = checkNumber(c, `${path}.progress`, progress, 0, 1, 'Tiến độ');
  checkInt(c, `${path}.attempts`, attempts, 0, 100, 'Số lần thử');

  if (error !== null && !isString(error)) {
    c.error(`${path}.error`, 'type', 'error phải là chuỗi hoặc null.');
  }

  let outputValue: RenderOutputMeta | null = null;
  if (output !== null) {
    const outRes = validateRenderOutputMeta(output, `${path}.output`);
    if (outRes.ok) {
      outputValue = outRes.value;
      c.merge(outRes.warnings);
    } else {
      c.merge(outRes.issues);
    }
  }

  if (startedAt !== null && !isIsoTimestamp(startedAt)) {
    c.error(`${path}.startedAt`, 'format', 'startedAt phải là ISO-8601 hoặc null.');
  }
  if (finishedAt !== null && !isIsoTimestamp(finishedAt)) {
    c.error(`${path}.finishedAt`, 'format', 'finishedAt phải là ISO-8601 hoặc null.');
  }
  if (stageLabel !== undefined) {
    checkText(c, `${path}.stageLabel`, stageLabel, 160, 'Nhãn công đoạn');
  }
  if (isIsoTimestamp(startedAt) && isIsoTimestamp(finishedAt)) {
    if (Date.parse(finishedAt) < Date.parse(startedAt)) {
      c.error(`${path}.finishedAt`, 'range', 'finishedAt không được sớm hơn startedAt.');
    }
  }

  // Cross-field state invariants
  if (statusOk) {
    if (status === 'completed') {
      if (progressOk && progress !== 1) {
        c.error(`${path}.progress`, 'state', 'Job ở trạng thái completed phải có progress = 1.');
      }
      if (output === null) {
        c.error(
          `${path}.output`,
          'state',
          'Job ở trạng thái completed bắt buộc có metadata output.',
        );
      }
    }
    if (status === 'failed' && (!isString(error) || error.trim().length === 0)) {
      c.error(`${path}.error`, 'state', 'Job ở trạng thái failed bắt buộc có thông điệp lỗi.');
    }
    if (status === 'queued' && progressOk && progress !== 0) {
      c.error(`${path}.progress`, 'state', 'Job đang queued phải có progress = 0.');
    }
  }

  const job: RenderJobContract = {
    id: (id as string).trim(),
    batchId: (batchId as string).trim(),
    slotIndex: slotIndex as number,
    title: (title as string).trim(),
    segment: (segmentResult as Extract<typeof segmentResult, { ok: true }>).value,
    status: status as JobStatus,
    progress: progress as number,
    attempts: attempts as number,
    error: error as string | null,
    output: outputValue,
    startedAt: startedAt as string | null,
    finishedAt: finishedAt as string | null,
  };
  if (isString(stageLabel)) job.stageLabel = stageLabel;
  return c.result(() => job);
}

// ─── Batch Manifest Gate (ONLY door into BatchQueueEngine) ────────────────────

const validatedManifestRegistry = new WeakSet<object>();

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as UnknownRecord)[key]);
    }
  }
  return value;
}

export function validateBatchManifest(input: unknown): ValidationResult<ValidatedBatchManifest> {
  const c = new IssueCollector();
  if (!isRecord(input)) {
    c.error('', 'type', 'BatchManifestContract phải là một object.');
    return c.result(() => input as never);
  }

  if (input.contractVersion !== CONTRACT_VERSION) {
    c.error(
      'contractVersion',
      'version',
      `Phiên bản DATA-CONTRACT không khớp: cần ${CONTRACT_VERSION}, nhận ${String(input.contractVersion)}.`,
    );
  }
  checkText(c, 'id', input.id, LIMITS.maxIdLength, 'ID batch', true);
  if (!isIsoTimestamp(input.createdAt)) {
    c.error('createdAt', 'format', 'createdAt phải là chuỗi ngày giờ ISO-8601.');
  }

  const sourceRes = validateSourceAssetContract(input.source);
  c.merge(sourceRes.ok ? sourceRes.warnings : sourceRes.issues);
  const sourceValue = sourceRes.ok ? sourceRes.value : null;

  let sourceAssetsValue: SourceAssetContract[] | undefined;
  if (input.sourceAssets !== undefined) {
    const assetsRes = validateSourceAssetList(input.sourceAssets, 'sourceAssets');
    c.merge(assetsRes.ok ? assetsRes.warnings : assetsRes.issues);
    if (assetsRes.ok) sourceAssetsValue = assetsRes.value;
  }

  let sourceAnalysesValue: Record<string, SourceAnalysisContract> | undefined;
  if (input.sourceAnalyses !== undefined) {
    if (!isRecord(input.sourceAnalyses)) {
      c.error('sourceAnalyses', 'type', 'sourceAnalyses phải là bản đồ object theo sourceAssetId.');
    } else {
      const normalizedAnalyses: Record<string, SourceAnalysisContract> = {};
      for (const [key, val] of Object.entries(input.sourceAnalyses)) {
        const analysisRes = validateSourceAnalysisContract(val, `sourceAnalyses.${key}`);
        if (analysisRes.ok) normalizedAnalyses[key] = analysisRes.value;
        else c.merge(analysisRes.issues);
      }
      sourceAnalysesValue = normalizedAnalyses;
    }
  }

  const sourcesById = new Map<string, Pick<SourceAssetContract, 'durationSec'>>();
  if (sourceValue) sourcesById.set(sourceValue.id, sourceValue);
  sourceAssetsValue?.forEach((asset) => sourcesById.set(asset.id, asset));

  const configRes = validateBatchConfigContract(input.config, sourceValue);
  c.merge(configRes.ok ? configRes.warnings : configRes.issues);
  const configValue = configRes.ok ? configRes.value : null;

  const scriptsRes = validateVideoScriptList(input.scripts, configValue, sourceValue);
  c.merge(scriptsRes.ok ? scriptsRes.warnings : scriptsRes.issues);
  const scriptsValue = scriptsRes.ok ? scriptsRes.value : null;
  let editPlans: VideoEditPlanContract[] | undefined;
  if (input.editPlans !== undefined && scriptsValue && sourceValue) {
    const plansRes = validateEditPlans(input.editPlans, scriptsValue, sourceValue, sourcesById);
    c.merge(plansRes.ok ? plansRes.warnings : plansRes.issues);
    if (plansRes.ok) editPlans = plansRes.value;
  } else if (input.editPlans !== undefined) {
    c.error(
      'editPlans',
      'state',
      'Không thể kiểm định kế hoạch dựng nếu nguồn hoặc kịch bản không hợp lệ.',
    );
  }

  return c.result(() => {
    const manifest: BatchManifestContract = {
      contractVersion: CONTRACT_VERSION,
      id: (input.id as string).trim(),
      createdAt: input.createdAt as string,
      source: sourceValue as SourceAssetContract,
      ...(sourceAssetsValue ? { sourceAssets: sourceAssetsValue } : {}),
      ...(sourceAnalysesValue ? { sourceAnalyses: sourceAnalysesValue } : {}),
      config: configValue as BatchConfigContract,
      scripts: (scriptsRes as Extract<typeof scriptsRes, { ok: true }>).value,
      ...(editPlans ? { editPlans } : {}),
    };
    deepFreeze(manifest);
    validatedManifestRegistry.add(manifest);
    return manifest as ValidatedBatchManifest;
  });
}

export function isValidatedManifest(value: unknown): value is ValidatedBatchManifest {
  return typeof value === 'object' && value !== null && validatedManifestRegistry.has(value);
}

export function assertValidatedManifest(value: unknown): asserts value is ValidatedBatchManifest {
  if (!isValidatedManifest(value)) {
    throw new ContractViolationError(
      'Manifest chưa qua kiểm định DATA-CONTRACT — không được phép đưa vào hàng đợi sản xuất.',
    );
  }
}

// ─── JSON Script Import & Session Draft Helpers ───────────────────────────────

/**
 * Normalises a user-supplied JSON import (array or `{ scripts: [...] }` of
 * partial items) into full `VideoScriptItem` records and validates them.
 */
export function parseScriptsImport(
  text: string,
  config: Pick<BatchConfigContract, 'videoCount' | 'clipDurationSec'> | null,
  source: Pick<SourceAssetContract, 'durationSec'> | null = null,
): ValidationResult<VideoScriptItem[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      issues: [
        {
          path: '',
          code: 'format',
          message: `JSON không hợp lệ: ${err instanceof Error ? err.message : String(err)}`,
          severity: 'error',
        },
      ],
    };
  }

  const list = isRecord(raw) && Array.isArray(raw.scripts) ? raw.scripts : raw;
  if (!Array.isArray(list)) {
    return validateVideoScriptList(list, config, source);
  }

  const normalised = list.map((item: unknown, index) => {
    if (!isRecord(item)) return item;
    return {
      slotIndex: index,
      title: isString(item.title) ? item.title : `Video #${index + 1}`,
      hook: item.hook ?? '',
      body: item.body ?? '',
      caption: item.caption ?? '',
      targetDurationSec:
        item.targetDurationSec ?? config?.clipDurationSec ?? DEFAULT_BATCH_CONFIG.clipDurationSec,
      contentText:
        item.contentText ??
        [item.hook, item.body, item.caption]
          .filter((value): value is string => isString(value) && value.trim().length > 0)
          .join(' '),
      startOffsetSec: item.startOffsetSec ?? null,
      overlay: isRecord(item.overlay)
        ? { ...DEFAULT_OVERLAY_STYLE, ...item.overlay }
        : { ...DEFAULT_OVERLAY_STYLE },
      ...(item.marketingAngle !== undefined ? { marketingAngle: item.marketingAngle } : {}),
      ...(item.voiceOverride !== undefined ? { voiceOverride: item.voiceOverride } : {}),
    };
  });

  return validateVideoScriptList(normalised, config, source);
}

/** Lenient structural parser for drafts restored from `localStorage`. Returns `null` if unusable. */
export function parseSessionDraft(raw: unknown): SessionDraft | null {
  if (
    !isRecord(raw) ||
    (raw.contractVersion !== CONTRACT_VERSION && raw.contractVersion !== '1.0.0')
  ) {
    return null;
  }
  if (!isIsoTimestamp(raw.savedAt) || !Array.isArray(raw.scripts) || !isRecord(raw.config)) {
    return null;
  }

  const configRes = validateBatchConfigContract(raw.config);
  if (!configRes.ok) return null;

  const sourceRes = raw.sourceAsset === null ? null : validateSourceAssetContract(raw.sourceAsset);
  const restoredAssets: SourceAssetContract[] = [];
  if (Array.isArray(raw.sourceAssets)) {
    for (const item of raw.sourceAssets.slice(0, LIMITS.maxSourceAssets)) {
      const res = validateSourceAssetContract(item);
      if (res.ok) restoredAssets.push(res.value);
    }
  }

  // Keep in-progress scripts even when unfinished so the user does not lose edits on reload.
  const scripts: VideoScriptItem[] = raw.scripts.filter(isRecord).map((slot, index) => {
    const overlayRes = validateOverlayStyle(slot.overlay, 'overlay');
    return {
      slotIndex: index,
      title: isString(slot.title) ? slot.title : `Video #${index + 1}`,
      hook: isString(slot.hook) ? slot.hook : '',
      body: isString(slot.body) ? slot.body : '',
      caption: isString(slot.caption) ? slot.caption : '',
      targetDurationSec: isFiniteNumber(slot.targetDurationSec)
        ? slot.targetDurationSec
        : configRes.value.clipDurationSec,
      contentText: isString(slot.contentText)
        ? slot.contentText
        : [slot.hook, slot.body, slot.caption]
            .filter((value): value is string => isString(value) && value.trim().length > 0)
            .join(' '),
      startOffsetSec: isFiniteNumber(slot.startOffsetSec) ? slot.startOffsetSec : null,
      overlay: overlayRes.ok ? overlayRes.value : { ...DEFAULT_OVERLAY_STYLE },
      ...(includes(MARKETING_ANGLES, slot.marketingAngle)
        ? { marketingAngle: slot.marketingAngle }
        : {}),
      ...(includes(TTS_VOICES, slot.voiceOverride) ? { voiceOverride: slot.voiceOverride } : {}),
    };
  });

  let restoredBrief: ProductBriefContract | undefined;
  if (isRecord(raw.productBrief)) {
    const pb = raw.productBrief;
    const rawUsps = Array.isArray(pb.uspList) ? pb.uspList : [];
    const uspList: [string, string, string] = [
      isString(rawUsps[0]) ? rawUsps[0] : '',
      isString(rawUsps[1]) ? rawUsps[1] : '',
      isString(rawUsps[2]) ? rawUsps[2] : '',
    ];
    const rawAngles = Array.isArray(pb.selectedAngles)
      ? pb.selectedAngles.filter((angle): angle is MarketingAngle =>
          includes(MARKETING_ANGLES, angle),
        )
      : [];
    restoredBrief = {
      productName: isString(pb.productName) ? pb.productName : '',
      targetAudience: isString(pb.targetAudience) ? pb.targetAudience : '',
      uspList,
      offerCta: isString(pb.offerCta) ? pb.offerCta : '',
      toneStyle: includes(PRODUCT_TONE_STYLES, pb.toneStyle)
        ? pb.toneStyle
        : DEFAULT_PRODUCT_BRIEF.toneStyle,
      autoRotateVoices:
        typeof pb.autoRotateVoices === 'boolean'
          ? pb.autoRotateVoices
          : DEFAULT_PRODUCT_BRIEF.autoRotateVoices,
      selectedAngles: rawAngles.length > 0 ? rawAngles : [...MARKETING_ANGLES],
    };
  }

  return {
    contractVersion: CONTRACT_VERSION,
    savedAt: raw.savedAt,
    sourceAsset: sourceRes?.ok ? sourceRes.value : (restoredAssets[0] ?? null),
    ...(restoredAssets.length > 0 ? { sourceAssets: restoredAssets } : {}),
    config: configRes.value,
    scripts,
    ...(restoredBrief ? { productBrief: restoredBrief } : {}),
  };
}

/** Filters validation issues matching a given object path prefix (e.g. `scripts[0]`). */
export function issuesForPath(
  issues: readonly ValidationIssue[],
  prefix: string,
): ValidationIssue[] {
  return issues.filter(
    (issue) =>
      issue.path === prefix ||
      issue.path.startsWith(`${prefix}.`) ||
      issue.path.startsWith(`${prefix}[`),
  );
}
