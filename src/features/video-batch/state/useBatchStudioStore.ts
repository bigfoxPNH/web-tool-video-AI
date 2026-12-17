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
  createAdapterRegistry,
  type AdapterCapabilities,
} from '../../../adapters/videoRenderAdapter';
import {
  CONTRACT_VERSION,
  DEFAULT_BATCH_CONFIG,
  DEFAULT_BGM_CONFIG,
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_VOICE_CONFIG,
  LIMITS,
  createEmptyVideoScriptItem,
  type BatchConfigContract,
  type BatchManifestContract,
  type BatchRunSummary,
  type BgmConfigContract,
  type ExportHistoryEntry,
  type OverlayStyle,
  type QueueSnapshot,
  type SourceAnalysisContract,
  type SourceAssetContract,
  type ValidatedBatchManifest,
  type ValidationIssue,
  type ValidationResult,
  type VideoEditPlanContract,
  type VideoScriptItem,
  type VoiceConfigContract,
} from '../../../domain/contracts';
import { createSampleScriptsCsv, parseScriptsCsv } from '../../../domain/csvScriptParser';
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
  validateSourceAssetContract,
  validateVideoScriptList,
} from '../../../domain/validators';
import { isSupportedBgmFile } from '../../../services/audioMasteringService';
import { BatchQueueEngine } from '../../../services/batchQueueEngine';
import { captureThumbnail, inspectSourceFile } from '../../../services/mediaInspector';
import { buildUniqueEditPlans } from '../../../services/smartEditPlanner';
import {
  SourceAnalysisAbortedError,
  analyzeSourceVideo,
} from '../../../services/sourceVideoAnalyzer';
import {
  createStorageService,
  downloadBlob,
  type StorageEstimate,
} from '../../../services/storageService';

// ─── State Types ──────────────────────────────────────────────────────────────

export type StudioStep = 'source' | 'scripts' | 'run' | 'history';

export interface SourceState {
  status: 'empty' | 'inspecting' | 'generating' | 'ready' | 'error';
  file: File | null;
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

export interface BatchStudioState {
  step: StudioStep;
  source: SourceState;
  bgm: BgmAssetState;
  config: BatchConfigContract;
  scripts: VideoScriptItem[];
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
registry.register(BROWSER_CANVAS_ADAPTER_ID, () => new BrowserCanvasAdapter());
registry.register(AI_VOICE_CANVAS_ADAPTER_ID, () => new AiVoiceCanvasAdapter());

let engine = new BatchQueueEngine(registry.get(PRO_EDITOR_CANVAS_ADAPTER_ID), { maxAttempts: 2 });
let unsubscribeEngine = engine.subscribe((queue) => setState({ queue }));
let sourceToken = 0;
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
});

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// ─── Store Core ───────────────────────────────────────────────────────────────

