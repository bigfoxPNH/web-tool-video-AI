/**
 * Feature State Store (`video-batch`) — the ONLY bridge between React UI and
 * domain/services/adapters.
 *
 * UI pages & components subscribe via `useBatchStudioStore(selector)` and
 * invoke `batchStudioActions`. No React/antd imports exist below this layer.
 */
import { useSyncExternalStore } from 'react';

import {
  AI_VOICE_CANVAS_ADAPTER_ID,
  AiVoiceCanvasAdapter,
} from '../../../adapters/aiVoiceCanvasAdapter';
import {
  BROWSER_CANVAS_ADAPTER_ID,
  BrowserCanvasAdapter,
  generateSyntheticSourceVideo,
} from '../../../adapters/browserCanvasAdapter';
import {
  PRO_EDITOR_CANVAS_ADAPTER_ID,
  ProEditorCanvasAdapter,
} from '../../../adapters/proEditorCanvasAdapter';
import {
  AI_TONES,
  AI_TONE_LABELS,
  ScriptGeneratorError,
  clearAiProviderConfig,
  generateScriptsWithAiAdapter,
  loadAiProviderConfig,
  saveAiProviderConfig,
  type AiProviderConfig,
  type AiScriptBrief,
  type AiTone,
} from '../../../adapters/scriptGeneratorAdapter';
import {
  autoConnectAndWakeTtsServer,
  checkLocalTtsHealth as probeLocalTtsHealth,
  ensureDecodableAudioBuffer,
  loadTtsSettings,
  saveTtsSettings,
  synthesizeSpeechWithTtsAdapter,
  type AutoConnectTtsOptions,
} from '../../../adapters/ttsAdapter';
import {
  createAdapterRegistry,
  type AdapterCapabilities,
} from '../../../adapters/videoRenderAdapter';
import {
  WEBCODECS_TURBO_ADAPTER_ID,
  WebCodecsTurboAdapter,
} from '../../../adapters/webCodecsAdapter';
import {
  CONTRACT_VERSION,
  DEFAULT_BATCH_CONFIG,
  DEFAULT_BGM_CONFIG,
  DEFAULT_BRAND_KIT,
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_VOICE_CONFIG,
  LIMITS,
  createEmptyProductBrief,
  createEmptyVideoScriptItem,
  type BatchConfigContract,
  type BatchManifestContract,
  type BatchRunSummary,
  type BgmConfigContract,
  type BrandKitContract,
  type ExportHistoryEntry,
  type OverlayStyle,
  type ProductBriefContract,
  type QueueSnapshot,
  type SourceAnalysisContract,
  type SourceAssetContract,
  type TtsVoice,
  type ValidatedBatchManifest,
  type ValidationIssue,
  type ValidationResult,
  type VideoEditPlanContract,
  type VideoScriptItem,
  type VoiceConfigContract,
} from '../../../domain/contracts';
import { createSampleScriptsCsv, parseScriptsCsv } from '../../../domain/csvScriptParser';
import { resolveDefaultTtsEndpoint } from '../../../domain/ttsConfig';
import {
  FIXTURE_BATCH_CONFIG,
  FIXTURE_SCRIPTS_IMPORT_JSON,
  FIXTURE_SYNTHETIC_SOURCE,
  FIXTURE_VIDEO_SCRIPTS,
} from '../../../domain/fixtures';
import {
  parseScriptsImport,
  validateBatchConfigContract,
  validateBatchManifest,
  validateProductBrief,
  validateSourceAssetContract,
  validateVideoScriptList,
} from '../../../domain/validators';
import { isSupportedBgmFile } from '../../../services/audioMasteringService';
import { BatchQueueEngine } from '../../../services/batchQueueEngine';
import { captureThumbnail, inspectSourceFile } from '../../../services/mediaInspector';
import {
  buildProductBatchScripts,
  enrichBatchScriptsWithByokLlm,
  getSampleProductBrief,
} from '../../../services/productBatchFactoryService';
import { buildUniqueEditPlans, reshuffleSingleVideoPlan } from '../../../services/smartEditPlanner';
import {
  SourceAnalysisAbortedError,
  analyzeSourceVideo,
} from '../../../services/sourceVideoAnalyzer';
import {
  createStorageService,
  downloadBlob,
  type StorageEstimate,
} from '../../../services/storageService';
import { subscribeVisibilityChange } from '../../../services/wakeLockService';
import { buildBatchZipBlob } from '../../../services/zipExportService';

// ─── State Types ──────────────────────────────────────────────────────────────

export type StudioStep = 'source' | 'scripts' | 'run' | 'history';

export interface SourcePoolItem {
  asset: SourceAssetContract;
  file: Blob | null;
  previewUrl: string | null;
  thumbnailUrl: string | null;
  analysisStatus: 'idle' | 'analyzing' | 'ready' | 'error';
  analysisProgress: number;
  analysisStage: string | null;
  analysis: SourceAnalysisContract | null;
  error: string | null;
}

export interface BatchAnalysisProgress {
  active: boolean;
  currentIndex: number;
  total: number;
  fileName: string;
  percent: number;
  label: string;
}

export interface SourceState {
  status: 'empty' | 'inspecting' | 'generating' | 'ready' | 'error';
  file: Blob | null;
  asset: SourceAssetContract | null;
  previewUrl: string | null;
  thumbnailUrl: string | null;
  /** Progress of procedural fixture video generation in [0, 1]. */
  progress: number;
  error: string | null;
  /** Source metadata restored from localStorage draft; user re-selects the local file. */
  pendingReselect: SourceAssetContract | null;
  /** Deep scene/quality/audio analysis state for TASK-011. */
  analysisStatus: 'idle' | 'analyzing' | 'ready' | 'error';
  analysisProgress: number;
  analysisStage: string | null;
  analysis: SourceAnalysisContract | null;
  /** Multi-source MP4 pool (TASK-017, up to 20 files). */
  pool: SourcePoolItem[];
  /** Currently previewed `SourceAssetContract.id` in the pool. */
  activeSourceId: string | null;
  /** Map of deep source analyses keyed by `SourceAssetContract.id`. */
  analysesById: Record<string, SourceAnalysisContract>;
  /** Sequential multi-file inspection/analysis progress indicator. */
  batchAnalysis: BatchAnalysisProgress | null;
  /** Filenames skipped during drag-and-drop (wrong format or duplicate). */
  rejectedFiles: string[];
}

export interface ValidationState {
  sourceIssues: ValidationIssue[];
  configIssues: ValidationIssue[];
  scriptIssues: ValidationIssue[];
  issuesBySlot: Record<number, ValidationIssue[]>;
  sourceReady: boolean;
  configValid: boolean;
  scriptsValid: boolean;
  /** True only when all DATA-CONTRACT gates pass. */
  canQueue: boolean;
  errorCount: number;
  warningCount: number;
}

export interface HistoryState {
  entries: ExportHistoryEntry[];
  loading: boolean;
  error: string | null;
  estimate: StorageEstimate | null;
}

export {
  AI_TONES,
  AI_TONE_LABELS,
  AI_VOICE_CANVAS_ADAPTER_ID,
  type AiProviderConfig,
  type AiScriptBrief,
  type AiTone,
};

export type AiApplyMode = 'overwrite' | 'fill-empty';

export interface AiGeneratorState {
  provider: AiProviderConfig;
  generating: boolean;
  error: string | null;
}

export interface BgmAssetState {
  blob: Blob | null;
  fileName: string | null;
  sizeBytes: number;
  error: string | null;
}

export interface LogoAssetState {
  blob: Blob | null;
  fileName: string | null;
  previewUrl: string | null;
  sizeBytes: number;
  error: string | null;
}

export interface LocalTtsHealthState {
  status: 'idle' | 'checking' | 'connected' | 'disconnected';
  hostLabel: string;
  voices: string[];
  error: string | null;
}

export interface BatchStudioState {
  step: StudioStep;
  source: SourceState;
  bgm: BgmAssetState;
  logo: LogoAssetState;
  config: BatchConfigContract;
  scripts: VideoScriptItem[];
  /** Product brief for 1-Click Product-to-Batch Factory (TASK-022, persisted in localStorage). */
  productBrief: ProductBriefContract;
  /** True while optional BYOK LLM enrichment is running in 1-Click Factory. */
  factoryGenerating: boolean;
  /** Per-slot reshuffled edit plans (TASK-015) so 1-click reshuffle leaves other slots untouched. */
  planOverrides: Record<number, VideoEditPlanContract>;
  validation: ValidationState;
  manifest: ValidatedBatchManifest | null;
  queue: QueueSnapshot;
  lastSummary: BatchRunSummary | null;
  adapters: AdapterCapabilities[];
  adapterId: string;
  adapterAvailable: boolean | null;
  history: HistoryState;
  ai: AiGeneratorState;
  draftSavedAt: string | null;
  /** True when the user switched away from the tab while a batch render was running (TASK-016). */
  tabHiddenDuringRun: boolean;
  /** True while packing completed outputs into a .ZIP archive (TASK-016). */
  zipExporting: boolean;
  /** Live 3s TTS voice preview state. */
  ttsPreviewing: boolean;
  ttsPreviewError: string | null;
  /** Live health check state for local TTS server (TASK-018). */
  localTtsHealth: LocalTtsHealthState;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  issues?: ValidationIssue[];
}

export type VideoScriptPatch = Partial<Omit<VideoScriptItem, 'slotIndex' | 'overlay'>> & {
  overlay?: Partial<OverlayStyle>;
};

