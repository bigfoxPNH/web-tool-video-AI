/** Pure display formatters shared across UI and services. No React, no side effects. */
import type { JobStatus, QueueStatus, TimeSegment, TtsVoice } from '../../domain/contracts';

export function formatBytes(bytes: number, fractionDigits = 1): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(fractionDigits)} ${units[unit]}`;
}

/** 75.5 → "01:15.5"; 3725 → "1:02:05.0" */
export function formatDuration(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec < 0) return '—';
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const ss = seconds.toFixed(1).padStart(4, '0');
  const mm = String(minutes).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatSegment(segment: TimeSegment): string {
  return `${formatDuration(segment.startSec)} → ${formatDuration(segment.endSec)}`;
}

export function formatResolution(width: number, height: number): string {
  return width > 0 && height > 0 ? `${width}×${height}` : '—';
}

export function formatPercent(ratio: number): string {
  return `${Math.round(Math.min(1, Math.max(0, ratio)) * 100)}%`;
}

export function formatDateTime(iso: string | null | undefined, locale = 'vi-VN'): string {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'medium' });
}

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued: 'Chờ xử lý',
  rendering: 'Đang render',
  completed: 'Hoàn tất',
  failed: 'Lỗi',
  cancelled: 'Đã huỷ',
};

export const QUEUE_STATUS_LABEL: Record<QueueStatus, string> = {
  idle: 'Sẵn sàng',
  running: 'Đang chạy',
  completed: 'Đã xong',
  cancelled: 'Đã huỷ',
};

export const TTS_VOICE_ORDER: readonly TtsVoice[] = [
  'nova',
  'shimmer',
  'alloy',
  'onyx',
  'echo',
  'fable',
];

export const TTS_VOICE_LABELS: Record<TtsVoice, string> = {
  nova: 'nova — Nữ trẻ năng động (Hoài My)',
  shimmer: 'shimmer — Nữ trầm truyền cảm (Hoài My)',
  alloy: 'alloy — Nữ chuẩn phát thanh (Hoài My)',
  onyx: 'onyx — Nam trầm uy tín (Nam Minh)',
  echo: 'echo — Nam trẻ năng lượng (Nam Minh)',
  fable: 'fable — Nam tự nhiên gần gũi (Nam Minh)',
};

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}
