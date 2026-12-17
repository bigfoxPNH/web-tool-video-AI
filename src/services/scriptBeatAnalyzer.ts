/**
 * TASK-020: Script Beat Analyzer (100% Pure TypeScript, Zero Backend).
 *
 * Splits Vietnamese/multilingual video scripts into natural narrative beats
 * (`2.2s`–`5.5s` target range), allocates durations proportionally to word/syllable
 * count + punctuation pause weight so cut points align with AI TTS cadence, and
 * classifies each beat's visual intent (`hook-impact`, `product-closeup`,
 * `action-demo`, `lifestyle-benefit`, `cta-closing`) with matched keywords.
 */
import type { NarrativeBeatIntent, ScriptBeatContract } from '../domain/contracts';

export const MIN_BEAT_DURATION_SEC = 2.2;
export const MAX_BEAT_DURATION_SEC = 5.5;

const CTA_KEYWORDS: readonly string[] = [
  'giỏ hàng',
  'bấm ngay',
  'mua ngay',
  'ưu đãi',
  'deal',
  'góc trái',
  'bên dưới',
  'chính hãng',
  'bảo hành',
  'sở hữu',
  'đặt mua',
  'đặt ngay',
  'theo dõi',
  'follow',
  'bình luận',
  'lưu lại',
  'liên kết',
];

const PRODUCT_CLOSEUP_KEYWORDS: readonly string[] = [
  'lưỡi',
  'đầu lưỡi',
  '3d',
  'màn hình',
  'led',
  'thiết kế',
  'chất liệu',
  'chống nước',
  'ipx7',
  'pin',
  'sạc',
  'công nghệ',
  'động cơ',
  'chi tiết',
  'cận cảnh',
  'nhỏ gọn',
  'chắc tay',
  'inox',
  'cấu tạo',
  'bề mặt',
];

const ACTION_DEMO_KEYWORDS: readonly string[] = [
  'cạo',
  'lướt',
  'cắt',
  'rửa',
  'vòi nước',
  'tỉa',
  'bật',
  'dùng',
  'thử',
  'test',
  'chạy',
  'mở hộp',
  'unbox',
  'xoay',
  'ôm sát',
  'thao tác',
  'sử dụng',
];

const LIFESTYLE_BENEFIT_KEYWORDS: readonly string[] = [
  'tự tin',
  'mỗi sáng',
  'quà tặng',
  'bố',
  'người yêu',
  'công tác',
  'êm ái',
  'thoải mái',
  'bền bỉ',
  'xứng đáng',
  'nhẹ nhàng',
  'tiết kiệm',
  'sang trọng',
  'hiện đại',
];

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function countSyllablesOrWords(text: string): number {
  const tokens = text
    .trim()
    .split(/\s+/u)
    .filter((token) => /[\p{L}\p{N}]/u.test(token));
  return Math.max(1, tokens.length);
}