// ─── Infrastructure Singletons ────────────────────────────────────────────────

const storage = createStorageService();
const registry = createAdapterRegistry();
registry.register(PRO_EDITOR_CANVAS_ADAPTER_ID, () => new ProEditorCanvasAdapter());
registry.register(WEBCODECS_TURBO_ADAPTER_ID, () => new WebCodecsTurboAdapter());
registry.register(BROWSER_CANVAS_ADAPTER_ID, () => new BrowserCanvasAdapter());
registry.register(AI_VOICE_CANVAS_ADAPTER_ID, () => new AiVoiceCanvasAdapter());

let engine = new BatchQueueEngine(registry.get(PRO_EDITOR_CANVAS_ADAPTER_ID), { maxAttempts: 2 });
let unsubscribeEngine = engine.subscribe((queue) => setState({ queue }));
let sourceToken = 0;
let ttsHealthToken = 0;
let reshuffleNonce = 1;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let aiAbortController: AbortController | null = null;
let analysisAbortController: AbortController | null = null;

// ─── Pure State Helpers ───────────────────────────────────────────────────────

const SLOT_PATH_RE = /^scripts\[(\d+)\]/u;

function computeValidation(
  source: SourceState,
  config: BatchConfigContract,
  scripts: VideoScriptItem[],
): ValidationState {
  const sourceRes: ValidationResult<SourceAssetContract> = source.asset
    ? validateSourceAssetContract(source.asset)
    : {
        ok: false,
        issues: [
          {
            path: 'source',
            code: 'required',
            message: 'Chưa chọn video suộc gốc.',
            severity: 'error',
          },
        ],
      };

  const sourceIssues = sourceRes.ok ? sourceRes.warnings : sourceRes.issues;
  const validSource = sourceRes.ok ? sourceRes.value : null;

  const configRes = validateBatchConfigContract(config, validSource);
  const configIssues = configRes.ok ? configRes.warnings : configRes.issues;

  const scriptsRes = validateVideoScriptList(
    scripts,
    configRes.ok ? configRes.value : config,
    validSource,
  );
  const scriptIssues = scriptsRes.ok ? scriptsRes.warnings : scriptsRes.issues;

  const issuesBySlot: Record<number, ValidationIssue[]> = {};
  for (const issue of scriptIssues) {
    const match = SLOT_PATH_RE.exec(issue.path);
    if (match) {
      const slotIndex = Number(match[1]);
      (issuesBySlot[slotIndex] ??= []).push(issue);
    }
  }

  const allIssues = [...sourceIssues, ...configIssues, ...scriptIssues];
  const sourceReady = sourceRes.ok && source.file !== null && source.status === 'ready';

  return {
    sourceIssues,
    configIssues,
    scriptIssues,
    issuesBySlot,
    sourceReady,
    configValid: configRes.ok,
    scriptsValid: scriptsRes.ok,
    canQueue: sourceReady && configRes.ok && scriptsRes.ok,
    errorCount: allIssues.filter((i) => i.severity === 'error').length,
    warningCount: allIssues.filter((i) => i.severity === 'warning').length,
  };
}

function resizeScripts(scripts: VideoScriptItem[], count: number): VideoScriptItem[] {
  if (!Number.isInteger(count) || count < LIMITS.minVideoCount || count > LIMITS.maxVideoCount) {
    return scripts;
  }
  if (count === scripts.length) return scripts;
  if (count < scripts.length) {
    return scripts.slice(0, count).map((item, idx) => ({ ...item, slotIndex: idx }));
  }
  return [
    ...scripts,
    ...Array.from({ length: count - scripts.length }, (_, offset) =>
      createEmptyVideoScriptItem(scripts.length + offset),
    ),
  ];
}

const cloneScripts = (list: readonly VideoScriptItem[]): VideoScriptItem[] =>
  list.map((slot, index) => ({ ...slot, slotIndex: index, overlay: { ...slot.overlay } }));

const emptySource = (pendingReselect: SourceAssetContract | null = null): SourceState => ({
  status: 'empty',
  file: null,
  asset: null,
  previewUrl: null,
  thumbnailUrl: null,
  progress: 0,
  error: null,
  pendingReselect,
  analysisStatus: 'idle',
  analysisProgress: 0,
  analysisStage: null,
  analysis: null,
  pool: [],
  activeSourceId: null,
  analysesById: {},
  batchAnalysis: null,
  rejectedFiles: [],
});

function syncSourceStateFromPool(
  pool: SourcePoolItem[],
  base: SourceState,
  overrides: Partial<SourceState> = {},
): SourceState {
  const active =
    pool.find((item) => item.asset.id === (overrides.activeSourceId ?? base.activeSourceId)) ??
    pool[0] ??
    null;
  const analysesById: Record<string, SourceAnalysisContract> = {};
  for (const item of pool) {
    if (item.analysis) analysesById[item.asset.id] = item.analysis;
  }
  const anyReady = pool.some((item) => item.file !== null);
  const anyAnalyzing = pool.some((item) => item.analysisStatus === 'analyzing');
  const allAnalyzed = pool.length > 0 && pool.every((item) => item.analysisStatus === 'ready');

  return {
    ...base,
    pool,
    activeSourceId: active?.asset.id ?? null,
    analysesById,
    status: pool.length === 0 ? 'empty' : anyReady ? 'ready' : 'error',
    file: active?.file ?? null,
    asset: active?.asset ?? null,
    previewUrl: active?.previewUrl ?? null,
    thumbnailUrl: active?.thumbnailUrl ?? null,
    progress: pool.length > 0 ? 1 : 0,
    error: active?.error ?? null,
    pendingReselect: pool.length > 0 ? null : base.pendingReselect,
    analysisStatus: anyAnalyzing
      ? 'analyzing'
      : allAnalyzed
        ? 'ready'
        : (active?.analysisStatus ?? 'idle'),
    analysisProgress: active?.analysisProgress ?? 0,
    analysisStage: active?.analysisStage ?? null,
    analysis: active?.analysis ?? null,
    ...overrides,
  };
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function extractHostLabel(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '127.0.0.1:5050';
  try {
    return new URL(trimmed).host;
  } catch {
    return trimmed;
  }
}

// ─── Store Core ───────────────────────────────────────────────────────────────

function createInitialState(restoreDraft: boolean): BatchStudioState {
  const draft = restoreDraft ? storage.loadDraft() : null;
  const savedTts = loadTtsSettings();
  const rawConfig: BatchConfigContract = draft?.config ?? { ...DEFAULT_BATCH_CONFIG };
  const mergedVoiceConfig: VoiceConfigContract = {
    ...DEFAULT_VOICE_CONFIG,
    ...rawConfig.voiceConfig,
    ...(savedTts ?? {}),
  };
  const config: BatchConfigContract = {
    ...DEFAULT_BATCH_CONFIG,
    ...rawConfig,
    colorGradePreset: rawConfig.colorGradePreset ?? DEFAULT_BATCH_CONFIG.colorGradePreset,
    enableSpeedRamp: rawConfig.enableSpeedRamp ?? DEFAULT_BATCH_CONFIG.enableSpeedRamp,
    multiSourceStrategy:
      rawConfig.multiSourceStrategy ?? DEFAULT_BATCH_CONFIG.multiSourceStrategy ?? 'cross-mix-all',
    voiceConfig: mergedVoiceConfig,
    bgmConfig: { ...DEFAULT_BGM_CONFIG, ...rawConfig.bgmConfig },
    brandKit: { ...DEFAULT_BRAND_KIT, ...rawConfig.brandKit },
  };
  const scripts = resizeScripts(draft ? cloneScripts(draft.scripts) : [], config.videoCount);
  const source = emptySource(draft?.sourceAsset ?? null);
  const productBrief: ProductBriefContract = draft?.productBrief
    ? {
        ...draft.productBrief,
        uspList: [...draft.productBrief.uspList] as [string, string, string],
        selectedAngles: [...draft.productBrief.selectedAngles],
      }
    : createEmptyProductBrief();

  return {
    step: 'source',
    source,
    bgm: {
      blob: null,
      fileName: config.bgmConfig?.fileName ?? null,
      sizeBytes: 0,
      error: null,
    },
    logo: {
      blob: null,
      fileName: config.brandKit?.logoFileName ?? null,
      previewUrl: null,
      sizeBytes: 0,
      error: null,
    },
    config,
    scripts,
    productBrief,
    factoryGenerating: false,
    planOverrides: {},
    validation: computeValidation(source, config, scripts),
    manifest: null,
    queue: engine.getSnapshot(),
    lastSummary: null,
    adapters: registry.list(),
    adapterId: PRO_EDITOR_CANVAS_ADAPTER_ID,
    adapterAvailable: null,
    history: { entries: [], loading: false, error: null, estimate: null },
    ai: {
      provider: loadAiProviderConfig(),
      generating: false,
      error: null,
    },
    draftSavedAt: draft?.savedAt ?? null,
    tabHiddenDuringRun: false,
    zipExporting: false,
    ttsPreviewing: false,
    ttsPreviewError: null,
    localTtsHealth: {
      status: 'idle',
      hostLabel: extractHostLabel(mergedVoiceConfig.localBaseUrl),
      voices: [],
      error: null,
    },
  };
}

let state: BatchStudioState = createInitialState(true);
const listeners = new Set<() => void>();

function setState(patch: Partial<BatchStudioState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const poolAssets = state.source.pool.map((item) => item.asset);
    storage.saveDraft({
      sourceAsset: state.source.asset ?? state.source.pendingReselect,
      ...(poolAssets.length > 0 ? { sourceAssets: poolAssets } : {}),
      config: state.config,
      scripts: state.scripts,
      productBrief: state.productBrief,
    });
    setState({ draftSavedAt: new Date().toISOString() });
  }, 350);
}

