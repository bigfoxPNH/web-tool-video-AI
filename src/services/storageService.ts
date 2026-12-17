/**
 * Local-First Persistence Service. Nothing ever leaves the browser.
 *
 * Storage split:
 *  - `localStorage`: SessionDraft (`DRAFT_STORAGE_KEY`) + ExportHistoryEntry[] (`HISTORY_STORAGE_KEY`)
 *    so both current work and session history survive page reloads cleanly even without IndexedDB.
 *  - `IndexedDB` (optional, with automatic in-memory fallback): rendered output `Blob`s
 *    so large video binaries never hit the ~5 MB `localStorage` quota.
 */
import { CONTRACT_VERSION, type ExportHistoryEntry, type SessionDraft } from '../domain/contracts';
import { isRecord, parseSessionDraft } from '../domain/validators';

const CONTRACT_MAJOR = CONTRACT_VERSION.split('.')[0] ?? '1';
export const DRAFT_STORAGE_KEY = `ai-video-batch-studio:draft:v${CONTRACT_MAJOR}`;
export const HISTORY_STORAGE_KEY = `ai-video-batch-studio:history:v${CONTRACT_MAJOR}`;

const MAX_HISTORY_ENTRIES = 50;
const DB_NAME = 'ai-video-batch-studio';
const DB_VERSION = 1;
const STORE_OUTPUTS = 'outputs';
const SESSION_BGM_KEY = '__session_bgm__';
const SESSION_LOGO_KEY = '__session_brand_logo__';
const SESSION_BGM_HISTORY_ID = '__session_assets__';
const SOURCE_BLOB_KEY_PREFIX = '__source_pool__:';
const SOURCE_BLOB_HISTORY_ID = '__source_pool__';

interface StoredOutputRecord {
  jobId: string;
  historyId: string;
  fileName: string;
  blob: Blob;
}

export interface StorageEstimate {
  usageBytes: number;
  quotaBytes: number;
}

export interface StorageService {
  loadDraft(): SessionDraft | null;
  saveDraft(draft: Omit<SessionDraft, 'contractVersion' | 'savedAt'>): void;
  clearDraft(): void;
  listHistory(): Promise<ExportHistoryEntry[]>;
  saveHistory(entry: ExportHistoryEntry, outputs?: ReadonlyMap<string, Blob>): Promise<void>;
  getOutputBlob(jobId: string): Promise<Blob | null>;
  deleteHistory(historyId: string): Promise<void>;
  clearHistory(): Promise<void>;
  saveBgmBlob(blob: Blob, fileName: string): Promise<void>;
  getBgmBlob(): Promise<{ blob: Blob; fileName: string } | null>;
  clearBgmBlob(): Promise<void>;
  saveLogoBlob(blob: Blob, fileName: string): Promise<void>;
  getLogoBlob(): Promise<{ blob: Blob; fileName: string } | null>;
  clearLogoBlob(): Promise<void>;
  saveSourceBlobById(sourceAssetId: string, blob: Blob, fileName: string): Promise<void>;
  getSourceBlobById(sourceAssetId: string): Promise<Blob | null>;
  deleteSourceBlobById(sourceAssetId: string): Promise<void>;
  clearAllSourceBlobs(): Promise<void>;
  estimate(): Promise<StorageEstimate | null>;
}

export interface StorageDeps {
  localStorage?: Storage | null;
  indexedDB?: IDBFactory | null;
  now?: () => Date;
}

// ─── IndexedDB Helpers (for heavy video Blobs only) ───────────────────────────

const awaitRequest = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const awaitTransaction = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });

function openOutputsDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_OUTPUTS)) {
        db.createObjectStore(STORE_OUTPUTS, { keyPath: 'jobId' }).createIndex(
          'historyId',
          'historyId',
        );
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('IndexedDB bị chặn bởi một tab khác đang mở.'));
  });
}

function isHistoryEntry(value: unknown): value is ExportHistoryEntry {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.batchId === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.sourceFileName === 'string' &&
    isRecord(value.config) &&
    isRecord(value.summary) &&
    Array.isArray(value.jobs)
  );
}

// ─── Factory ──────────────────────────────────────────────────────────────────

