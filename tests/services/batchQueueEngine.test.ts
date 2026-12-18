import { describe, expect, it } from 'vitest';

import {
  BROWSER_CANVAS_ADAPTER_ID,
  BrowserCanvasAdapter,
  generateSyntheticSourceVideo,
} from '../../src/adapters/browserCanvasAdapter';
import {
  RenderAbortedError,
  RenderAdapterError,
  buildOutputFileName,
  buildOverlayTimeline,
  createAdapterRegistry,
  type RenderRequest,
  type RenderResult,
  type VideoRenderAdapter,
} from '../../src/adapters/videoRenderAdapter';
import {
  CONTRACT_VERSION,
  type ExportHistoryEntry,
  type ValidatedBatchManifest,
} from '../../src/domain/contracts';
import {
  FIXTURE_BATCH_CONFIG,
  FIXTURE_SOURCE_ASSET,
  FIXTURE_SYNTHETIC_SOURCE,
  FIXTURE_VIDEO_SCRIPTS,
  createFixtureManifest,
} from '../../src/domain/fixtures';
import {
  ContractViolationError,
  validateBatchManifest,
  validateRenderJobContract,
} from '../../src/domain/validators';
import {
  BatchQueueEngine,
  DEFAULT_INTER_JOB_COOLDOWN_MS,
  planSegments,
} from '../../src/services/batchQueueEngine';
import { inferMimeType } from '../../src/services/mediaInspector';
import {
  DRAFT_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
  createStorageService,
} from '../../src/services/storageService';

function getValidatedFixtureManifest(): ValidatedBatchManifest {
  const result = validateBatchManifest(createFixtureManifest());
  if (!result.ok) {
    throw new Error(`Fixture manifest must be valid: ${JSON.stringify(result.issues)}`);
  }
  return result.value;
}

function createFakeLocalStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function createStubAdapter(
  handler: (req: RenderRequest) => Promise<RenderResult>,
  maxConcurrency = 1,
): VideoRenderAdapter {
  return {
    capabilities: {
      id: 'stub-adapter',
      label: 'Stub Adapter',
      kind: 'browser',
      supportedFormats: ['webm'],
      supportsTts: false,
      supportsAudioPassthrough: false,
      maxConcurrency,
    },
    isAvailable: async () => true,
    render: handler,
  };
}

describe('planSegments', () => {
  it('plans evenly-spaced segments and honors manual startOffsetSec override', () => {
    const manifest = createFixtureManifest({
      config: { ...FIXTURE_BATCH_CONFIG, segmentStrategy: 'evenly-spaced' },
    });
    // Fixture source is 18s, clip is 6s, videoCount is 3, slot[1].startOffsetSec = 6
    const segments = planSegments(manifest);
    expect(segments).toEqual([
      { startSec: 0, endSec: 6 },
      { startSec: 6, endSec: 12 },
      { startSec: 12, endSec: 18 },
    ]);
  });

  it('plans deterministic reproducible random-seeded segments', () => {
    const manifest = createFixtureManifest({
      config: { ...FIXTURE_BATCH_CONFIG, segmentStrategy: 'random-seeded', seed: 1337 },
      scripts: FIXTURE_VIDEO_SCRIPTS.map((s) => ({ ...s, startOffsetSec: null })),
    });
    const first = planSegments(manifest);
    const second = planSegments(manifest);
    expect(first).toEqual(second);
    for (const seg of first) {
      expect(seg.startSec).toBeGreaterThanOrEqual(0);
      expect(seg.endSec).toBeLessThanOrEqual(FIXTURE_SOURCE_ASSET.durationSec);
      expect(seg.endSec - seg.startSec).toBeCloseTo(FIXTURE_BATCH_CONFIG.clipDurationSec, 3);
    }
  });
});

