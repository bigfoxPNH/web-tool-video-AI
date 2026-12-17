/**
 * Pure UTF-8 CSV Script Parser & Serializer (zero external dependencies).
 *
 * - Supports RFC-4180 quoting (`"..."`, escaped `""`, embedded commas & newlines),
 *   UTF-8 BOM (`\uFEFF`), CRLF/LF line endings, and Excel's `;` delimiter.
 * - Every parsed row is converted to a `VideoScriptItem` candidate and validated
 *   strictly through `validateVideoScriptList()` — never bypassing DATA-CONTRACT.
 */
import {
  DEFAULT_OVERLAY_STYLE,
  type BatchConfigContract,
  type SourceAssetContract,
  type ValidationResult,
  type VideoScriptItem,
} from './contracts';
import { FIXTURE_VIDEO_SCRIPTS } from './fixtures';
import { validateVideoScriptList } from './validators';

export const CSV_SCRIPT_HEADERS = [
  'title',
  'hook',
  'body',
  'caption',
  'contentText',
  'startOffsetSec',
  'position',
  'backdropStyle',
  'textColor',
  'fontScale',
  'backgroundOpacity',
] as const;

type CsvColumnKey = (typeof CSV_SCRIPT_HEADERS)[number];

const HEADER_ALIASES: Record<string, CsvColumnKey> = {
  title: 'title',
  tieude: 'title',
  hook: 'hook',
  body: 'body',
  script: 'body',
  loithoai: 'body',
  kichban: 'body',
  caption: 'caption',
  contenttext: 'contentText',
  noidung: 'contentText',
  cta: 'caption',
  startoffsetsec: 'startOffsetSec',
  startoffset: 'startOffsetSec',
  startsec: 'startOffsetSec',
  starttime: 'startOffsetSec',
  position: 'position',
  overlayposition: 'position',
  vitri: 'position',
  backdropstyle: 'backdropStyle',
  overlaystyle: 'backdropStyle',
  kieunen: 'backdropStyle',
  textcolor: 'textColor',
  color: 'textColor',
  mauchu: 'textColor',
  fontscale: 'fontScale',
  cochu: 'fontScale',
  backgroundopacity: 'backgroundOpacity',
  opacity: 'backgroundOpacity',
  domonen: 'backgroundOpacity',
};

function normalizeHeader(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/đ/giu, 'd')
    .replace(/[^a-z0-9]/giu, '')
    .toLowerCase();
}

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

/** Auto-detects comma vs Excel semicolon delimiter from the first unquoted line. */
function detectDelimiter(text: string): ',' | ';' {
  let inQuotes = false;
  let commas = 0;
  let semicolons = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '\n' || ch === '\r') break;
      if (ch === ',') commas++;
      else if (ch === ';') semicolons++;
    }
  }
  return semicolons > commas ? ';' : ',';
}

/**
 * Parses RFC-4180 CSV text into a 2D array of string cells.
 * Throws if an opening quote is never closed.
 */