function createInitialState(restoreDraft: boolean): BatchStudioState {
  const draft = restoreDraft ? storage.loadDraft() : null;
  const rawConfig: BatchConfigContract = draft?.config ?? { ...DEFAULT_BATCH_CONFIG };
  const config: BatchConfigContract = {
    ...DEFAULT_BATCH_CONFIG,
    ...rawConfig,
    colorGradePreset: rawConfig.colorGradePreset ?? DEFAULT_BATCH_CONFIG.colorGradePreset,
    enableSpeedRamp: rawConfig.enableSpeedRamp ?? DEFAULT_BATCH_CONFIG.enableSpeedRamp,
    voiceConfig: { ...DEFAULT_VOICE_CONFIG, ...rawConfig.voiceConfig },
    bgmConfig: { ...DEFAULT_BGM_CONFIG, ...rawConfig.bgmConfig },
  };
  const scripts = resizeScripts(draft ? cloneScripts(draft.scripts) : [], config.videoCount);
  const source = emptySource(draft?.sourceAsset ?? null);

  return {
    step: 'source',
    source,
    bgm: {
      blob: null,
      fileName: config.bgmConfig?.fileName ?? null,
      sizeBytes: 0,
      error: null,
    },
    config,
    scripts,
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
    storage.saveDraft({
      sourceAsset: state.source.asset ?? state.source.pendingReselect,
      config: state.config,
      scripts: state.scripts,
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
  if (source.previewUrl) URL.revokeObjectURL(source.previewUrl);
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
  setState({ lastSummary: null });
  const summary = await engine.run();
  setState({ lastSummary: summary });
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

  // ── Source Asset ──────────────────────────────────────────────────────────

  async loadSourceFile(file: File): Promise<ActionResult> {
    if (!file.name.toLowerCase().endsWith('.mp4') || file.type.toLowerCase() !== 'video/mp4') {
      return {
        ok: false,
        message: 'Chỉ chấp nhận video suộc gốc định dạng .mp4 với MIME type video/mp4.',
        issues: [
          {
            path: 'source',
            code: 'format',
            message: 'Vui lòng chọn file có đuôi .mp4 và MIME type video/mp4.',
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
    const previous = state.source;
    revokeSourcePreview(previous);

    commitInputs({
      source: { ...emptySource(previous.pendingReselect), status: 'inspecting', file },
    });

    try {
      const rawMeta = await inspectSourceFile(file);
      const thumbnailUrl = await captureThumbnail(file, Math.min(1, rawMeta.durationSec / 2));
      if (token !== sourceToken) return { ok: false, message: 'Đã chuyển sang chọn file khác.' };

      const validated = validateSourceAssetContract(rawMeta);
      const isSameAsDraft = previous.pendingReselect?.id === rawMeta.id;

      commitInputs({
        source: {
          status: validated.ok ? 'ready' : 'error',
          file,
          asset: validated.ok ? validated.value : (rawMeta as SourceAssetContract),
          previewUrl: URL.createObjectURL(file),
          thumbnailUrl,
          progress: 1,
          error: validated.ok ? null : 'Video suộc gốc chưa đạt DATA-CONTRACT.',
          pendingReselect: null,
          analysisStatus: validated.ok ? 'analyzing' : 'idle',
          analysisProgress: 0,
          analysisStage: validated.ok ? 'Đang quét chuyển cảnh & chất lượng suộc gốc…' : null,
          analysis: null,
        },
      });

      if (!validated.ok) {
        return {
          ok: false,
          message: 'Video suộc gốc không đạt yêu cầu DATA-CONTRACT.',
          issues: validated.issues,
        };
      }

      // Launch deep source analysis asynchronously with AbortSignal cancellation.
      const controller = new AbortController();
      analysisAbortController = controller;
      let lastBucket = -1;
      void analyzeSourceVideo({
        sourceId: validated.value.id,
        file,
        durationSec: validated.value.durationSec,
        signal: controller.signal,
        onAnalyzeProgress: (ratio, stageLabel) => {
          if (token !== sourceToken) return;
          const bucket = Math.floor(ratio * 50);
          if (bucket !== lastBucket || ratio >= 1) {
            lastBucket = bucket;
            setState({
              source: {
                ...state.source,
                analysisStatus: 'analyzing',
                analysisProgress: ratio,
                analysisStage: stageLabel ?? state.source.analysisStage,
              },
            });
          }
        },
      })
        .then((analysis) => {
          if (token !== sourceToken) return;
          setState({
            source: {
              ...state.source,
              analysisStatus: 'ready',
              analysisProgress: 1,
              analysisStage: 'Hoàn tất phân tích suộc gốc',
              analysis,
            },
          });
        })
        .catch((err: unknown) => {
          if (token !== sourceToken || err instanceof SourceAnalysisAbortedError) return;
          setState({
            source: {
              ...state.source,
              analysisStatus: 'error',
              analysisProgress: 0,
              analysisStage: errorMessage(err),
              analysis: null,
            },
          });
        })
        .finally(() => {
          if (analysisAbortController === controller) {
            analysisAbortController = null;
          }
        });

      return {
        ok: true,
        message: isSameAsDraft
          ? `Đã khôi phục phiên với video "${validated.value.fileName}".`
          : `Đã nạp video nguồn "${validated.value.fileName}".`,
      };
    } catch (err) {
      if (token !== sourceToken) return { ok: false, message: 'Đã chuyển sang chọn file khác.' };
      commitInputs({
        source: {
          ...emptySource(previous.pendingReselect),
          status: 'error',
          error: errorMessage(err),
        },
      });
      return { ok: false, message: errorMessage(err) };
    }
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
      return await batchStudioActions.loadSourceFile(file);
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
    commitInputs({ source: emptySource() });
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
    };
    commitInputs({ config, scripts: resizeScripts(state.scripts, config.videoCount) });
  },

  updateVoiceConfig(patch: Partial<VoiceConfigContract>): void {
    const voiceConfig: VoiceConfigContract = {
      ...DEFAULT_VOICE_CONFIG,
      ...state.config.voiceConfig,
      ...patch,
    };
    commitInputs({ config: { ...state.config, voiceConfig } });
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

  previewEditPlans(): VideoEditPlanContract[] {
    if (!state.source.asset || state.scripts.length === 0) return [];
    return buildUniqueEditPlans({
      sourceDurationSec: state.source.asset.durationSec,
      scripts: state.scripts,
      seed: state.config.seed,
      sourceAnalysis: state.source.analysis,
      colorGradePreset: state.config.colorGradePreset,
      enableSpeedRamp: state.config.enableSpeedRamp,
    });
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
    const editPlans = buildUniqueEditPlans({
      sourceDurationSec: state.source.asset.durationSec,
      scripts,
      seed: state.config.seed,
      sourceAnalysis: state.source.analysis,
      colorGradePreset: state.config.colorGradePreset,
      enableSpeedRamp: state.config.enableSpeedRamp,
    });
    const raw: BatchManifestContract = {
      contractVersion: CONTRACT_VERSION,
      id: `batch_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
      source: state.source.asset,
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
      engine.load(prepared.value, state.source.file, {
        bgmSource: state.bgm.blob,
        sourceAnalysis: state.source.analysis,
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
