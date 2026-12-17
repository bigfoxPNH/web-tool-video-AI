import { describe, expect, it } from 'vitest';

import {
  createSampleScriptsCsv,
  parseCsvRows,
  parseScriptsCsv,
  serializeScriptsToCsv,
} from '../../src/domain/csvScriptParser';
import {
  FIXTURE_BATCH_CONFIG,
  FIXTURE_SOURCE_ASSET,
  FIXTURE_VIDEO_SCRIPTS,
} from '../../src/domain/fixtures';

describe('csvScriptParser (TASK-004)', () => {
  it('parses RFC-4180 CSV with UTF-8 BOM, quoted commas, escaped quotes, CRLF and multiline cells', () => {
    const csv =
      '\uFEFFtitle,hook,body,caption\r\n' +
      '"Video 1, bản chuẩn","Bí quyết ""3 giây"" đầu","Dòng 1.\nDòng 2.","Lưu lại ngay"\r\n';

    const rows = parseCsvRows(csv);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual([
      'Video 1, bản chuẩn',
      'Bí quyết "3 giây" đầu',
      'Dòng 1.\nDòng 2.',
      'Lưu lại ngay',
    ]);
  });

  it('auto-detects Excel semicolon (;) delimiter and Vietnamese alias headers', () => {
    const csv =
      'Tiêu đề;Hook;Lời thoại;CTA;startOffsetSec;position;backdropStyle;textColor\n' +
      'Clip bán chạy;Giảm 50% hôm nay!;Chất vải mát nhẹ. Giao nhanh 2h.;Bấm giỏ hàng;2,5;center;outline-shadow;#ffe58f\n';

    const res = parseScriptsCsv(csv, { videoCount: 1, clipDurationSec: 6 }, FIXTURE_SOURCE_ASSET);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toHaveLength(1);
      const slot = res.value[0]!;
      expect(slot.title).toBe('Clip bán chạy');
      expect(slot.startOffsetSec).toBe(2.5);
      expect(slot.overlay.position).toBe('center');
      expect(slot.overlay.backdropStyle).toBe('outline-shadow');
      expect(slot.overlay.textColor).toBe('#ffe58f');
    }
  });

  it('round-trips createSampleScriptsCsv() & serializeScriptsToCsv() cleanly through validateVideoScriptList', () => {
    const sampleCsv = createSampleScriptsCsv();
    expect(sampleCsv.startsWith('\uFEFF')).toBe(true);

    const parsed = parseScriptsCsv(sampleCsv, FIXTURE_BATCH_CONFIG, FIXTURE_SOURCE_ASSET);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toHaveLength(FIXTURE_VIDEO_SCRIPTS.length);
      expect(parsed.value[0]?.overlay.backdropStyle).toBe('solid-pill');
      expect(parsed.value[1]?.overlay.backdropStyle).toBe('outline-shadow');
      expect(parsed.value[2]?.overlay.backdropStyle).toBe('subtitle-bar');

      const reserialized = serializeScriptsToCsv(parsed.value);
      const reparsed = parseScriptsCsv(reserialized, FIXTURE_BATCH_CONFIG, FIXTURE_SOURCE_ASSET);
      expect(reparsed.ok).toBe(true);
    }
  });

  it('rejects invalid CSV syntax (unclosed quote), empty CSV, and unknown headers', () => {
    const unclosed = parseScriptsCsv('title,hook\n"Thiếu ngoặc đóng,Hook');
    expect(unclosed.ok).toBe(false);
    if (!unclosed.ok) {
      expect(unclosed.issues[0]?.code).toBe('format');
    }

    const empty = parseScriptsCsv('   \n  ');
    expect(empty.ok).toBe(false);

    const unknownHeaders = parseScriptsCsv('colA,colB\n1,2');
    expect(unknownHeaders.ok).toBe(false);
    if (!unknownHeaders.ok) {
      expect(unknownHeaders.issues[0]?.code).toBe('format');
    }
  });

  it('enforces DATA-CONTRACT validation via validateVideoScriptList on every row', () => {
    const invalidCsv = [
      'title,hook,body,caption,startOffsetSec,backdropStyle,textColor',
      'Slot rỗng nội dung,,,,,solid-pill,#ffffff',
      'Slot sai kiểu nền,Hook hợp lệ,Lời thoại ngắn,CTA,18.5,neon-glow,not-hex',
    ].join('\n');

    const res = parseScriptsCsv(
      invalidCsv,
      { videoCount: 2, clipDurationSec: 6 },
      FIXTURE_SOURCE_ASSET,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => i.path === 'scripts[0]' && i.code === 'required')).toBe(true);
      expect(
        res.issues.some((i) => i.path === 'scripts[1].startOffsetSec' && i.code === 'overflow'),
      ).toBe(true);
      expect(
        res.issues.some((i) => i.path === 'scripts[1].overlay.backdropStyle' && i.code === 'enum'),
      ).toBe(true);
      expect(
        res.issues.some((i) => i.path === 'scripts[1].overlay.textColor' && i.code === 'format'),
      ).toBe(true);
    }
  });
});