describe('BrowserCanvasAdapter fallback & videoRenderAdapter helpers', () => {
  it('renders a valid non-empty Blob in jsdom/Node test fallback mode and reports progress', async () => {
    const manifest = getValidatedFixtureManifest();
    const adapter = new BrowserCanvasAdapter();
    expect(await adapter.isAvailable()).toBe(true);

    const source = await generateSyntheticSourceVideo(FIXTURE_SYNTHETIC_SOURCE);
    expect(source.size).toBeGreaterThan(0);

    const progressMarks: number[] = [];
    const controller = new AbortController();
    const result = await adapter.render({
      jobId: 'job_test_1',
      manifest,
      slot: manifest.scripts[0]!,
      segment: { startSec: 0, endSec: 6 },
      source,
      signal: controller.signal,
      onProgress: (ratio) => progressMarks.push(ratio),
    });

    expect(result.blob.size).toBeGreaterThan(0);
    expect(result.mimeType).toBe('video/webm');
    expect(result.width).toBe(720);
    expect(result.height).toBe(1280);
    expect(result.durationSec).toBe(6);
    expect(progressMarks[progressMarks.length - 1]).toBe(1);
  });

  it('builds timed Hook / Subtitle / Caption cues and filesystem-safe filenames', () => {
    const manifest = getValidatedFixtureManifest();
    const slot = manifest.scripts[0]!;
    const cues = buildOverlayTimeline(slot, 6);
    expect(cues.some((c) => c.kind === 'hook')).toBe(true);
    expect(cues.some((c) => c.kind === 'subtitle')).toBe(true);
    expect(cues.some((c) => c.kind === 'caption')).toBe(true);

    const fileName = buildOutputFileName(manifest, slot, 'video/webm');
    expect(fileName).toBe('fixture-synthetic-source_01_meo-tiet-kiem-thoi-gian-buoi-sang.webm');

    const registry = createAdapterRegistry();
    registry.register(BROWSER_CANVAS_ADAPTER_ID, () => new BrowserCanvasAdapter());
    expect(registry.has(BROWSER_CANVAS_ADAPTER_ID)).toBe(true);
    expect(registry.list()).toHaveLength(1);
  });
});

