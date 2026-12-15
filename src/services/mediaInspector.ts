/**
 * Local source-video inspector (pure browser, zero upload).
 *
 * Uses a hidden `<video>` element to read `duration`, `videoWidth`, and
 * `videoHeight` from a user-selected `File`, returning raw `SourceAssetContract`
 * data that must still pass `validateSourceAssetContract`.
 */
import type { SourceAssetContract, SourceMimeType } from '../domain/contracts';

const EXTENSION_MIME: Record<string, SourceMimeType> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
};

export class MediaInspectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaInspectionError';
  }
}

/** Infers a MIME type from the filename extension when the OS/browser omits `file.type`. */
export function inferMimeType(file: Pick<File, 'name' | 'type'>): string {
  if (file.type && file.type.trim().length > 0) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXTENSION_MIME[ext] ?? 'application/octet-stream';
}

function waitForFirstEvent(
  target: EventTarget,
  events: readonly string[],
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const handlers = events.map((eventName) => {
      const handler = () => {
        cleanup();
        resolve(eventName);
      };
      target.addEventListener(eventName, handler);
      return [eventName, handler] as const;
    });

    const onError = () => {
      cleanup();
      reject(
        new MediaInspectionError(
          'Trình duyệt không đọc được video nguồn (file hỏng hoặc codec không được hỗ trợ).',
        ),
      );
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(new MediaInspectionError('Hết thời gian chờ đọc metadata video nguồn.'));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      for (const [name, handler] of handlers) {
        target.removeEventListener(name, handler);
      }
      target.removeEventListener('error', onError);
    }

    target.addEventListener('error', onError);
  });
}

/**
 * WebM files created by `MediaRecorder` often report `duration === Infinity`
 * until the decoder seeks to the end. Seeking past EOF forces duration calculation.
 */
async function resolveFiniteDuration(video: HTMLVideoElement, timeoutMs: number): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) {
    return video.duration;
  }
  const resolved = waitForFirstEvent(video, ['durationchange', 'timeupdate'], timeoutMs);
  video.currentTime = Number.MAX_SAFE_INTEGER;
  await resolved;
  const computed = video.duration;
  video.currentTime = 0;
  return Number.isFinite(computed) ? computed : Number.NaN;
}

export interface InspectSourceOptions {
  timeoutMs?: number;
}

/**
 * Inspects a local video `File` with a hidden `<video>` element.
 * Returns raw metadata shaped like `SourceAssetContract` (unvalidated).
 */
export async function inspectSourceFile(
  file: File,
  options: InspectSourceOptions = {},
): Promise<Omit<SourceAssetContract, 'mimeType'> & { mimeType: string }> {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new MediaInspectionError(
      'Môi trường hiện tại không hỗ trợ đọc metadata bằng thẻ <video>.',
    );
  }

  const timeoutMs = options.timeoutMs ?? 15_000;
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.style.display = 'none';

  try {
    const metadataLoaded = waitForFirstEvent(video, ['loadedmetadata'], timeoutMs);
    video.src = objectUrl;
    await metadataLoaded;

    const durationSec = await resolveFiniteDuration(video, timeoutMs);
    return {
      id: `src_${file.lastModified.toString(36)}_${file.size.toString(36)}`,
      fileName: file.name,
      mimeType: inferMimeType(file),
      sizeBytes: file.size,
      durationSec: Math.round(durationSec * 1000) / 1000,
      width: video.videoWidth,
      height: video.videoHeight,
      lastModified: file.lastModified,
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    if (typeof video.load === 'function') video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

/** Captures a JPEG poster thumbnail at `atSec` using a hidden `<video>` + `<canvas>`. */
export async function captureThumbnail(
  file: Blob,
  atSec = 1,
  maxWidth = 480,
  timeoutMs = 15_000,
): Promise<string | null> {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  try {
    const ready = waitForFirstEvent(video, ['loadeddata'], timeoutMs);
    video.src = objectUrl;
    await ready;

    const duration = Number.isFinite(video.duration) ? video.duration : atSec;
    const seeked = waitForFirstEvent(video, ['seeked'], timeoutMs);
    video.currentTime = Math.min(atSec, Math.max(0, duration - 0.1));
    await seeked;

    const sourceWidth = video.videoWidth || maxWidth;
    const sourceHeight = video.videoHeight || Math.round(maxWidth * 0.5625);
    const scale = Math.min(1, maxWidth / sourceWidth);

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(sourceWidth * scale);
    canvas.height = Math.round(sourceHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } catch {
    return null;
  } finally {
    video.pause();
    video.removeAttribute('src');
    if (typeof video.load === 'function') video.load();
    URL.revokeObjectURL(objectUrl);
  }
}