function punctuationWeight(text: string): number {
  const trimmed = text.trim();
  let weight = 0;
  if (/[.!?…]$/u.test(trimmed)) weight += 1.2;
  else if (/[;:]$/u.test(trimmed)) weight += 0.8;
  else if (/,$/u.test(trimmed)) weight += 0.5;
  const internalCommas = (trimmed.match(/[,;:]/gu) ?? []).length;
  weight += Math.min(2, internalCommas * 0.35);
  return weight;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function findMatchedKeywords(normalizedText: string, keywords: readonly string[]): string[] {
  const matched: string[] = [];
  for (const kw of keywords) {
    const pattern = new RegExp(
      `(?:^|[^\\p{L}\\p{N}])${escapeRegExp(kw)}(?:$|[^\\p{L}\\p{N}])`,
      'iu',
    );
    if (pattern.test(normalizedText)) {
      matched.push(kw);
    }
  }
  return matched;
}

function splitLongClauseByWords(clause: string, maxParts: number): string[] {
  const words = clause.trim().split(/\s+/u).filter(Boolean);
  if (words.length <= 6 || maxParts <= 1) return [clause.trim()];
  const parts = Math.min(maxParts, Math.max(2, Math.ceil(words.length / 8)));
  const chunkSize = Math.ceil(words.length / parts);
  const result: string[] = [];
  for (let i = 0; i < words.length; i += chunkSize) {
    const piece = words
      .slice(i, i + chunkSize)
      .join(' ')
      .trim();
    if (piece) result.push(piece);
  }
  return result;
}

function splitInitialClauses(scriptText: string): string[] {
  const normalized = scriptText.replace(/\r\n/gu, '\n').trim();
  if (!normalized) return [];

  const sentences = normalized
    .split(/(?<=[.!?…;])\s+|\n+/u)
    .map((part) => part.trim())
    .filter(Boolean);

  const clauses: string[] = [];
  for (const sentence of sentences) {
    const words = countSyllablesOrWords(sentence);
    if (words > 18 && /[,:]/u.test(sentence)) {
      const subParts = sentence
        .split(/(?<=[,:])\s+/u)
        .map((p) => p.trim())
        .filter(Boolean);
      // Merge tiny comma fragments (<4 words) back with neighbor so beats stay natural.
      for (const sub of subParts) {
        if (clauses.length > 0 && countSyllablesOrWords(sub) < 4) {
          clauses[clauses.length - 1] = `${clauses[clauses.length - 1]} ${sub}`;
        } else {
          clauses.push(sub);
        }
      }
    } else {
      clauses.push(sentence);
    }
  }
  return clauses;
}

/**
 * Classifies one beat's visual intent based on position and Vietnamese keyword dictionary.
 */
export function classifyBeatIntent(
  text: string,
  beatIndex: number,
  totalBeats: number,
): { intent: NarrativeBeatIntent; matchedKeywords: string[] } {
  const normalized = text.toLowerCase();
  const ctaMatches = findMatchedKeywords(normalized, CTA_KEYWORDS);
  const closeupMatches = findMatchedKeywords(normalized, PRODUCT_CLOSEUP_KEYWORDS);
  const actionMatches = findMatchedKeywords(normalized, ACTION_DEMO_KEYWORDS);
  const lifestyleMatches = findMatchedKeywords(normalized, LIFESTYLE_BENEFIT_KEYWORDS);

  // Beat #0 always prioritizes hook-impact.
  if (beatIndex === 0) {
    return {
      intent: 'hook-impact',
      matchedKeywords: [...closeupMatches, ...actionMatches, ...lifestyleMatches].slice(0, 4),
    };
  }

  // Final beat (or any beat carrying explicit CTA phrases) maps to cta-closing.
  if (beatIndex === totalBeats - 1) {
    return {
      intent: 'cta-closing',
      matchedKeywords: ctaMatches.length > 0 ? ctaMatches : lifestyleMatches.slice(0, 3),
    };
  }

  if (ctaMatches.length > 0) {
    return { intent: 'cta-closing', matchedKeywords: ctaMatches };
  }

  if (closeupMatches.length > 0 || actionMatches.length > 0) {
    if (closeupMatches.length >= actionMatches.length) {
      return { intent: 'product-closeup', matchedKeywords: closeupMatches };
    }
    return { intent: 'action-demo', matchedKeywords: actionMatches };
  }

  return {
    intent: 'lifestyle-benefit',
    matchedKeywords: lifestyleMatches,
  };
}

/**
 * Analyzes user script text into proportional, intent-tagged narrative beats whose
 * durations sum strictly to `totalDurationSec`.
 */
export function analyzeScriptBeats(
  scriptText: string,
  totalDurationSec: number,
): ScriptBeatContract[] {
  const safeTotal = round3(Math.max(0.5, Number.isFinite(totalDurationSec) ? totalDurationSec : 6));
  let clauses = splitInitialClauses(scriptText);

  if (clauses.length === 0) {
    const fallbackCount = Math.max(1, Math.round(safeTotal / 3.5));
    clauses = Array.from({ length: fallbackCount }, (_, idx) =>
      idx === 0
        ? 'Mở đầu thu hút'
        : idx === fallbackCount - 1
          ? 'Kêu gọi hành động cuối video'
          : `Nhịp nội dung #${idx + 1}`,
    );
  }

  // 1. Merge excess tiny beats if average beat would be shorter than MIN_BEAT_DURATION_SEC.
  const maxAllowedBeats = Math.max(1, Math.floor(safeTotal / MIN_BEAT_DURATION_SEC));
  while (clauses.length > maxAllowedBeats && clauses.length > 1) {
    // Pick the shortest pair (preferring interior beats to preserve opening hook & closing CTA).
    let bestIdx = 0;
    let bestWeight = Infinity;
    const startIdx = clauses.length > 3 ? 1 : 0;
    const endIdx = clauses.length > 3 ? clauses.length - 2 : clauses.length - 1;
    for (let i = startIdx; i < endIdx; i += 1) {
      const combinedWeight =
        countSyllablesOrWords(clauses[i]!) + countSyllablesOrWords(clauses[i + 1]!);
      if (combinedWeight < bestWeight) {
        bestWeight = combinedWeight;
        bestIdx = i;
      }
    }
    clauses.splice(bestIdx, 2, `${clauses[bestIdx]} ${clauses[bestIdx + 1]}`.trim());
  }

  // 2. Subdivide overly long beats if any beat would greatly exceed MAX_BEAT_DURATION_SEC.
  const minNeededBeats = Math.max(1, Math.ceil(safeTotal / MAX_BEAT_DURATION_SEC));
  while (clauses.length < minNeededBeats) {
    let longestIdx = 0;
    let longestWords = 0;
    for (let i = 0; i < clauses.length; i += 1) {
      const w = countSyllablesOrWords(clauses[i]!);
      if (w > longestWords) {
        longestWords = w;
        longestIdx = i;
      }
    }
    const target = clauses[longestIdx]!;
    if (longestWords >= 6) {
      const commaParts = target
        .split(/(?<=[,:])\s+/u)
        .map((p) => p.trim())
        .filter(Boolean);
      const splitPieces =
        commaParts.length >= 2
          ? [
              commaParts.slice(0, Math.ceil(commaParts.length / 2)).join(' '),
              commaParts.slice(Math.ceil(commaParts.length / 2)).join(' '),
            ]
          : splitLongClauseByWords(target, 2);
      if (splitPieces.length >= 2) {
        clauses.splice(longestIdx, 1, ...splitPieces);
        continue;
      }
    }
    // If text is extremely short for a long duration, clone pacing beats cleanly.
    clauses.push(target);
  }

  // 3. Allocate target durations proportionally to word/syllable count + punctuation weight.
  const weights = clauses.map((text) => countSyllablesOrWords(text) + punctuationWeight(text));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || clauses.length;

  let rawDurations = weights.map((w) => (safeTotal * w) / totalWeight);

  // Softly clamp extreme beat ratios toward [MIN_BEAT_DURATION_SEC, MAX_BEAT_DURATION_SEC] when feasible.
  if (
    clauses.length > 1 &&
    clauses.length * MIN_BEAT_DURATION_SEC <= safeTotal + 0.01 &&
    clauses.length * MAX_BEAT_DURATION_SEC >= safeTotal - 0.01
  ) {
    for (let pass = 0; pass < 4; pass += 1) {
      rawDurations = rawDurations.map((d) =>
        Math.min(MAX_BEAT_DURATION_SEC, Math.max(MIN_BEAT_DURATION_SEC, d)),
      );
      const currentSum = rawDurations.reduce((acc, d) => acc + d, 0);
      const diff = safeTotal - currentSum;
      if (Math.abs(diff) < 0.002) break;

      const adjustable = rawDurations
        .map((d, idx) => ({
          idx,
          headroom: diff > 0 ? MAX_BEAT_DURATION_SEC - d : d - MIN_BEAT_DURATION_SEC,
        }))
        .filter((item) => item.headroom > 0.001);
      const totalHeadroom = adjustable.reduce((sum, item) => sum + item.headroom, 0);
      if (totalHeadroom <= 0.001) break;
      for (const item of adjustable) {
        rawDurations[item.idx] = rawDurations[item.idx]! + (diff * item.headroom) / totalHeadroom;
      }
    }
  }

  let cursor = 0;
  return clauses.map((text, index) => {
    const isLast = index === clauses.length - 1;
    const startSec = round3(cursor);
    const durationSec = isLast
      ? round3(Math.max(0.1, safeTotal - startSec))
      : round3(Math.max(0.1, rawDurations[index]!));
    const endSec = isLast ? safeTotal : round3(startSec + durationSec);
    cursor = endSec;
    const { intent, matchedKeywords } = classifyBeatIntent(text, index, clauses.length);
    return {
      beatIndex: index,
      text,
      intent,
      targetStartSec: startSec,
      targetEndSec: endSec,
      targetDurationSec: round3(endSec - startSec),
      matchedKeywords,
    };
  });
}