export function createStorageService(deps: StorageDeps = {}): StorageService {
  const local =
    deps.localStorage !== undefined
      ? deps.localStorage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  const idb =
    deps.indexedDB !== undefined
      ? deps.indexedDB
      : typeof indexedDB !== 'undefined'
        ? indexedDB
        : null;
  const now = deps.now ?? (() => new Date());

  // In-memory fallbacks for environments without Web Storage / IndexedDB
  let memoryDraft: string | null = null;
  let memoryHistoryJson: string | null = null;
  const memoryOutputs = new Map<string, StoredOutputRecord>();

  let dbPromise: Promise<IDBDatabase> | null = null;
  const getOutputsDb = (): Promise<IDBDatabase> | null => {
    if (!idb) return null;
    dbPromise ??= openOutputsDatabase(idb).catch((err: unknown) => {
      dbPromise = null;
      throw err;
    });
    return dbPromise;
  };

  const readHistoryFromLocal = (): ExportHistoryEntry[] => {
    try {
      const raw = local ? local.getItem(HISTORY_STORAGE_KEY) : memoryHistoryJson;
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(isHistoryEntry).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch {
      return [];
    }
  };

  const writeHistoryToLocal = (entries: ExportHistoryEntry[]): void => {
    const trimmed = [...entries]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, MAX_HISTORY_ENTRIES);
    const serialized = JSON.stringify(trimmed);
    try {
      if (local) local.setItem(HISTORY_STORAGE_KEY, serialized);
      else memoryHistoryJson = serialized;
    } catch (err) {
      console.warn('[storage] Không lưu được lịch sử phiên vào localStorage:', err);
    }
  };

  return {
    loadDraft() {
      try {
        const raw = local ? local.getItem(DRAFT_STORAGE_KEY) : memoryDraft;
        return raw ? parseSessionDraft(JSON.parse(raw)) : null;
      } catch {
        return null;
      }
    },

    saveDraft(draft) {
      const payload: SessionDraft = {
        ...draft,
        contractVersion: CONTRACT_VERSION,
        savedAt: now().toISOString(),
      };
      const serialized = JSON.stringify(payload);
      try {
        if (local) local.setItem(DRAFT_STORAGE_KEY, serialized);
        else memoryDraft = serialized;
      } catch (err) {
        console.warn('[storage] Không lưu được bản nháp vào localStorage:', err);
      }
    },

    clearDraft() {
      if (local) local.removeItem(DRAFT_STORAGE_KEY);
      memoryDraft = null;
    },

    async listHistory() {
      return readHistoryFromLocal();
    },

    async saveHistory(entry, outputs = new Map()) {
      const existing = readHistoryFromLocal().filter((item) => item.id !== entry.id);
      writeHistoryToLocal([entry, ...existing]);

      if (outputs.size === 0) return;

      const fileNameByJob = new Map(
        entry.jobs.map((job) => [job.id, job.output?.fileName ?? `${job.id}.webm`]),
      );
      const records: StoredOutputRecord[] = [...outputs].map(([jobId, blob]) => ({
        jobId,
        historyId: entry.id,
        fileName: fileNameByJob.get(jobId) ?? `${jobId}.webm`,
        blob,
      }));

      const conn = getOutputsDb();
      if (!conn) {
        records.forEach((rec) => memoryOutputs.set(rec.jobId, rec));
        return;
      }
      try {
        const tx = (await conn).transaction(STORE_OUTPUTS, 'readwrite');
        const store = tx.objectStore(STORE_OUTPUTS);
        records.forEach((rec) => store.put(rec));
        await awaitTransaction(tx);
      } catch {
        // Fall back to in-memory blobs if IndexedDB quota or access fails.
        records.forEach((rec) => memoryOutputs.set(rec.jobId, rec));
      }
    },

    async getOutputBlob(jobId) {
      const inMemory = memoryOutputs.get(jobId)?.blob;
      if (inMemory) return inMemory;

      const conn = getOutputsDb();
      if (!conn) return null;
      try {
        const row = (await awaitRequest(
          (await conn).transaction(STORE_OUTPUTS).objectStore(STORE_OUTPUTS).get(jobId),
        )) as StoredOutputRecord | undefined;
        return row?.blob ?? null;
      } catch {
        return null;
      }
    },

    async deleteHistory(historyId) {
      const remaining = readHistoryFromLocal().filter((item) => item.id !== historyId);
      writeHistoryToLocal(remaining);

      for (const [jobId, rec] of memoryOutputs) {
        if (rec.historyId === historyId) memoryOutputs.delete(jobId);
      }

      const conn = getOutputsDb();
      if (!conn) return;
      try {
        const tx = (await conn).transaction(STORE_OUTPUTS, 'readwrite');
        const store = tx.objectStore(STORE_OUTPUTS);
        const keys = await awaitRequest(
          store.index('historyId').getAllKeys(IDBKeyRange.only(historyId)),
        );
        keys.forEach((key) => store.delete(key));
        await awaitTransaction(tx);
      } catch {
        /* ignore cleanup failure */
      }
    },

    async clearHistory() {
      if (local) local.removeItem(HISTORY_STORAGE_KEY);
      memoryHistoryJson = null;
      const isProtectedKey = (key: string) =>
        key === SESSION_BGM_KEY ||
        key === SESSION_LOGO_KEY ||
        key.startsWith(SOURCE_BLOB_KEY_PREFIX);
      for (const [key] of memoryOutputs) {
        if (!isProtectedKey(key)) memoryOutputs.delete(key);
      }

      const conn = getOutputsDb();
      if (!conn) return;
      try {
        const db = await conn;
        const readStore = db.transaction(STORE_OUTPUTS).objectStore(STORE_OUTPUTS);
        const allKeys = (await awaitRequest(readStore.getAllKeys())) as string[];
        const preserved: StoredOutputRecord[] = [];
        for (const key of allKeys) {
          if (typeof key === 'string' && isProtectedKey(key)) {
            const rec = (await awaitRequest(readStore.get(key))) as StoredOutputRecord | undefined;
            if (rec) preserved.push(rec);
          }
        }
        const tx = db.transaction(STORE_OUTPUTS, 'readwrite');
        const store = tx.objectStore(STORE_OUTPUTS);
        store.clear();
        for (const rec of preserved) store.put(rec);
        await awaitTransaction(tx);
      } catch {
        /* ignore cleanup failure */
      }
    },

    async saveBgmBlob(blob, fileName) {
      const record: StoredOutputRecord = {
        jobId: SESSION_BGM_KEY,
        historyId: SESSION_BGM_HISTORY_ID,
        fileName,
        blob,
      };
      memoryOutputs.set(SESSION_BGM_KEY, record);
      const conn = getOutputsDb();
      if (!conn) return;
      try {
        const tx = (await conn).transaction(STORE_OUTPUTS, 'readwrite');
        tx.objectStore(STORE_OUTPUTS).put(record);
        await awaitTransaction(tx);
      } catch {
        /* fallback already stored in memoryOutputs */
      }
    },

    async getBgmBlob() {
      const cached = memoryOutputs.get(SESSION_BGM_KEY);
      if (cached) return { blob: cached.blob, fileName: cached.fileName };
      const conn = getOutputsDb();
      if (!conn) return null;
      try {
        const row = (await awaitRequest(
          (await conn).transaction(STORE_OUTPUTS).objectStore(STORE_OUTPUTS).get(SESSION_BGM_KEY),
        )) as StoredOutputRecord | undefined;
        if (!row) return null;
        memoryOutputs.set(SESSION_BGM_KEY, row);
        return { blob: row.blob, fileName: row.fileName };
      } catch {
        return null;
      }
    },

    async clearBgmBlob() {
      memoryOutputs.delete(SESSION_BGM_KEY);
      const conn = getOutputsDb();
      if (!conn) return;
      try {
        const tx = (await conn).transaction(STORE_OUTPUTS, 'readwrite');
        tx.objectStore(STORE_OUTPUTS).delete(SESSION_BGM_KEY);
        await awaitTransaction(tx);
      } catch {
        /* ignore cleanup failure */
      }
    },

    async saveLogoBlob(blob, fileName) {
      const record: StoredOutputRecord = {
        jobId: SESSION_LOGO_KEY,
        historyId: SESSION_BGM_HISTORY_ID,
        fileName,
        blob,
      };
      memoryOutputs.set(SESSION_LOGO_KEY, record);
      const conn = getOutputsDb();
      if (!conn) return;
      try {
        const tx = (await conn).transaction(STORE_OUTPUTS, 'readwrite');
        tx.objectStore(STORE_OUTPUTS).put(record);
        await awaitTransaction(tx);
      } catch {
        /* fallback already stored in memoryOutputs */
      }
    },

    async getLogoBlob() {
      const cached = memoryOutputs.get(SESSION_LOGO_KEY);
      if (cached) return { blob: cached.blob, fileName: cached.fileName };
      const conn = getOutputsDb();
      if (!conn) return null;
      try {
        const row = (await awaitRequest(
          (await conn).transaction(STORE_OUTPUTS).objectStore(STORE_OUTPUTS).get(SESSION_LOGO_KEY),
        )) as StoredOutputRecord | undefined;
        if (!row) return null;
        memoryOutputs.set(SESSION_LOGO_KEY, row);
        return { blob: row.blob, fileName: row.fileName };
      } catch {
        return null;
      }
    },

    async clearLogoBlob() {
      memoryOutputs.delete(SESSION_LOGO_KEY);
      const conn = getOutputsDb();
      if (!conn) return;
      try {
        const tx = (await conn).transaction(STORE_OUTPUTS, 'readwrite');
        tx.objectStore(STORE_OUTPUTS).delete(SESSION_LOGO_KEY);
        await awaitTransaction(tx);
      } catch {
        /* ignore cleanup failure */
      }
    },

    async saveSourceBlobById(sourceAssetId, blob, fileName) {
      const key = `${SOURCE_BLOB_KEY_PREFIX}${sourceAssetId}`;
      const record: StoredOutputRecord = {
        jobId: key,
        historyId: SOURCE_BLOB_HISTORY_ID,
        fileName,
        blob,
      };
      memoryOutputs.set(key, record);
      const conn = getOutputsDb();
      if (!conn) return;
      try {
        const tx = (await conn).transaction(STORE_OUTPUTS, 'readwrite');
        tx.objectStore(STORE_OUTPUTS).put(record);
        await awaitTransaction(tx);
      } catch {
        /* fallback already stored in memoryOutputs */
      }
    },

    async getSourceBlobById(sourceAssetId) {
      const key = `${SOURCE_BLOB_KEY_PREFIX}${sourceAssetId}`;
      const cached = memoryOutputs.get(key);
      if (cached) return cached.blob;
      const conn = getOutputsDb();
      if (!conn) return null;
      try {
        const row = (await awaitRequest(
          (await conn).transaction(STORE_OUTPUTS).objectStore(STORE_OUTPUTS).get(key),
        )) as StoredOutputRecord | undefined;
        if (!row) return null;
        memoryOutputs.set(key, row);
        return row.blob;
      } catch {
        return null;
      }
    },

    async deleteSourceBlobById(sourceAssetId) {
      const key = `${SOURCE_BLOB_KEY_PREFIX}${sourceAssetId}`;
      memoryOutputs.delete(key);
      const conn = getOutputsDb();
      if (!conn) return;
      try {
        const tx = (await conn).transaction(STORE_OUTPUTS, 'readwrite');
        tx.objectStore(STORE_OUTPUTS).delete(key);
        await awaitTransaction(tx);
      } catch {
        /* ignore cleanup failure */
      }
    },

    async clearAllSourceBlobs() {
      for (const [key] of memoryOutputs) {
        if (key.startsWith(SOURCE_BLOB_KEY_PREFIX)) memoryOutputs.delete(key);
      }
      const conn = getOutputsDb();
      if (!conn) return;
      try {
        const tx = (await conn).transaction(STORE_OUTPUTS, 'readwrite');
        const store = tx.objectStore(STORE_OUTPUTS);
        const keys = await awaitRequest(
          store.index('historyId').getAllKeys(IDBKeyRange.only(SOURCE_BLOB_HISTORY_ID)),
        );
        keys.forEach((key) => store.delete(key));
        await awaitTransaction(tx);
      } catch {
        /* ignore cleanup failure */
      }
    },

    async estimate() {
      if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      return { usageBytes: usage, quotaBytes: quota };
    },
  };
}

/** Triggers a browser file download for a local `Blob` and revokes the temporary URL. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