export function parseCsvRows(rawText: string): string[][] {
  const text = stripBom(rawText);
  if (text.trim().length === 0) return [];

  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (inQuotes) {
    throw new Error('CSV lỗi cú pháp: có dấu ngoặc kép (") chưa được đóng.');
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((cells) => cells.some((value) => value.trim().length > 0));
}

function parseOptionalNumber(raw: string | undefined): number | null | string {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : trimmed;
}

/**
 * Parses CSV text into `VideoScriptItem[]` and validates every item through
 * `validateVideoScriptList()` (DATA-CONTRACT gate).
 */
export function parseScriptsCsv(
  csvText: string,
  config: Pick<BatchConfigContract, 'videoCount' | 'clipDurationSec'> | null = null,
  source: Pick<SourceAssetContract, 'durationSec'> | null = null,
): ValidationResult<VideoScriptItem[]> {
  let rows: string[][];
  try {
    rows = parseCsvRows(csvText);
  } catch (err) {
    return {
      ok: false,
      issues: [
        {
          path: '',
          code: 'format',
          message: err instanceof Error ? err.message : String(err),
          severity: 'error',
        },
      ],
    };
  }

  if (rows.length < 2) {
    return {
      ok: false,
      issues: [
        {
          path: 'scripts',
          code: 'required',
          message: 'File CSV cần có dòng tiêu đề cột và ít nhất 01 dòng kịch bản.',
          severity: 'error',
        },
      ],
    };
  }

  const headerRow = rows[0]!;
  const columnMap = new Map<CsvColumnKey, number>();
  headerRow.forEach((header, idx) => {
    const key = HEADER_ALIASES[normalizeHeader(header)];
    if (key && !columnMap.has(key)) {
      columnMap.set(key, idx);
    }
  });

  if (
    !columnMap.has('title') &&
    !columnMap.has('hook') &&
    !columnMap.has('body') &&
    !columnMap.has('caption')
  ) {
    return {
      ok: false,
      issues: [
        {
          path: 'scripts',
          code: 'format',
          message:
            'Không nhận diện được cột CSV hợp lệ. Hãy dùng cột mẫu: title, hook, body, caption.',
          severity: 'error',
        },
      ],
    };
  }

  const getCell = (cells: readonly string[], key: CsvColumnKey): string => {
    const idx = columnMap.get(key);
    return idx === undefined ? '' : (cells[idx] ?? '').trim();
  };

  const candidates = rows.slice(1).map((cells, index) => {
    const rawTitle = getCell(cells, 'title');
    const rawStart = getCell(cells, 'startOffsetSec');
    const rawPosition = getCell(cells, 'position');
    const rawBackdrop = getCell(cells, 'backdropStyle');
    const rawColor = getCell(cells, 'textColor');
    const rawScale = getCell(cells, 'fontScale');
    const rawOpacity = getCell(cells, 'backgroundOpacity');

    return {
      slotIndex: index,
      title: rawTitle || `Video #${index + 1}`,
      hook: getCell(cells, 'hook'),
      body: getCell(cells, 'body'),
      caption: getCell(cells, 'caption'),
      contentText:
        getCell(cells, 'contentText') ||
        [getCell(cells, 'hook'), getCell(cells, 'body'), getCell(cells, 'caption')]
          .filter(Boolean)
          .join(' '),
      startOffsetSec: parseOptionalNumber(rawStart),
      overlay: {
        position: rawPosition || DEFAULT_OVERLAY_STYLE.position,
        backdropStyle: rawBackdrop || DEFAULT_OVERLAY_STYLE.backdropStyle,
        textColor: rawColor || DEFAULT_OVERLAY_STYLE.textColor,
        fontScale: rawScale ? parseOptionalNumber(rawScale) : DEFAULT_OVERLAY_STYLE.fontScale,
        backgroundOpacity: rawOpacity
          ? parseOptionalNumber(rawOpacity)
          : DEFAULT_OVERLAY_STYLE.backgroundOpacity,
      },
    };
  });

  return validateVideoScriptList(candidates, config, source);
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n;]/u.test(value)) {
    return `"${value.replace(/"/gu, '""')}"`;
  }
  return value;
}

/** Serializes scripts to UTF-8 CSV with BOM so Microsoft Excel opens Vietnamese cleanly. */
export function serializeScriptsToCsv(scripts: readonly VideoScriptItem[]): string {
  const headerLine = CSV_SCRIPT_HEADERS.join(',');
  const dataLines = scripts.map((slot) =>
    [
      slot.title,
      slot.hook,
      slot.body,
      slot.caption,
      slot.contentText,
      slot.startOffsetSec === null ? '' : String(slot.startOffsetSec),
      slot.overlay.position,
      slot.overlay.backdropStyle,
      slot.overlay.textColor,
      String(slot.overlay.fontScale),
      String(slot.overlay.backgroundOpacity),
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return `\uFEFF${[headerLine, ...dataLines].join('\n')}\n`;
}

/** Returns the golden UTF-8 CSV template generated from `FIXTURE_VIDEO_SCRIPTS`. */
export function createSampleScriptsCsv(): string {
  return serializeScriptsToCsv(FIXTURE_VIDEO_SCRIPTS);
}
