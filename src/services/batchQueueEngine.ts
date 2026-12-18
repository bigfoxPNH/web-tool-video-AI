/**
 * BatchQueueEngine — framework-agnostic batch production queue.
 *
 *  - Accepts ONLY a `ValidatedBatchManifest` (enforced via `assertValidatedManifest`).
 *  - Deterministically plans `TimeSegment` slices for every `VideoScriptItem`.
 *  - Creates and tracks `RenderJobContract[]` with live progress updates,
 *    bounded concurrency, automatic retry with abortable backoff, cooperative
 *    cancellation (`AbortSignal`), and retry for failed/cancelled jobs.
 */
import {
  buildOutputFileName,
  isAbortError,
  RenderAbortedError,
  RenderAdapterError,
  type VideoRenderAdapter,
} from '../adapters/videoRenderAdapter';
import type {
  BatchManifestContract,
  BatchRunSummary,
  QueueSnapshot,
  RenderJobContract,
  SourceAnalysisContract,
  TimeSegment,
  ValidatedBatchManifest,
} from '../domain/contracts';
import { assertValidatedManifest } from '../domain/validators';
import { acquireScreenWakeLock } from './wakeLockService';

// ─── Pure Segment Planning ────────────────────────────────────────────────────

/** Deterministic PRNG (mulberry32) so `random-seeded` plans are reproducible. */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

export function planSegments(
  manifest: Pick<BatchManifestContract, 'source' | 'config' | 'scripts'>,
): TimeSegment[] {
  const { durationSec } = manifest.source;
  const { clipDurationSec: clip, videoCount, segmentStrategy, seed } = manifest.config;
  const effectiveClip = Math.min(clip, durationSec);
  const maxStart = Math.max(0, durationSec - effectiveClip);
  const random = createSeededRandom(seed);

  return Array.from({ length: videoCount }, (_, index) => {
    // Always consume one PRNG step per slot so overriding one slot doesn't shift others.
    const draw = random();
    const manualStart = manifest.scripts[index]?.startOffsetSec ?? null;
    let start: number;

    if (manualStart !== null) {
      start = Math.min(Math.max(0, manualStart), maxStart);
    } else if (segmentStrategy === 'sequential') {
      start = Math.min((index * effectiveClip) % durationSec, maxStart);
    } else if (segmentStrategy === 'evenly-spaced') {
      start = videoCount === 1 ? 0 : (maxStart * index) / (videoCount - 1);
    } else {
      start = draw * maxStart;
    }

    start = round3(start);
    return { startSec: start, endSec: round3(start + effectiveClip) };
  });
}

// ─── Queue Engine ─────────────────────────────────────────────────────────────

export const DEFAULT_INTER_JOB_COOLDOWN_MS = 300;

function resolveDefaultInterJobCooldownMs(): number {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 0;
  if (/jsdom|happy-dom|node\.js|vitest/i.test(navigator.userAgent)) return 0;
  return DEFAULT_INTER_JOB_COOLDOWN_MS;
}

export interface QueueEngineOptions {
  /** Desired concurrent jobs; enforced strictly sequential (`1`) to prevent parallel MediaRecorders. */
  concurrency?: number;
  /** Total attempts per job (1 = no automatic retry). */
  maxAttempts?: number;
  /** Base backoff delay (ms) between retries, scaled by attempt index. */
  retryDelayMs?: number;
  /**
   * Cooldown delay (ms) between consecutive jobs so the browser releases GPU/decoder
   * resources cleanly before starting the next video (defaults to `300ms` in browsers, `0` in tests).
   */
  interJobCooldownMs?: number;
  now?: () => Date;
  createId?: () => string;
}

export type QueueListener = (snapshot: QueueSnapshot) => void;