describe('BatchQueueEngine', () => {
  it('blocks unvalidated manifests at runtime', () => {
    const engine = new BatchQueueEngine(new BrowserCanvasAdapter());
    const forged = createFixtureManifest() as unknown as ValidatedBatchManifest;
    const source = new Blob(['demo'], { type: 'video/webm' });

    expect(() => engine.load(forged, source)).toThrow(ContractViolationError);
  });

  it('runs all jobs to completion using BrowserCanvasAdapter fallback and produces valid RenderJobContracts', async () => {
    const manifest = getValidatedFixtureManifest();
    const source = new Blob(['synthetic-video-bytes'], { type: 'video/webm' });
    const engine = new BatchQueueEngine(new BrowserCanvasAdapter(), { retryDelayMs: 5 });

    const statuses: string[] = [];
    const unsubscribe = engine.subscribe((snap) => statuses.push(snap.status));

    engine.load(manifest, source);
    const summary = await engine.run();
    unsubscribe();

    expect(summary.status).toBe('completed');
    expect(summary.completed).toBe(3);
    expect(summary.failed).toBe(0);
    expect(statuses).toContain('running');
    expect(statuses[statuses.length - 1]).toBe('completed');

    const snapshot = engine.getSnapshot();
    for (const job of snapshot.jobs) {
      const check = validateRenderJobContract(job, manifest.source);
      expect(check.ok).toBe(true);
      expect(engine.getOutput(job.id)?.size).toBeGreaterThan(0);
    }
  });

  it('retries transient errors automatically and lets callers retry failed jobs individually', async () => {
    const manifest = getValidatedFixtureManifest();
    const source = new Blob(['video'], { type: 'video/webm' });
    let slot0Calls = 0;
    let failSlot1 = true;

    const adapter = createStubAdapter(async (req) => {
      if (req.slot.slotIndex === 0) {
        slot0Calls++;
        if (slot0Calls === 1) {
          throw new RenderAdapterError('Lỗi tạm thời');
        }
      }
      if (req.slot.slotIndex === 1 && failSlot1) {
        throw new RenderAdapterError('Lỗi cố định ở lần 1', { retryable: false });
      }
      req.onProgress(1);
      return {
        blob: new Blob(['ok'], { type: 'video/webm' }),
        mimeType: 'video/webm',
        durationSec: 6,
        width: 720,
        height: 1280,
      };
    });

    const engine = new BatchQueueEngine(adapter, { maxAttempts: 2, retryDelayMs: 5 });
    engine.load(manifest, source);
    const firstRun = await engine.run();

    expect(firstRun.completed).toBe(2);
    expect(firstRun.failed).toBe(1);
    expect(slot0Calls).toBe(2);

    const failedJob = engine.getSnapshot().jobs.find((j) => j.status === 'failed');
    expect(failedJob).toBeDefined();

    // Retry only that failed job after fixing the cause
    failSlot1 = false;
    expect(engine.requeueJob(failedJob!.id)).toBe(true);
    const secondRun = await engine.run();

    expect(secondRun.status).toBe('completed');
    expect(secondRun.completed).toBe(3);
    expect(secondRun.failed).toBe(0);
  });

  it('cancels an in-flight batch cooperatively and requeues unfinished jobs', async () => {
    const manifest = getValidatedFixtureManifest();
    const source = new Blob(['video'], { type: 'video/webm' });
    let startedCount = 0;

    const adapter = createStubAdapter(async (req) => {
      startedCount++;
      if (startedCount === 1) {
        req.onProgress(1);
        return {
          blob: new Blob(['done'], { type: 'video/webm' }),
          mimeType: 'video/webm',
          durationSec: 6,
          width: 720,
          height: 1280,
        };
      }
      // Block until aborted
      return await new Promise<RenderResult>((_, reject) => {
        req.signal.addEventListener('abort', () => reject(new RenderAbortedError()), {
          once: true,
        });
      });
    });

    const engine = new BatchQueueEngine(adapter, { maxAttempts: 1, retryDelayMs: 5 });
    engine.load(manifest, source);

    const runPromise = engine.run();
    await new Promise((resolve) => setTimeout(resolve, 15));
    engine.cancel();

    const cancelledRun = await runPromise;
    expect(cancelledRun.status).toBe('cancelled');
    expect(cancelledRun.completed).toBe(1);
    expect(cancelledRun.cancelled).toBe(2);

    const requeued = engine.requeueUnfinished();
    expect(requeued).toBe(2);
    expect(engine.getSnapshot().status).toBe('idle');
  });

  it('enforces strictly sequential execution (never overlapping jobs) and honors interJobCooldownMs (TASK-025)', async () => {
    expect(DEFAULT_INTER_JOB_COOLDOWN_MS).toBe(300);

    const manifest = getValidatedFixtureManifest();
    const source = new Blob(['video'], { type: 'video/mp4' });
    let activeRenders = 0;
    let maxConcurrentObserved = 0;
    const timeline: Array<{ slot: number; startedAt: number; finishedAt: number }> = [];

    const adapter = createStubAdapter(async (req) => {
      activeRenders += 1;
      maxConcurrentObserved = Math.max(maxConcurrentObserved, activeRenders);
      const startedAt = performance.now();
      await new Promise((resolve) => setTimeout(resolve, 10));
      const finishedAt = performance.now();
      activeRenders -= 1;
      timeline.push({ slot: req.slot.slotIndex, startedAt, finishedAt });
      req.onProgress(1);
      return {
        blob: new Blob(['ok'], { type: 'video/webm' }),
        mimeType: 'video/webm',
        durationSec: 6,
        width: 720,
        height: 1280,
      };
    }, 4);

    // Even when caller requests concurrency=4 and adapter advertises maxConcurrency=4,
    // BatchQueueEngine enforces strictly 1 job at a time + interJobCooldownMs between jobs.
    const cooldownMs = 35;
    const engine = new BatchQueueEngine(adapter, {
      concurrency: 4,
      maxAttempts: 1,
      interJobCooldownMs: cooldownMs,
    });
    engine.load(manifest, source);
    const summary = await engine.run();

    expect(summary.status).toBe('completed');
    expect(summary.completed).toBe(3);
    expect(maxConcurrentObserved).toBe(1);
    expect(timeline).toHaveLength(3);

    // Verify strict non-overlap and cooldown gap between job 0->1 and job 1->2.
    expect(timeline[1]!.startedAt - timeline[0]!.finishedAt).toBeGreaterThanOrEqual(
      cooldownMs - 10,
    );
    expect(timeline[2]!.startedAt - timeline[1]!.finishedAt).toBeGreaterThanOrEqual(
      cooldownMs - 10,
    );
  });
});