function commitInputs(
  patch: Partial<Pick<BatchStudioState, 'source' | 'config' | 'scripts'>>,
): void {
  const source = patch.source ?? state.source;
  const config = patch.config ?? state.config;
  const scripts = patch.scripts ?? state.scripts;
  setState({
    ...patch,
    validation: computeValidation(source, config, scripts),
    manifest: null,
  });
  schedulePersist();
}

function revokeSourcePreview(source: SourceState): void {
  const revoked = new Set<string>();
  if (source.previewUrl) {
    URL.revokeObjectURL(source.previewUrl);
    revoked.add(source.previewUrl);
  }
  for (const item of source.pool) {
    if (item.previewUrl && !revoked.has(item.previewUrl)) {
      URL.revokeObjectURL(item.previewUrl);
      revoked.add(item.previewUrl);
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBatchStudioStore<T>(selector: (current: BatchStudioState) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => selector(state),
    () => selector(state),
  );
}

// ─── Bootstrap Browser Listeners ──────────────────────────────────────────────

if (typeof window !== 'undefined') {
  void registry
    .get(state.adapterId)
    .isAvailable()
    .then((adapterAvailable) => setState({ adapterAvailable }))
    .catch(() => setState({ adapterAvailable: false }));

  window.addEventListener('beforeunload', (event) => {
    if (engine.isRunning) event.preventDefault();
  });

  subscribeVisibilityChange((hidden) => {
    if (engine.isRunning && hidden) {
      setState({ tabHiddenDuringRun: true });
    } else if (!hidden && state.tabHiddenDuringRun) {
      setState({ tabHiddenDuringRun: false });
    }
  });

  void storage
    .getBgmBlob()
    .then((stored) => {
      if (!stored) return;
      setState({
        bgm: {
          blob: stored.blob,
          fileName: stored.fileName,
          sizeBytes: stored.blob.size,
          error: null,
        },
      });
    })
    .catch(() => undefined);

  void storage
    .getLogoBlob()
    .then((stored) => {
      if (!stored) return;
      setState({
        logo: {
          blob: stored.blob,
          fileName: stored.fileName,
          previewUrl:
            typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
              ? URL.createObjectURL(stored.blob)
              : null,
          sizeBytes: stored.blob.size,
          error: null,
        },
      });
    })
    .catch(() => undefined);
}

// ─── Persistence & Queue Runners ──────────────────────────────────────────────

async function persistRun(
  manifest: ValidatedBatchManifest,
  summary: BatchRunSummary,
): Promise<string | null> {
  const jobs = engine.getSnapshot().jobs;
  const entry: ExportHistoryEntry = {
    id: manifest.id,
    batchId: manifest.id,
    contractVersion: CONTRACT_VERSION,
    createdAt: manifest.createdAt,
    finishedAt: summary.finishedAt,
    sourceFileName: manifest.source.fileName,
    adapterId: state.adapterId,
    config: {
      ...manifest.config,
      voiceConfig: manifest.config.voiceConfig ? { ...manifest.config.voiceConfig } : undefined,
      bgmConfig: manifest.config.bgmConfig ? { ...manifest.config.bgmConfig } : undefined,
      brandKit: manifest.config.brandKit ? { ...manifest.config.brandKit } : undefined,
    },
    summary: {
      status: summary.status,
      total: summary.total,
      completed: summary.completed,
      failed: summary.failed,
      cancelled: summary.cancelled,
    },
    jobs: jobs.map(({ id, slotIndex, title, status, error, output }) => ({
      id,
      slotIndex,
      title,
      status,
      error,
      output,
    })),
  };

  try {
    await storage.saveHistory(entry, engine.getOutputs());
    await batchStudioActions.refreshHistory();
    return null;
  } catch (err) {
    return `Không lưu được lịch sử phiên: ${errorMessage(err)}`;
  }
}

async function executeQueue(manifest: ValidatedBatchManifest): Promise<ActionResult> {
  setState({ lastSummary: null, tabHiddenDuringRun: false });
  const summary = await engine.run();
  setState({ lastSummary: summary, tabHiddenDuringRun: false });
  const storageWarning = await persistRun(manifest, summary);

  const summaryText =
    summary.status === 'cancelled'
      ? `Đã huỷ batch: ${summary.completed}/${summary.total} video hoàn tất.`
      : `Batch hoàn tất: ${summary.completed}/${summary.total} thành công, ${summary.failed} lỗi.`;

  return {
    ok: summary.failed === 0 && summary.status === 'completed',
    message: storageWarning ? `${summaryText} ${storageWarning}` : summaryText,
  };
}

// ─── Public Actions ───────────────────────────────────────────────────────────

export const batchStudioActions = {
  getState: (): BatchStudioState => state,

  goTo(step: StudioStep): void {
    setState({ step });
  },

  // ── Source Asset & Multi-Source MP4 Pool (TASK-017) ───────────────────────

  async loadSourceFile(file: File): Promise<ActionResult> {
    return batchStudioActions.addSourceFiles([file]);
  },

  async addSourceFiles(
    incomingFiles: readonly File[],
    options: { replace?: boolean } = {},
  ): Promise<ActionResult> {
    if (incomingFiles.length === 0) {
      return { ok: false, message: 'Chưa có file video nào được chọn.' };
    }

    const existingPool = options.replace ? [] : [...state.source.pool];
    const existingKeys = new Set(
      existingPool.map((item) => `${item.asset.fileName.toLowerCase()}::${item.asset.sizeBytes}`),
    );

    const invalidFiles: string[] = [];
    const duplicateFiles: string[] = [];
    const overflowFiles: string[] = [];
    const acceptedFiles: File[] = [];

    for (const file of incomingFiles) {
      const isMp4Ext = file.name.toLowerCase().endsWith('.mp4');
      const lowerMime = file.type.trim().toLowerCase();
      const isMp4Mime = lowerMime === 'video/mp4';
      if (!isMp4Ext || !isMp4Mime) {
        invalidFiles.push(file.name);
        continue;
      }
      const dedupeKey = `${file.name.toLowerCase()}::${file.size}`;
      if (existingKeys.has(dedupeKey)) {
        duplicateFiles.push(file.name);
        continue;
      }
      if (existingPool.length + acceptedFiles.length >= LIMITS.maxSourceAssets) {
        overflowFiles.push(file.name);
        continue;
      }
      existingKeys.add(dedupeKey);
      acceptedFiles.push(file);
    }

    const rejectedNotes: string[] = [];
    if (invalidFiles.length > 0) {
      rejectedNotes.push(
        `Đã bỏ qua ${invalidFiles.length} file không phải .mp4 (video/mp4): ${invalidFiles.join(', ')}`,
      );
    }
    if (duplicateFiles.length > 0) {
      rejectedNotes.push(
        `Đã bỏ qua ${duplicateFiles.length} file trùng lặp: ${duplicateFiles.join(', ')}`,
      );
    }
    if (overflowFiles.length > 0) {
      rejectedNotes.push(
        `Kho nguồn tối đa ${LIMITS.maxSourceAssets} video — đã bỏ qua: ${overflowFiles.join(', ')}`,
      );
    }

    if (acceptedFiles.length === 0) {
      const msg =
        rejectedNotes.join(' · ') ||
        'Chỉ chấp nhận video suộc gốc định dạng .mp4 với MIME type video/mp4.';
      setState({ source: { ...state.source, rejectedFiles: rejectedNotes } });
      return {
        ok: false,
        message: msg,
        issues: [
          {
            path: 'source',
            code: 'format',
            message: msg,
            severity: 'error',
          },
        ],
      };
    }

    const token = ++sourceToken;
    if (analysisAbortController) {
      analysisAbortController.abort();
      analysisAbortController = null;
    }

    if (options.replace) {
      revokeSourcePreview(state.source);
      await storage.clearAllSourceBlobs();
    }

    const workingPool: SourcePoolItem[] = options.replace ? [] : [...state.source.pool];
    const controller = new AbortController();
    analysisAbortController = controller;

    commitInputs({
      source: syncSourceStateFromPool(workingPool, state.source, {
        status: workingPool.length > 0 ? 'ready' : 'inspecting',
        rejectedFiles: rejectedNotes,
        batchAnalysis: {
          active: true,
          currentIndex: 1,
          total: acceptedFiles.length,
          fileName: acceptedFiles[0]!.name,
          percent: 0,
          label: `Đang phân tích video 1/${acceptedFiles.length}: ${acceptedFiles[0]!.name} (0%)`,
        },
      }),
    });
    setState({ planOverrides: {} });

    let addedCount = 0;
    const failedFiles: string[] = [];

    try {
      // Strictly sequential inspection + deep analysis to avoid blowing up browser video decoder RAM.
      for (let idx = 0; idx < acceptedFiles.length; idx += 1) {
        if (token !== sourceToken || controller.signal.aborted) {
          return { ok: false, message: 'Đã dừng nạp kho video nguồn.' };
        }
        const file = acceptedFiles[idx]!;
        const stepNo = idx + 1;
        const totalSteps = acceptedFiles.length;

        setState({
          source: syncSourceStateFromPool(workingPool, state.source, {
            status: workingPool.length > 0 ? 'ready' : 'inspecting',
            rejectedFiles: rejectedNotes,
            batchAnalysis: {
              active: true,
              currentIndex: stepNo,
              total: totalSteps,
              fileName: file.name,
              percent: 5,
              label: `Đang đọc metadata video ${stepNo}/${totalSteps}: ${file.name} (5%)`,
            },
          }),
        });

        try {
          const rawMeta = await inspectSourceFile(file);
          const thumbnailUrl = await captureThumbnail(file, Math.min(1, rawMeta.durationSec / 2));
          if (token !== sourceToken || controller.signal.aborted) {
            return { ok: false, message: 'Đã chuyển sang phiên chọn file khác.' };
          }
          const validated = validateSourceAssetContract(rawMeta);
          if (!validated.ok) {
            failedFiles.push(`${file.name} (${validated.issues[0]?.message ?? 'không đạt chuẩn'})`);
            continue;
          }

          await storage.saveSourceBlobById(validated.value.id, file, validated.value.fileName);
          const previewUrl =
            typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
              ? URL.createObjectURL(file)
              : null;

          const newItem: SourcePoolItem = {
            asset: validated.value,
            file,
            previewUrl,
            thumbnailUrl,
            analysisStatus: 'analyzing',
            analysisProgress: 0,
            analysisStage: `Đang phân tích video ${stepNo}/${totalSteps}: ${file.name} (0%)`,
            analysis: null,
            error: null,
          };
          workingPool.push(newItem);
          addedCount += 1;

          commitInputs({
            source: syncSourceStateFromPool(workingPool, state.source, {
              activeSourceId: state.source.activeSourceId ?? validated.value.id,
              rejectedFiles: rejectedNotes,
              batchAnalysis: {
                active: true,
                currentIndex: stepNo,
                total: totalSteps,
                fileName: file.name,
                percent: 10,
                label: `Đang phân tích video ${stepNo}/${totalSteps}: ${file.name} (10%)`,
              },
            }),
          });

          let lastBucket = -1;
          const analysis = await analyzeSourceVideo({
            sourceId: validated.value.id,
            file,
            durationSec: validated.value.durationSec,
            signal: controller.signal,
            onAnalyzeProgress: (ratio) => {
              if (token !== sourceToken) return;
              const pct = Math.round(ratio * 100);
              const bucket = Math.floor(ratio * 25);
              if (bucket !== lastBucket || ratio >= 1) {
                lastBucket = bucket;
                const label = `Đang phân tích video ${stepNo}/${totalSteps}: ${file.name} (${pct}%)`;
                newItem.analysisProgress = ratio;
                newItem.analysisStage = label;
                setState({
                  source: syncSourceStateFromPool([...workingPool], state.source, {
                    rejectedFiles: rejectedNotes,
                    batchAnalysis: {
                      active: true,
                      currentIndex: stepNo,
                      total: totalSteps,
                      fileName: file.name,
                      percent: pct,
                      label,
                    },
                  }),
                });
              }
            },
          });

          if (token !== sourceToken)
            return { ok: false, message: 'Đã chuyển sang chọn file khác.' };
          newItem.analysisStatus = 'ready';
          newItem.analysisProgress = 1;
          newItem.analysisStage = 'Hoàn tất phân tích';
          newItem.analysis = analysis;

          commitInputs({
            source: syncSourceStateFromPool([...workingPool], state.source, {
              rejectedFiles: rejectedNotes,
              batchAnalysis: stepNo < totalSteps ? state.source.batchAnalysis : null,
            }),
          });
        } catch (err) {
          if (err instanceof SourceAnalysisAbortedError || controller.signal.aborted) {
            return { ok: false, message: 'Đã huỷ phân tích video nguồn.' };
          }
          failedFiles.push(`${file.name} (${errorMessage(err)})`);
        }
      }

      const finalNotes = [
        ...rejectedNotes,
        ...(failedFiles.length > 0 ? [`Không đọc được: ${failedFiles.join(', ')}`] : []),
      ];
      commitInputs({
        source: syncSourceStateFromPool([...workingPool], state.source, {
          batchAnalysis: null,
          rejectedFiles: finalNotes,
        }),
      });

      if (addedCount === 0) {
        return {
          ok: false,
          message: finalNotes.join(' · ') || 'Không nạp được video MP4 nào.',
        };
      }
      const successMsg =
        addedCount === 1
          ? `Đã nạp & phân tích video "${workingPool[workingPool.length - 1]?.asset.fileName}" (tổng ${workingPool.length} video trong kho).`
          : `Đã nạp & phân tích ${addedCount} video .MP4 (tổng ${workingPool.length} video trong kho).`;
      return {
        ok: true,
        message: finalNotes.length > 0 ? `${successMsg} ${finalNotes.join(' · ')}` : successMsg,
      };
    } finally {
      if (analysisAbortController === controller) {
        analysisAbortController = null;
      }
    }
  },

  selectActiveSource(sourceAssetId: string): void {
    if (!state.source.pool.some((item) => item.asset.id === sourceAssetId)) return;
    setState({
      source: syncSourceStateFromPool(state.source.pool, state.source, {
        activeSourceId: sourceAssetId,
      }),
    });
  },

  async removeSourceFromPool(sourceAssetId: string): Promise<void> {
    const target = state.source.pool.find((item) => item.asset.id === sourceAssetId);
    if (!target) return;
    if (target.previewUrl) URL.revokeObjectURL(target.previewUrl);
    await storage.deleteSourceBlobById(sourceAssetId);
    const remaining = state.source.pool.filter((item) => item.asset.id !== sourceAssetId);
    commitInputs({
      source:
        remaining.length === 0
          ? emptySource()
          : syncSourceStateFromPool(remaining, state.source, {
              activeSourceId:
                state.source.activeSourceId === sourceAssetId
                  ? remaining[0]!.asset.id
                  : state.source.activeSourceId,
            }),
    });
    setState({ planOverrides: {} });
  },

  /** Generates a synthetic demo source video in-browser and loads fixture config + scripts. */
  async loadFixtureDemo(): Promise<ActionResult> {
    if (engine.isRunning) return { ok: false, message: 'Hàng đợi đang chạy.' };
    const token = ++sourceToken;
    revokeSourcePreview(state.source);

    commitInputs({
      source: { ...emptySource(), status: 'generating', progress: 0 },
      config: { ...FIXTURE_BATCH_CONFIG },
      scripts: cloneScripts(FIXTURE_VIDEO_SCRIPTS),
    });

    try {
      let lastBucket = 0;
      const file = await generateSyntheticSourceVideo(FIXTURE_SYNTHETIC_SOURCE, {
        onProgress: (ratio) => {
          const bucket = Math.floor(ratio * 40);
          if (bucket !== lastBucket && token === sourceToken) {
            lastBucket = bucket;
            setState({ source: { ...state.source, progress: ratio } });
          }
        },
      });
      if (token !== sourceToken) return { ok: false, message: 'Đã huỷ tạo video mẫu.' };
      return await batchStudioActions.addSourceFiles([file], { replace: true });
    } catch (err) {
      commitInputs({ source: { ...emptySource(), status: 'error', error: errorMessage(err) } });
      return { ok: false, message: errorMessage(err) };
    }
  },

  clearSource(): void {
    sourceToken++;
    if (analysisAbortController) {
      analysisAbortController.abort();
      analysisAbortController = null;
    }
    revokeSourcePreview(state.source);
    void storage.clearAllSourceBlobs();
    commitInputs({ source: emptySource() });
    setState({ planOverrides: {} });
  },

  // ── Batch Config & Scripts ────────────────────────────────────────────────

  updateConfig(patch: Partial<BatchConfigContract>): void {
    const config: BatchConfigContract = {
      ...state.config,
      ...patch,
      voiceConfig: patch.voiceConfig
        ? { ...DEFAULT_VOICE_CONFIG, ...state.config.voiceConfig, ...patch.voiceConfig }
        : { ...DEFAULT_VOICE_CONFIG, ...state.config.voiceConfig },
      bgmConfig: patch.bgmConfig
        ? { ...DEFAULT_BGM_CONFIG, ...state.config.bgmConfig, ...patch.bgmConfig }
        : { ...DEFAULT_BGM_CONFIG, ...state.config.bgmConfig },
      brandKit: patch.brandKit
        ? { ...DEFAULT_BRAND_KIT, ...state.config.brandKit, ...patch.brandKit }
        : { ...DEFAULT_BRAND_KIT, ...state.config.brandKit },
    };
    if (patch.voiceConfig && config.voiceConfig) {
      saveTtsSettings(config.voiceConfig);
    }
    const nextScripts = resizeScripts(state.scripts, config.videoCount);
    const shouldClearOverrides =
      patch.videoCount !== undefined ||
      patch.colorGradePreset !== undefined ||
      patch.enableSpeedRamp !== undefined ||
      patch.multiSourceStrategy !== undefined ||
      patch.seed !== undefined;
    commitInputs({ config, scripts: nextScripts });
    if (shouldClearOverrides) {
      setState({ planOverrides: {} });
    }
  },

  updateBrandKit(patch: Partial<BrandKitContract>): void {
    const brandKit: BrandKitContract = {
      ...DEFAULT_BRAND_KIT,
      ...state.config.brandKit,
      ...patch,
    };
    commitInputs({ config: { ...state.config, brandKit } });
  },

  async loadLogoFile(file: File): Promise<ActionResult> {
    const lowerName = file.name.toLowerCase();
    const lowerType = file.type.toLowerCase();
    const validExt = lowerName.endsWith('.png') || lowerName.endsWith('.webp');
    const validMime = !lowerType || lowerType === 'image/png' || lowerType === 'image/webp';
    if (!validExt || !validMime) {
      const msg = 'Logo Watermark chỉ hỗ trợ định dạng ảnh .png hoặc .webp (nền trong suốt).';
      setState({ logo: { ...state.logo, error: msg } });
      return { ok: false, message: msg };
    }
    if (file.size === 0) {
      const msg = 'File ảnh logo đang bị rỗng.';
      setState({ logo: { ...state.logo, error: msg } });
      return { ok: false, message: msg };
    }
    if (state.logo.previewUrl) URL.revokeObjectURL(state.logo.previewUrl);
    await storage.saveLogoBlob(file, file.name);
    const previewUrl =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : null;
    setState({
      logo: {
        blob: file,
        fileName: file.name,
        previewUrl,
        sizeBytes: file.size,
        error: null,
      },
    });
    batchStudioActions.updateBrandKit({ logoEnabled: true, logoFileName: file.name });
    return { ok: true, message: `Đã nạp Logo "${file.name}" vào Brand Kit.` };
  },

  async clearLogoFile(): Promise<void> {
    if (state.logo.previewUrl) URL.revokeObjectURL(state.logo.previewUrl);
    await storage.clearLogoBlob();
    setState({
      logo: { blob: null, fileName: null, previewUrl: null, sizeBytes: 0, error: null },
    });
    batchStudioActions.updateBrandKit({ logoEnabled: false, logoFileName: null });
  },

  updateVoiceConfig(patch: Partial<VoiceConfigContract>): void {
    const voiceConfig: VoiceConfigContract = {
      ...DEFAULT_VOICE_CONFIG,
      ...state.config.voiceConfig,
      ...patch,
    };
    // Persist non-secret TTS settings immediately to localStorage (never apiKey).
    saveTtsSettings(voiceConfig);
    commitInputs({ config: { ...state.config, voiceConfig } });
    if (state.ttsPreviewError) {
      setState({ ttsPreviewError: null });
    }
    if (patch.localBaseUrl !== undefined) {
      setState({
        localTtsHealth: {
          ...state.localTtsHealth,
          hostLabel: extractHostLabel(voiceConfig.localBaseUrl),
        },
      });
    }
  },

  async checkLocalTtsHealth(
    urlOverride?: string,
    options?: { fetchImpl?: typeof fetch; timeoutMs?: number },
  ): Promise<LocalTtsHealthState> {
    const targetUrl = (
      urlOverride ??
      state.config.voiceConfig?.localBaseUrl ??
      DEFAULT_VOICE_CONFIG.localBaseUrl
    ).trim();
    const hostLabel = extractHostLabel(targetUrl);
    const token = ++ttsHealthToken;

    setState({
      localTtsHealth: {
        status: 'checking',
        hostLabel,
        voices: state.localTtsHealth.voices,
        error: null,
      },
    });

    const result = await probeLocalTtsHealth(targetUrl, options);
    const nextHealth: LocalTtsHealthState = result.ok
      ? {
          status: 'connected',
          hostLabel,
          voices: result.voices,
          error: null,
        }
      : {
          status: 'disconnected',
          hostLabel,
          voices: [],
          error: result.error ?? `Không kết nối được server giọng đọc cục bộ tại ${hostLabel}.`,
        };

    if (token === ttsHealthToken) {
      setState({ localTtsHealth: nextHealth });
    }
    return nextHealth;
  },

  /**
   * Silently probes & wakes the zero-config TTS server on Studio mount (TASK-024),
   * automatically switching between Cloud HTTPS and local `127.0.0.1:5050` when needed.
   */
  async autoWakeTtsServer(options?: AutoConnectTtsOptions): Promise<LocalTtsHealthState> {
    const voiceConfig = { ...DEFAULT_VOICE_CONFIG, ...state.config.voiceConfig };
    if (voiceConfig.providerMode === 'byok-cloud') {
      return state.localTtsHealth;
    }

    const token = ++ttsHealthToken;
    setState({
      localTtsHealth: {
        status: 'checking',
        hostLabel: extractHostLabel(voiceConfig.localBaseUrl),
        voices: state.localTtsHealth.voices,
        error: null,
      },
    });

    const result = await autoConnectAndWakeTtsServer(voiceConfig.localBaseUrl, options);
    const nextHealth: LocalTtsHealthState = result.ok
      ? {
          status: 'connected',
          hostLabel: extractHostLabel(result.activeBaseUrl),
          voices: result.voices,
          error: null,
        }
      : {
          status: 'disconnected',
          hostLabel: extractHostLabel(result.activeBaseUrl),
          voices: [],
          error: result.error ?? 'Chưa kết nối được máy chủ giọng đọc AI.',
        };

    if (token === ttsHealthToken) {
      if (result.ok && result.activeBaseUrl !== voiceConfig.localBaseUrl) {
        const syncedVoiceConfig: VoiceConfigContract = {
          ...voiceConfig,
          providerMode: 'local-free',
          localBaseUrl: result.activeBaseUrl,
        };
        saveTtsSettings(syncedVoiceConfig);
        commitInputs({ config: { ...state.config, voiceConfig: syncedVoiceConfig } });
      }
      setState({ localTtsHealth: nextHealth });
    }
    return nextHealth;
  },

  resetTtsToDefaultEndpoint(): void {
    const resolved = resolveDefaultTtsEndpoint();
    batchStudioActions.updateVoiceConfig({
      providerMode: resolved.providerMode,
      localBaseUrl: resolved.baseUrl,
    });
    void batchStudioActions.autoWakeTtsServer();
  },

  async previewTtsVoice(options?: {
    fetchImpl?: typeof fetch;
    storageOverride?: Storage | null;
  }): Promise<ActionResult> {
    if (state.ttsPreviewing) {
      return { ok: false, message: 'Đang tổng hợp đoạn nghe thử giọng đọc…' };
    }
    const voiceConfig = { ...DEFAULT_VOICE_CONFIG, ...state.config.voiceConfig };
    setState({ ttsPreviewing: true, ttsPreviewError: null });
    try {
      const sampleText = 'Xin chào! Đây là giọng đọc AI thử nghiệm cho video ngắn của bạn.';
      const result = await synthesizeSpeechWithTtsAdapter({
        input: sampleText,
        model: voiceConfig.ttsModel,
        voice: voiceConfig.voice,
        speed: voiceConfig.speechRate,
        providerMode: voiceConfig.providerMode,
        localBaseUrl: voiceConfig.localBaseUrl,
        cloudBaseUrl: voiceConfig.cloudBaseUrl,
        provider:
          voiceConfig.providerMode === 'byok-cloud'
            ? { baseUrl: voiceConfig.cloudBaseUrl, apiKey: state.ai.provider.apiKey }
            : undefined,
        storageOverride: options?.storageOverride,
        fetchImpl: options?.fetchImpl,
        fallbackMode: 'never',
      });
      const decodable = ensureDecodableAudioBuffer(result.audioData, result.mimeType);
      if (typeof Audio !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([decodable.audioData], { type: decodable.mimeType });
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        const cleanup = () => URL.revokeObjectURL(url);
        audio.addEventListener('ended', cleanup, { once: true });
        audio.addEventListener('error', cleanup, { once: true });
        await audio.play().catch((playErr: unknown) => {
          cleanup();
          throw new Error(
            `Đã tải được âm thanh TTS (${decodable.mimeType}) nhưng trình duyệt chặn phát tự động: ${errorMessage(playErr)}`,
          );
        });
      }
      return {
        ok: true,
        message: `Đang phát thử giọng "${voiceConfig.voice}" (${result.audioDurationSec.toFixed(1)}s · ${decodable.mimeType}).`,
      };
    } catch (err) {
      const msg = errorMessage(err);
      setState({ ttsPreviewError: msg });
      return { ok: false, message: msg };
    } finally {
      setState({ ttsPreviewing: false });
    }
  },

  updateBgmConfig(patch: Partial<BgmConfigContract>): void {
    const bgmConfig: BgmConfigContract = {
      ...DEFAULT_BGM_CONFIG,
      ...state.config.bgmConfig,
      ...patch,
    };
    commitInputs({ config: { ...state.config, bgmConfig } });
  },

  async loadBgmFile(file: File): Promise<ActionResult> {
    if (!isSupportedBgmFile({ name: file.name, type: file.type })) {
      const msg = 'Chỉ hỗ trợ file nhạc nền định dạng .mp3 hoặc .wav.';
      setState({ bgm: { ...state.bgm, error: msg } });
      return { ok: false, message: msg };
    }
    if (file.size === 0) {
      const msg = 'File nhạc nền đang bị rỗng.';
      setState({ bgm: { ...state.bgm, error: msg } });
      return { ok: false, message: msg };
    }
    await storage.saveBgmBlob(file, file.name);
    setState({
      bgm: {
        blob: file,
        fileName: file.name,
        sizeBytes: file.size,
        error: null,
      },
    });
    batchStudioActions.updateBgmConfig({ enabled: true, fileName: file.name });
    return { ok: true, message: `Đã nạp nhạc nền "${file.name}".` };
  },

  async clearBgmFile(): Promise<void> {
    await storage.clearBgmBlob();
    setState({
      bgm: { blob: null, fileName: null, sizeBytes: 0, error: null },
    });
    batchStudioActions.updateBgmConfig({ enabled: false, fileName: null });
  },

  updateScript(slotIndex: number, patch: VideoScriptPatch): void {
    const scripts = state.scripts.map((slot) =>
      slot.slotIndex === slotIndex
        ? {
            ...slot,
            ...patch,
            slotIndex: slot.slotIndex,
            overlay: { ...slot.overlay, ...patch.overlay },
          }
        : slot,
    );
    commitInputs({ scripts });
  },

  // ── 1-Click Product-to-Batch Factory (TASK-022) ───────────────────────────

  updateProductBrief(patch: Partial<ProductBriefContract>): void {
    const nextBrief: ProductBriefContract = {
      ...state.productBrief,
      ...patch,
      uspList: patch.uspList
        ? ([patch.uspList[0] ?? '', patch.uspList[1] ?? '', patch.uspList[2] ?? ''] as [
            string,
            string,
            string,
          ])
        : ([...state.productBrief.uspList] as [string, string, string]),
      selectedAngles: patch.selectedAngles
        ? [...patch.selectedAngles]
        : [...state.productBrief.selectedAngles],
    };
    setState({ productBrief: nextBrief });
    schedulePersist();
  },

  fillSampleProductBrief(): ActionResult {
    const sample = getSampleProductBrief();
    setState({ productBrief: sample });
    schedulePersist();
    return {
      ok: true,
      message: `Đã điền nhanh bộ mẫu "${sample.productName}" (3 USP chuẩn bán hàng).`,
    };
  },

  updateScriptVoiceOverride(scriptId: string, voice?: TtsVoice): void {
    const parsedIndex = Number.parseInt(String(scriptId).replace(/^slot-/iu, ''), 10);
    if (!Number.isInteger(parsedIndex) || parsedIndex < 0) return;
    const scripts = state.scripts.map((slot) => {
      if (slot.slotIndex !== parsedIndex) return slot;
      const next: VideoScriptItem = { ...slot, overlay: { ...slot.overlay } };
      if (voice) {
        next.voiceOverride = voice;
      } else {
        delete next.voiceOverride;
      }
      return next;
    });
    commitInputs({ scripts });
  },

  async generateBatchFromProductBrief(
    options: { useByokLlm?: boolean; targetDurationSec?: number } = {},
  ): Promise<ActionResult> {
    if (engine.isRunning) {
      return { ok: false, message: 'Không thể sinh kịch bản khi hàng đợi đang chạy.' };
    }
    const validated = validateProductBrief(state.productBrief);
    if (!validated.ok) {
      return {
        ok: false,
        message: validated.issues.map((issue) => issue.message).join(' · '),
        issues: validated.issues,
      };
    }

    const brief = validated.value;
    const count = state.config.videoCount;
    const targetDurationSec =
      options.targetDurationSec ??
      (state.config.clipDurationSec >= 10 ? state.config.clipDurationSec : 30);
    const baseVoice = state.config.voiceConfig?.voice ?? DEFAULT_VOICE_CONFIG.voice;

    let generatedScripts: VideoScriptItem[];
    let note = '';

    if (options.useByokLlm) {
      setState({ factoryGenerating: true });
      try {
        const res = await enrichBatchScriptsWithByokLlm(brief, {
          count,
          targetDurationSec,
          seed: state.config.seed,
          baseVoice,
          provider: state.ai.provider,
          aspectRatio: state.config.aspectRatio,
          source: state.source.asset,
        });
        generatedScripts = res.scripts;
        note = res.usedByokLlm
          ? ' (tối ưu bằng BYOK LLM)'
          : res.fallbackReason
            ? ` (dùng bộ cục bộ: ${res.fallbackReason})`
            : '';
      } finally {
        setState({ factoryGenerating: false });
      }
    } else {
      generatedScripts = buildProductBatchScripts(brief, {
        count,
        targetDurationSec,
        seed: state.config.seed,
        baseVoice,
      });
    }

    const nextConfig: BatchConfigContract = {
      ...state.config,
      videoCount: generatedScripts.length,
      clipDurationSec: targetDurationSec,
    };

    commitInputs({
      config: nextConfig,
      scripts: generatedScripts,
    });
    setState({ planOverrides: {} });

    // Rebuild unique edit plans immediately if source MP4 is already loaded.
    if (state.source.asset) {
      batchStudioActions.previewEditPlans();
    }

    const voiceNote = brief.autoRotateVoices ? ' · đã tự xoay vòng giọng Nam/Nữ' : '';
    return {
      ok: true,
      message: `Đã sinh ${generatedScripts.length} kịch bản đa góc (${targetDurationSec}s)${voiceNote}${note}.`,
    };
  },

  async oneClickProduceBatch(
    options: { useByokLlm?: boolean; targetDurationSec?: number } = {},
  ): Promise<ActionResult> {
    if (engine.isRunning) {
      return { ok: false, message: 'Hàng đợi đang chạy.' };
    }
    if (!state.validation.sourceReady || !state.source.file) {
      return {
        ok: false,
        message:
          'Chưa nạp video nguồn! Hãy kéo thả ít nhất 1 file .MP4 (hoặc bấm "Dùng video MP4 mẫu") ở Mục 1 trước khi bấm 1-Click.',
      };
    }
    const generated = await batchStudioActions.generateBatchFromProductBrief(options);
    if (!generated.ok) {
      return generated;
    }
    return await batchStudioActions.startBatch();
  },

  previewEditPlans(): VideoEditPlanContract[] {
    if (!state.source.asset || state.scripts.length === 0) return [];
    const poolAssets = state.source.pool.map((item) => item.asset);
    const basePlans = buildUniqueEditPlans({
      sourceDurationSec: state.source.asset.durationSec,
      scripts: state.scripts,
      seed: state.config.seed,
      sourceAnalysis: state.source.analysis,
      sourceAssets: poolAssets.length > 0 ? poolAssets : undefined,
      sourceAnalyses:
        Object.keys(state.source.analysesById).length > 0 ? state.source.analysesById : undefined,
      multiSourceStrategy: state.config.multiSourceStrategy,
      colorGradePreset: state.config.colorGradePreset,
      enableSpeedRamp: state.config.enableSpeedRamp,
    });
    return basePlans.map((plan, index) => {
      const override = state.planOverrides[index];
      const script = state.scripts[index];
      if (!override || !script) return plan;
      const overrideDuration = override.shots.reduce((sum, s) => sum + s.durationSec, 0);
      if (Math.abs(overrideDuration - script.targetDurationSec) > 0.001) return plan;
      return override;
    });
  },

  reshuffleVideoPlan(slotIndex: number): ActionResult {
    if (!state.source.asset) {
      return { ok: false, message: 'Hãy nạp video MP4 nguồn trước khi đổi tổ hợp cảnh.' };
    }
    const script = state.scripts[slotIndex];
    if (!script) {
      return { ok: false, message: `Không tìm thấy video #${slotIndex + 1}.` };
    }
    const currentPlans = batchStudioActions.previewEditPlans();
    const poolAssets = state.source.pool.map((item) => item.asset);
    reshuffleNonce += 1;
    const nextSeed = state.config.seed + reshuffleNonce * 97 + slotIndex * 31;
    const reshuffled = reshuffleSingleVideoPlan(
      state.source.asset,
      state.source.analysis,
      script,
      currentPlans,
      nextSeed,
      {
        colorGradePreset: state.config.colorGradePreset,
        enableSpeedRamp: state.config.enableSpeedRamp,
        sourceAssets: poolAssets.length > 0 ? poolAssets : undefined,
        sourceAnalyses:
          Object.keys(state.source.analysesById).length > 0 ? state.source.analysesById : undefined,
        multiSourceStrategy: state.config.multiSourceStrategy,
      },
    );
    setState({
      planOverrides: {
        ...state.planOverrides,
        [slotIndex]: reshuffled,
      },
      manifest: null,
    });
    return {
      ok: true,
      message: `Đã đổi tổ hợp cảnh mới cho Video #${slotIndex + 1} (${reshuffled.shots.length} cảnh).`,
    };
  },

  applyOverlayToAll(overlay: OverlayStyle): void {
    commitInputs({
      scripts: state.scripts.map((slot) => ({ ...slot, overlay: { ...overlay } })),
    });
  },

  applySubtitleSettingsToAll(patch: Partial<OverlayStyle>): void {
    commitInputs({
      scripts: state.scripts.map((slot) => ({
        ...slot,
        overlay: {
          ...DEFAULT_OVERLAY_STYLE,
          ...slot.overlay,
          ...patch,
          position: 'bottom',
          subtitlePosition: 'bottom',
        },
      })),
    });
  },

  loadFixtureScripts(): ActionResult {
    const fixtureScripts = cloneScripts(FIXTURE_VIDEO_SCRIPTS);
    commitInputs({
      scripts: fixtureScripts,
      config: { ...state.config, videoCount: fixtureScripts.length },
    });
    return {
      ok: true,
      message: `Đã nạp ${fixtureScripts.length} kịch bản mẫu chuẩn.`,
    };
  },

  resetScripts(): void {
    commitInputs({
      scripts: Array.from({ length: state.config.videoCount }, (_, index) =>
        createEmptyVideoScriptItem(index),
      ),
    });
  },

  importScriptsJson(text: string): ActionResult {
    const parsed = parseScriptsImport(text, null, state.source.asset);
    if (!parsed.ok) {
      return {
        ok: false,
        message: 'Dữ liệu JSON kịch bản không đạt DATA-CONTRACT.',
        issues: parsed.issues,
      };
    }
    const count = parsed.value.length;
    if (count < LIMITS.minVideoCount || count > LIMITS.maxVideoCount) {
      return {
        ok: false,
        message: `Số kịch bản phải từ ${LIMITS.minVideoCount} đến ${LIMITS.maxVideoCount}.`,
      };
    }
    commitInputs({
      scripts: parsed.value,
      config: { ...state.config, videoCount: count },
    });
    return {
      ok: true,
      message: `Đã nhập thành công ${count} kịch bản.`,
      issues: parsed.warnings,
    };
  },

  importScriptsCsv(csvText: string): ActionResult {
    const parsed = parseScriptsCsv(csvText, null, state.source.asset);
    if (!parsed.ok) {
      return {
        ok: false,
        message: 'File CSV kịch bản không đạt chuẩn DATA-CONTRACT.',
        issues: parsed.issues,
      };
    }
    const count = parsed.value.length;
    if (count < LIMITS.minVideoCount || count > LIMITS.maxVideoCount) {
      return {
        ok: false,
        message: `Số kịch bản trong CSV phải từ ${LIMITS.minVideoCount} đến ${LIMITS.maxVideoCount}.`,
      };
    }
    commitInputs({
      scripts: parsed.value,
      config: { ...state.config, videoCount: count },
    });
    return {
      ok: true,
      message: `Đã import thành công ${count} kịch bản từ CSV.`,
      issues: parsed.warnings,
    };
  },

  downloadSampleScriptsCsv(): ActionResult {
    const csv = createSampleScriptsCsv();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    downloadBlob(blob, 'sample-scripts-template.csv');
    return { ok: true, message: 'Đã tải xuống file sample-scripts-template.csv' };
  },

  exportScriptsJson(): string {
    return JSON.stringify({ contractVersion: CONTRACT_VERSION, scripts: state.scripts }, null, 2);
  },

  sampleScriptsJson(): string {
    return FIXTURE_SCRIPTS_IMPORT_JSON;
  },

  // ── AI Script & Hook Generator (BYOK — sessionStorage only) ───────────────

  updateAiProvider(patch: Partial<AiProviderConfig>): void {
    const provider: AiProviderConfig = { ...state.ai.provider, ...patch };
    saveAiProviderConfig(provider);
    setState({ ai: { ...state.ai, provider, error: null } });
  },

  clearAiKey(): ActionResult {
    clearAiProviderConfig();
    const provider: AiProviderConfig = { ...state.ai.provider, apiKey: '' };
    setState({ ai: { ...state.ai, provider, error: null } });
    return { ok: true, message: 'Đã xóa API Key khỏi phiên trình duyệt (sessionStorage).' };
  },

  cancelAiGeneration(): void {
    if (aiAbortController) {
      aiAbortController.abort();
      aiAbortController = null;
    }
    if (state.ai.generating) {
      setState({ ai: { ...state.ai, generating: false } });
    }
  },

  async generateScriptsWithAi(options: {
    brief: AiScriptBrief;
    mode: AiApplyMode;
  }): Promise<ActionResult> {
    if (engine.isRunning) {
      return { ok: false, message: 'Không thể tạo kịch bản khi hàng đợi đang chạy.' };
    }
    if (state.ai.generating) {
      return { ok: false, message: 'Đang có yêu cầu tạo kịch bản AI đang chạy.' };
    }

    const isSlotEmpty = (slot: VideoScriptItem) =>
      slot.hook.trim() === '' && slot.body.trim() === '' && slot.caption.trim() === '';

    const emptyIndices = state.scripts
      .map((slot, idx) => (isSlotEmpty(slot) ? idx : -1))
      .filter((idx) => idx >= 0);

    if (options.mode === 'fill-empty' && emptyIndices.length === 0) {
      const msg =
        'Không còn slot trống nào để điền — hãy chọn "Ghi đè toàn bộ slot" hoặc tăng số lượng video.';
      setState({ ai: { ...state.ai, error: msg } });
      return { ok: false, message: msg };
    }

    const targetCount =
      options.mode === 'fill-empty'
        ? Math.min(options.brief.count, emptyIndices.length)
        : options.brief.count;

    const controller = new AbortController();
    aiAbortController = controller;
    setState({ ai: { ...state.ai, generating: true, error: null } });

    try {
      const generated = await generateScriptsWithAiAdapter({
        provider: state.ai.provider,
        brief: { ...options.brief, count: targetCount },
        config: state.config,
        source: state.source.asset,
        signal: controller.signal,
      });

      if (options.mode === 'overwrite') {
        commitInputs({
          scripts: generated.scripts,
          config: { ...state.config, videoCount: generated.scripts.length },
        });
        setState({ ai: { ...state.ai, generating: false, error: null } });
        return {
          ok: true,
          message: `Đã tạo ${generated.scripts.length} biến thể kịch bản bằng ${generated.model}.`,
          issues: generated.warnings,
        };
      }

      const merged = cloneScripts(state.scripts);
      generated.scripts.forEach((slot, idx) => {
        const targetIdx = emptyIndices[idx];
        if (targetIdx !== undefined) {
          merged[targetIdx] = { ...slot, slotIndex: targetIdx };
        }
      });

      const mergedValidation = validateVideoScriptList(
        merged,
        { videoCount: merged.length, clipDurationSec: state.config.clipDurationSec },
        state.source.asset,
      );

      if (!mergedValidation.ok) {
        const msg = 'Dữ liệu sau khi ghép slot chưa đạt DATA-CONTRACT.';
        setState({ ai: { ...state.ai, generating: false, error: msg } });
        return { ok: false, message: msg, issues: mergedValidation.issues };
      }

      commitInputs({ scripts: mergedValidation.value });
      setState({ ai: { ...state.ai, generating: false, error: null } });
      return {
        ok: true,
        message: `Đã điền ${generated.scripts.length} slot trống bằng ${generated.model}.`,
        issues: mergedValidation.warnings,
      };
    } catch (err) {
      if (err instanceof ScriptGeneratorError && err.code === 'aborted') {
        setState({ ai: { ...state.ai, generating: false, error: null } });
        return { ok: false, message: err.message };
      }
      const msg = errorMessage(err);
      const issues = err instanceof ScriptGeneratorError ? err.issues : undefined;
      setState({ ai: { ...state.ai, generating: false, error: msg } });
      return { ok: false, message: msg, issues };
    } finally {
      if (aiAbortController === controller) {
        aiAbortController = null;
      }
    }
  },

  // ── DATA-CONTRACT Gate & Batch Queue ──────────────────────────────────────

  prepareManifest(): ValidationResult<ValidatedBatchManifest> {
    if (!state.source.asset) {
      return {
        ok: false,
        issues: [
          {
            path: 'source',
            code: 'required',
            message: 'Chưa có video MP4 hợp lệ để lập kế hoạch dựng.',
            severity: 'error',
          },
        ],
      };
    }
    const scripts = state.scripts.map((script) => ({
      ...script,
      contentText:
        script.contentText.trim() ||
        [script.hook, script.body, script.caption].filter(Boolean).join(' ').trim(),
    }));
    const poolAssets = state.source.pool.map((item) => item.asset);
    const hasAnalyses = Object.keys(state.source.analysesById).length > 0;
    const basePlans = buildUniqueEditPlans({
      sourceDurationSec: state.source.asset.durationSec,
      scripts,
      seed: state.config.seed,
      sourceAnalysis: state.source.analysis,
      sourceAssets: poolAssets.length > 0 ? poolAssets : undefined,
      sourceAnalyses: hasAnalyses ? state.source.analysesById : undefined,
      multiSourceStrategy: state.config.multiSourceStrategy,
      colorGradePreset: state.config.colorGradePreset,
      enableSpeedRamp: state.config.enableSpeedRamp,
    });
    const editPlans = basePlans.map((plan, index) => {
      const override = state.planOverrides[index];
      const script = scripts[index];
      if (!override || !script) return plan;
      const overrideDuration = override.shots.reduce((sum, s) => sum + s.durationSec, 0);
      if (Math.abs(overrideDuration - script.targetDurationSec) > 0.001) return plan;
      return override;
    });
    const raw: BatchManifestContract = {
      contractVersion: CONTRACT_VERSION,
      id: `batch_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
      source: state.source.asset,
      ...(poolAssets.length > 0 ? { sourceAssets: poolAssets } : {}),
      ...(hasAnalyses ? { sourceAnalyses: state.source.analysesById } : {}),
      config: state.config,
      scripts,
      editPlans,
    };
    const result = validateBatchManifest(raw);
    setState({ manifest: result.ok ? result.value : null });
    return result;
  },

  async startBatch(): Promise<ActionResult> {
    if (engine.isRunning) return { ok: false, message: 'Hàng đợi đang chạy.' };
    if (!state.validation.sourceReady || !state.source.file) {
      return { ok: false, message: 'Vui lòng nạp video suộc gốc trước khi chạy batch.' };
    }
    const prepared = batchStudioActions.prepareManifest();
    if (!prepared.ok) {
      return {
        ok: false,
        message: 'Dữ liệu chưa đạt chuẩn DATA-CONTRACT — không thể đưa vào hàng đợi.',
        issues: prepared.issues,
      };
    }
    try {
      const sourceBlobsById: Record<string, Blob> = {};
      for (const item of state.source.pool) {
        if (item.file) sourceBlobsById[item.asset.id] = item.file;
      }
      if (state.source.asset && state.source.file && !sourceBlobsById[state.source.asset.id]) {
        sourceBlobsById[state.source.asset.id] = state.source.file;
      }
      engine.load(prepared.value, state.source.file, {
        sourceBlobsById,
        bgmSource: state.bgm.blob,
        logoSource: state.logo.blob,
        sourceAnalysis: state.source.analysis,
        sourceAnalyses:
          Object.keys(state.source.analysesById).length > 0 ? state.source.analysesById : undefined,
      });
      setState({ step: 'run' });
      return await executeQueue(prepared.value);
    } catch (err) {
      return { ok: false, message: errorMessage(err) };
    }
  },

  cancelBatch(): void {
    engine.cancel();
  },

  async retryUnfinished(): Promise<ActionResult> {
    const manifest = state.manifest;
    if (!manifest || engine.isRunning) {
      return { ok: false, message: 'Không có batch sẵn sàng để chạy lại.' };
    }
    const count = engine.requeueUnfinished();
    if (count === 0) {
      return { ok: false, message: 'Không có job lỗi hoặc đã huỷ để chạy lại.' };
    }
    return executeQueue(manifest);
  },

  async retryJob(jobId: string): Promise<ActionResult> {
    const manifest = state.manifest;
    if (!manifest || engine.isRunning) {
      return { ok: false, message: 'Không thể chạy lại job lúc này.' };
    }
    if (!engine.requeueJob(jobId)) {
      return { ok: false, message: 'Job này không ở trạng thái lỗi hoặc huỷ.' };
    }
    return executeQueue(manifest);
  },

  async selectAdapter(adapterId: string): Promise<ActionResult> {
    if (engine.isRunning) return { ok: false, message: 'Không thể đổi adapter khi đang chạy.' };
    if (!registry.has(adapterId)) {
      return { ok: false, message: `Render adapter "${adapterId}" không tồn tại.` };
    }
    unsubscribeEngine();
    const adapter = registry.get(adapterId);
    engine = new BatchQueueEngine(adapter, { maxAttempts: 2 });
    unsubscribeEngine = engine.subscribe((queue) => setState({ queue }));
    const nextConfig: BatchConfigContract = {
      ...state.config,
      voiceConfig: {
        ...DEFAULT_VOICE_CONFIG,
        ...state.config.voiceConfig,
        enabled: state.config.voiceConfig?.enabled ?? false,
      },
    };
    setState({
      adapterId,
      config: nextConfig,
      validation: computeValidation(state.source, nextConfig, state.scripts),
      manifest: null,
      queue: engine.getSnapshot(),
      adapterAvailable: await adapter.isAvailable(),
    });
    schedulePersist();
    return { ok: true, message: `Đã chuyển sang ${adapter.capabilities.label}.` };
  },

  // ── Downloads, Preview, Manifest Export & History ─────────────────────────

  async getOutputBlob(jobId: string): Promise<Blob | null> {
    return engine.getOutput(jobId) ?? (await storage.getOutputBlob(jobId));
  },

  async downloadOutput(jobId: string, fileName: string): Promise<ActionResult> {
    const blob = await batchStudioActions.getOutputBlob(jobId);
    if (!blob) {
      return {
        ok: false,
        message: 'Không tìm thấy file video (có thể đã bị dọn khỏi bộ nhớ trình duyệt).',
      };
    }
    downloadBlob(blob, fileName);
    return { ok: true, message: `Đang tải xuống ${fileName}` };
  },

  async downloadAllOutputs(): Promise<ActionResult> {
    const completed = state.queue.jobs.filter((job) => job.status === 'completed' && job.output);
    for (const job of completed) {
      const blob = await batchStudioActions.getOutputBlob(job.id);
      if (blob && job.output) {
        downloadBlob(blob, job.output.fileName);
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }
    return {
      ok: completed.length > 0,
      message:
        completed.length > 0
          ? `Đã gửi ${completed.length} video tới trình tải xuống.`
          : 'Chưa có video hoàn tất nào để tải.',
    };
  },

  async downloadCurrentBatchZip(): Promise<ActionResult> {
    if (state.zipExporting) {
      return { ok: false, message: 'Đang đóng gói file ZIP…' };
    }
    const completed = state.queue.jobs.filter((job) => job.status === 'completed' && job.output);
    if (completed.length === 0) {
      return { ok: false, message: 'Chưa có video hoàn tất nào để đóng gói ZIP.' };
    }
    setState({ zipExporting: true });
    try {
      const files: Array<{ fileName: string; blob: Blob }> = [];
      for (const job of completed) {
        const blob = await batchStudioActions.getOutputBlob(job.id);
        if (blob && job.output) {
          files.push({ fileName: job.output.fileName, blob });
        }
      }
      if (files.length === 0) {
        return { ok: false, message: 'Không tìm thấy dữ liệu video trong bộ nhớ trình duyệt.' };
      }
      const manifestPayload = state.manifest ?? {
        contractVersion: CONTRACT_VERSION,
        exportedAt: new Date().toISOString(),
        source: state.source.asset ?? state.source.pendingReselect,
        config: state.config,
        scripts: state.scripts,
      };
      const zip = await buildBatchZipBlob({
        manifestJson: JSON.stringify(manifestPayload, null, 2),
        files,
      });
      downloadBlob(zip.blob, zip.fileName);
      return {
        ok: true,
        message: `Đã tải gói ${zip.fileName} (${zip.fileCount} video + batch-manifest.json).`,
      };
    } catch (err) {
      return { ok: false, message: `Lỗi đóng gói ZIP: ${errorMessage(err)}` };
    } finally {
      setState({ zipExporting: false });
    }
  },

  async downloadHistoryEntryZip(entry: ExportHistoryEntry): Promise<ActionResult> {
    if (state.zipExporting) {
      return { ok: false, message: 'Đang đóng gói file ZIP…' };
    }
    const completed = entry.jobs.filter((job) => job.status === 'completed' && job.output);
    if (completed.length === 0) {
      return { ok: false, message: 'Lô lịch sử này không có video hoàn tất để đóng gói.' };
    }
    setState({ zipExporting: true });
    try {
      const files: Array<{ fileName: string; blob: Blob }> = [];
      for (const job of completed) {
        const blob = await batchStudioActions.getOutputBlob(job.id);
        if (blob && job.output) {
          files.push({ fileName: job.output.fileName, blob });
        }
      }
      if (files.length === 0) {
        return {
          ok: false,
          message: 'Video của lô này không còn trong bộ nhớ trình duyệt (IndexedDB).',
        };
      }
      const manifestJson = JSON.stringify(
        {
          contractVersion: entry.contractVersion,
          exportedAt: new Date().toISOString(),
          batchId: entry.batchId,
          createdAt: entry.createdAt,
          finishedAt: entry.finishedAt,
          sourceFileName: entry.sourceFileName,
          adapterId: entry.adapterId,
          config: entry.config,
          summary: entry.summary,
          jobs: entry.jobs,
        },
        null,
        2,
      );
      const zip = await buildBatchZipBlob({ manifestJson, files });
      downloadBlob(zip.blob, zip.fileName);
      return {
        ok: true,
        message: `Đã tải gói ${zip.fileName} (${zip.fileCount} video + batch-manifest.json).`,
      };
    } catch (err) {
      return { ok: false, message: `Lỗi đóng gói ZIP: ${errorMessage(err)}` };
    } finally {
      setState({ zipExporting: false });
    }
  },

  /** Exports `batch-manifest.json` for a history entry or for the current validated/draft batch. */
  exportBatchManifestJson(entry?: ExportHistoryEntry): ActionResult {
    const payload = entry
      ? {
          contractVersion: entry.contractVersion,
          exportedAt: new Date().toISOString(),
          batchId: entry.batchId,
          createdAt: entry.createdAt,
          finishedAt: entry.finishedAt,
          sourceFileName: entry.sourceFileName,
          adapterId: entry.adapterId,
          config: entry.config,
          summary: entry.summary,
          jobs: entry.jobs,
        }
      : state.manifest
        ? state.manifest
        : {
            contractVersion: CONTRACT_VERSION,
            exportedAt: new Date().toISOString(),
            status: 'draft',
            source: state.source.asset ?? state.source.pendingReselect,
            config: state.config,
            scripts: state.scripts,
          };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const fileName = entry ? `batch-manifest-${entry.batchId}.json` : 'batch-manifest.json';
    downloadBlob(blob, fileName);
    return { ok: true, message: `Đã xuất ${fileName}` };
  },

  async refreshHistory(): Promise<void> {
    setState({ history: { ...state.history, loading: true, error: null } });
    try {
      const [entries, estimate] = await Promise.all([storage.listHistory(), storage.estimate()]);
      setState({ history: { entries, estimate, loading: false, error: null } });
    } catch (err) {
      setState({ history: { ...state.history, loading: false, error: errorMessage(err) } });
    }
  },

  async deleteHistoryEntry(historyId: string): Promise<ActionResult> {
    await storage.deleteHistory(historyId);
    await batchStudioActions.refreshHistory();
    return { ok: true, message: 'Đã xoá mục lịch sử.' };
  },

  async clearHistory(): Promise<ActionResult> {
    await storage.clearHistory();
    await batchStudioActions.refreshHistory();
    return { ok: true, message: 'Đã xoá toàn bộ lịch sử phiên.' };
  },

  resetSession(): void {
    engine.reset();
    batchStudioActions.cancelAiGeneration();
    sourceToken++;
    revokeSourcePreview(state.source);
    storage.clearDraft();
    if (persistTimer) clearTimeout(persistTimer);
    const fresh = createInitialState(false);
    setState({
      ...fresh,
      history: state.history,
      ai: state.ai,
      adapterAvailable: state.adapterAvailable,
    });
  },
};

export type BatchStudioActions = typeof batchStudioActions;