const IDLE_SNAPSHOT: QueueSnapshot = Object.freeze({ batchId: null, status: 'idle', jobs: [] });

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new RenderAbortedError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RenderAbortedError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class BatchQueueEngine {
  private readonly adapter: VideoRenderAdapter;
  private readonly opts: Required<QueueEngineOptions>;
  private readonly listeners = new Set<QueueListener>();
  private readonly outputs = new Map<string, Blob>();
  private snapshot: QueueSnapshot = IDLE_SNAPSHOT;
  private manifest: ValidatedBatchManifest | null = null;
  private source: Blob | null = null;
  private sourceBlobsById: Readonly<Record<string, Blob>> | undefined = undefined;
  private bgmSource: Blob | null = null;
  private logoSource: Blob | null = null;
  private sourceAnalysis: SourceAnalysisContract | null = null;
  private sourceAnalyses: Readonly<Record<string, SourceAnalysisContract>> | undefined = undefined;
  private controller: AbortController | null = null;

  constructor(adapter: VideoRenderAdapter, options: QueueEngineOptions = {}) {
    this.adapter = adapter;
    this.opts = {
      // Strictly sequential (1 video at a time) so two MediaRecorders never compete for GPU/decoders.
      concurrency: 1,
      maxAttempts: options.maxAttempts ?? 2,
      retryDelayMs: options.retryDelayMs ?? 500,
      interJobCooldownMs: Math.max(
        0,
        options.interJobCooldownMs ?? resolveDefaultInterJobCooldownMs(),
      ),
      now: options.now ?? (() => new Date()),
      createId: options.createId ?? (() => crypto.randomUUID()),
    };
  }

  // ── Observable state ───────────────────────────────────────────────────────

  getSnapshot = (): QueueSnapshot => this.snapshot;

  subscribe = (listener: QueueListener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getOutput(jobId: string): Blob | undefined {
    return this.outputs.get(jobId);
  }

  getOutputs(): ReadonlyMap<string, Blob> {
    return this.outputs;
  }

  get isRunning(): boolean {
    return this.snapshot.status === 'running';
  }

  // ── Lifecycle commands ─────────────────────────────────────────────────────

  /** Loads a validated manifest and plans `RenderJobContract[]`. Rejects unvalidated manifests. */
  load(
    manifest: ValidatedBatchManifest,
    source: Blob,
    options: {
      sourceBlobsById?: Readonly<Record<string, Blob>>;
      bgmSource?: Blob | null;
      logoSource?: Blob | null;
      sourceAnalysis?: SourceAnalysisContract | null;
      sourceAnalyses?: Readonly<Record<string, SourceAnalysisContract>>;
    } = {},
  ): QueueSnapshot {
    assertValidatedManifest(manifest);
    if (this.isRunning) {
      throw new Error('Hàng đợi đang chạy — hãy huỷ trước khi nạp batch mới.');
    }
    if (!(source instanceof Blob) || source.size === 0) {
      throw new Error('Thiếu dữ liệu Blob video nguồn để render.');
    }

    this.manifest = manifest;
    this.source = source;
    this.sourceBlobsById = options.sourceBlobsById;
    this.bgmSource = options.bgmSource ?? null;
    this.logoSource = options.logoSource ?? null;
    this.sourceAnalysis = options.sourceAnalysis ?? null;
    this.sourceAnalyses = options.sourceAnalyses;
    this.outputs.clear();

    const segments = planSegments(manifest);
    const jobs: RenderJobContract[] = manifest.scripts.map((slot, index) => ({
      id: this.opts.createId(),
      batchId: manifest.id,
      slotIndex: slot.slotIndex,
      title: slot.title,
      segment: manifest.editPlans?.[index]?.shots[0]
        ? {
            startSec: manifest.editPlans[index]!.shots[0]!.sourceStartSec,
            endSec: manifest.editPlans[index]!.shots[0]!.sourceEndSec,
          }
        : (segments[index] as TimeSegment),
      status: 'queued',
      progress: 0,
      attempts: 0,
      error: null,
      output: null,
      startedAt: null,
      finishedAt: null,
    }));

    this.emit({ batchId: manifest.id, status: 'idle', jobs });
    return this.snapshot;
  }

  /** Executes all `queued` jobs and returns a `BatchRunSummary`. */
  async run(): Promise<BatchRunSummary> {
    const manifest = this.manifest;
    const source = this.source;
    if (!manifest || !source || !this.snapshot.batchId) {
      throw new Error('Chưa nạp batch nào vào hàng đợi.');
    }
    if (this.isRunning) {
      throw new Error('Hàng đợi đang chạy.');
    }

    const controller = new AbortController();
    this.controller = controller;
    const startedAt = this.opts.now().toISOString();
    this.emit({ ...this.snapshot, status: 'running' });

    const wakeLock = await acquireScreenWakeLock();
    try {
      const pendingIds = this.snapshot.jobs.filter((j) => j.status === 'queued').map((j) => j.id);

      // Strictly sequential loop: 1 video at a time + GPU/decoder cooldown between jobs (TASK-025).
      for (let idx = 0; idx < pendingIds.length; idx += 1) {
        if (controller.signal.aborted) break;
        const jobId = pendingIds[idx]!;
        await this.processJob(jobId, manifest, source, controller.signal);

        const hasNextJob = idx < pendingIds.length - 1;
        if (hasNextJob && !controller.signal.aborted && this.opts.interJobCooldownMs > 0) {
          try {
            await abortableDelay(this.opts.interJobCooldownMs, controller.signal);
          } catch {
            break;
          }
        }
      }
    } finally {
      await wakeLock.release();
    }

    const cancelled = controller.signal.aborted;
    if (cancelled) {
      const cancelledAt = this.opts.now().toISOString();
      this.updateJobs((job) =>
        job.status === 'queued' || job.status === 'rendering'
          ? { ...job, status: 'cancelled', finishedAt: cancelledAt }
          : job,
      );
    }

    this.controller = null;
    const finalStatus = cancelled ? 'cancelled' : 'completed';
    this.emit({ ...this.snapshot, status: finalStatus });

    const countByStatus = (status: RenderJobContract['status']) =>
      this.snapshot.jobs.filter((job) => job.status === status).length;

    return {
      batchId: manifest.id,
      status: finalStatus,
      total: this.snapshot.jobs.length,
      completed: countByStatus('completed'),
      failed: countByStatus('failed'),
      cancelled: countByStatus('cancelled'),
      startedAt,
      finishedAt: this.opts.now().toISOString(),
    };
  }

  /** Cooperatively cancels the active run via `AbortSignal`. */
  cancel(): void {
    this.controller?.abort();
  }

  /** Moves all `failed` and `cancelled` jobs back to `queued` so `run()` can retry them. */
  requeueUnfinished(): number {
    if (this.isRunning) return 0;
    let requeued = 0;
    this.updateJobs((job) => {
      if (job.status !== 'failed' && job.status !== 'cancelled') return job;
      requeued++;
      return {
        ...job,
        status: 'queued',
        progress: 0,
        attempts: 0,
        error: null,
        startedAt: null,
        finishedAt: null,
      };
    });
    if (requeued > 0) {
      this.emit({ ...this.snapshot, status: 'idle' });
    }
    return requeued;
  }

  /** Moves a single `failed` or `cancelled` job back to `queued`. Returns true if requeued. */
  requeueJob(jobId: string): boolean {
    if (this.isRunning) return false;
    let found = false;
    this.updateJobs((job) => {
      if (job.id !== jobId || (job.status !== 'failed' && job.status !== 'cancelled')) {
        return job;
      }
      found = true;
      return {
        ...job,
        status: 'queued',
        progress: 0,
        attempts: 0,
        error: null,
        startedAt: null,
        finishedAt: null,
      };
    });
    if (found) {
      this.emit({ ...this.snapshot, status: 'idle' });
    }
    return found;
  }

  reset(): void {
    this.cancel();
    this.manifest = null;
    this.source = null;
    this.sourceBlobsById = undefined;
    this.bgmSource = null;
    this.logoSource = null;
    this.sourceAnalysis = null;
    this.sourceAnalyses = undefined;
    this.outputs.clear();
    this.emit(IDLE_SNAPSHOT);
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private async processJob(
    jobId: string,
    manifest: ValidatedBatchManifest,
    source: Blob,
    signal: AbortSignal,
  ): Promise<void> {
    const initialJob = this.snapshot.jobs.find((j) => j.id === jobId);
    const slot = initialJob ? manifest.scripts[initialJob.slotIndex] : undefined;
    if (!initialJob || !slot) return;

    const firstStartedAt = initialJob.startedAt ?? this.opts.now().toISOString();

    for (let attempt = 1; attempt <= this.opts.maxAttempts; attempt++) {
      if (signal.aborted) return;

      this.patchJob(jobId, {
        status: 'rendering',
        attempts: attempt,
        progress: 0,
        error: null,
        errorMessage: null,
        startedAt: firstStartedAt,
      });

      let lastReportedProgress = 0;

      try {
        const result = await this.adapter.render({
          jobId,
          manifest,
          slot,
          segment: initialJob.segment,
          editPlan: manifest.editPlans?.[slot.slotIndex],
          source,
          sourceBlobsById: this.sourceBlobsById,
          bgmSource: this.bgmSource,
          logoSource: this.logoSource,
          sourceAnalysis: this.sourceAnalysis,
          sourceAnalyses: this.sourceAnalyses,
          signal,
          onProgress: (ratio, stageLabel) => {
            const clamped = Math.min(1, Math.max(0, ratio));
            if (clamped - lastReportedProgress >= 0.01 || clamped === 1) {
              lastReportedProgress = clamped;
              this.patchJob(jobId, {
                progress: clamped,
                ...(stageLabel ? { stageLabel } : {}),
              });
            }
          },
        });

        if (signal.aborted) throw new RenderAbortedError();
        if (!(result.blob instanceof Blob) || result.blob.size === 0) {
          throw new RenderAdapterError('Render adapter trả về Blob rỗng.');
        }

        this.outputs.set(jobId, result.blob);
        this.patchJob(jobId, {
          status: 'completed',
          progress: 1,
          error: null,
          errorMessage: null,
          stageLabel: 'Hoàn tất',
          finishedAt: this.opts.now().toISOString(),
          output: {
            fileName: buildOutputFileName(manifest, slot, result.mimeType),
            mimeType: result.mimeType,
            sizeBytes: result.blob.size,
            durationSec: result.durationSec,
            width: result.width,
            height: result.height,
          },
        });
        return;
      } catch (err) {
        if (signal.aborted || isAbortError(err)) {
          this.patchJob(jobId, {
            status: 'cancelled',
            finishedAt: this.opts.now().toISOString(),
          });
          return;
        }

        const retryable = !(err instanceof RenderAdapterError) || err.retryable;
        const message = err instanceof Error ? err.message : String(err);

        if (!retryable || attempt >= this.opts.maxAttempts) {
          this.patchJob(jobId, {
            status: 'failed',
            error: message,
            errorMessage: message,
            finishedAt: this.opts.now().toISOString(),
          });
          return;
        }

        this.patchJob(jobId, {
          error: `Lần thử ${attempt} thất bại: ${message} — đang thử lại…`,
          errorMessage: `Lần thử ${attempt} thất bại: ${message} — đang thử lại…`,
        });

        try {
          await abortableDelay(this.opts.retryDelayMs * attempt, signal);
        } catch {
          this.patchJob(jobId, {
            status: 'cancelled',
            finishedAt: this.opts.now().toISOString(),
          });
          return;
        }
      }
    }
  }

  private patchJob(jobId: string, patch: Partial<RenderJobContract>): void {
    this.updateJobs((job) => (job.id === jobId ? { ...job, ...patch } : job));
  }

  private updateJobs(mapper: (job: RenderJobContract) => RenderJobContract): void {
    this.emit({ ...this.snapshot, jobs: this.snapshot.jobs.map(mapper) });
  }

  private emit(next: QueueSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}