describe('storageService & mediaInspector helpers', () => {
  it('persists session drafts and export history in localStorage and retrieves output blobs', async () => {
    const fakeLocal = createFakeLocalStorage();
    const storage = createStorageService({
      localStorage: fakeLocal,
      indexedDB: null,
      now: () => new Date('2026-01-01T10:00:00.000Z'),
    });

    storage.saveDraft({
      sourceAsset: FIXTURE_SOURCE_ASSET,
      config: FIXTURE_BATCH_CONFIG,
      scripts: [...FIXTURE_VIDEO_SCRIPTS],
    });
    expect(fakeLocal.getItem(DRAFT_STORAGE_KEY)).not.toBeNull();
    const loadedDraft = storage.loadDraft();
    expect(loadedDraft?.sourceAsset?.id).toBe(FIXTURE_SOURCE_ASSET.id);
    expect(loadedDraft?.scripts).toHaveLength(3);

    const historyEntry: ExportHistoryEntry = {
      id: 'batch_hist_1',
      batchId: 'batch_hist_1',
      contractVersion: CONTRACT_VERSION,
      createdAt: '2026-01-01T10:01:00.000Z',
      finishedAt: '2026-01-01T10:01:20.000Z',
      sourceFileName: FIXTURE_SOURCE_ASSET.fileName,
      adapterId: BROWSER_CANVAS_ADAPTER_ID,
      config: FIXTURE_BATCH_CONFIG,
      summary: { status: 'completed', total: 1, completed: 1, failed: 0, cancelled: 0 },
      jobs: [
        {
          id: 'job_hist_1',
          slotIndex: 0,
          title: 'Video #1',
          status: 'completed',
          error: null,
          output: {
            fileName: 'video_01.webm',
            mimeType: 'video/webm',
            sizeBytes: 16,
            durationSec: 6,
            width: 720,
            height: 1280,
          },
        },
      ],
    };

    const outputBlob = new Blob(['rendered-output'], { type: 'video/webm' });
    await storage.saveHistory(historyEntry, new Map([['job_hist_1', outputBlob]]));

    expect(fakeLocal.getItem(HISTORY_STORAGE_KEY)).not.toBeNull();
    const list = await storage.listHistory();
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe('batch_hist_1');

    const storedBlob = await storage.getOutputBlob('job_hist_1');
    expect(storedBlob?.size).toBe(outputBlob.size);

    await storage.deleteHistory('batch_hist_1');
    expect(await storage.listHistory()).toHaveLength(0);
    expect(await storage.getOutputBlob('job_hist_1')).toBeNull();

    await storage.saveHistory(historyEntry, new Map([['job_hist_1', outputBlob]]));
    await storage.clearHistory();
    expect(await storage.listHistory()).toHaveLength(0);

    // Corrupt localStorage JSON does not crash draft or history loaders
    fakeLocal.setItem(DRAFT_STORAGE_KEY, '{broken-json');
    fakeLocal.setItem(HISTORY_STORAGE_KEY, '{broken-json');
    expect(storage.loadDraft()).toBeNull();
    expect(await storage.listHistory()).toEqual([]);

    storage.clearDraft();
    expect(storage.loadDraft()).toBeNull();

    // Pure in-memory fallback when neither localStorage nor IndexedDB exists
    const memoryOnly = createStorageService({ localStorage: null, indexedDB: null });
    memoryOnly.saveDraft({
      sourceAsset: null,
      config: FIXTURE_BATCH_CONFIG,
      scripts: [...FIXTURE_VIDEO_SCRIPTS],
    });
    expect(memoryOnly.loadDraft()?.config.videoCount).toBe(FIXTURE_BATCH_CONFIG.videoCount);
  });

  it('infers video MIME types from extension when file.type is empty', () => {
    expect(inferMimeType({ name: 'clip.mkv', type: '' })).toBe('video/x-matroska');
    expect(inferMimeType({ name: 'clip.mov', type: '' })).toBe('video/quicktime');
    expect(inferMimeType({ name: 'clip.mp4', type: 'video/mp4' })).toBe('video/mp4');
  });
});
