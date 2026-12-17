import { describe, expect, it, vi } from 'vitest';

import {
  MARKETING_ANGLES,
  createEmptyProductBrief,
  type ProductBriefContract,
  type TtsVoice,
} from '../../src/domain/contracts';
import { MARKETING_ANGLE_LABELS } from '../../src/domain/formatters';
import {
  countWords,
  validateProductBrief,
  validateVideoScriptList,
} from '../../src/domain/validators';
import {
  VOICE_ROTATION_ORDER,
  buildProductBatchScripts,
  enrichBatchScriptsWithByokLlm,
  getSampleProductBrief,
} from '../../src/services/productBatchFactoryService';
import { analyzeScriptBeats } from '../../src/services/scriptBeatAnalyzer';

describe('TASK-022: 1-Click Product-to-Batch Factory Service', () => {
  it('generates N distinct marketing angles with 0% duplicate opening hooks across 6 and 10 scripts', () => {
    const sample = getSampleProductBrief();

    const batch6 = buildProductBatchScripts(sample, {
      count: 6,
      targetDurationSec: 30,
      seed: 42,
      baseVoice: 'nova',
    });

    expect(batch6).toHaveLength(6);
    const angles6 = batch6.map((item) => item.marketingAngle);
    expect(new Set(angles6).size).toBe(6);
    expect(angles6).toEqual([...MARKETING_ANGLES]);

    const hooks6 = batch6.map((item) => item.hook.trim().toLowerCase());
    expect(new Set(hooks6).size).toBe(6);

    // Larger batch (10 > 6 angles): still 0% duplicate opening hooks
    const batch10 = buildProductBatchScripts(sample, {
      count: 10,
      targetDurationSec: 30,
      seed: 42,
      baseVoice: 'nova',
    });
    expect(batch10).toHaveLength(10);
    const hooks10 = batch10.map((item) => item.hook.trim().toLowerCase());
    expect(new Set(hooks10).size).toBe(10);

    // All generated scripts must strictly satisfy DATA-CONTRACT
    const validation = validateVideoScriptList(batch10, {
      videoCount: 10,
      clipDurationSec: 30,
    });
    expect(validation.ok).toBe(true);
  });

  it('aligns generated 30s scripts cleanly with all 5 narrative intents in scriptBeatAnalyzer', () => {
    const sample = getSampleProductBrief();
    const scripts = buildProductBatchScripts(sample, {
      count: 6,
      targetDurationSec: 30,
      seed: 100,
      baseVoice: 'onyx',
    });

    for (const script of scripts) {
      const beats = analyzeScriptBeats(script.contentText, script.targetDurationSec);
      const intents = new Set(beats.map((b) => b.intent));
      expect(intents.has('hook-impact')).toBe(true);
      expect(intents.has('product-closeup')).toBe(true);
      expect(intents.has('action-demo')).toBe(true);
      expect(intents.has('cta-closing')).toBe(true);
      expect(beats[0]!.intent).toBe('hook-impact');
      expect(beats[beats.length - 1]!.intent).toBe('cta-closing');
    }
  });

  it('adapts script word counts appropriately across 15s, 30s, and 45s target durations', () => {
    const sample = getSampleProductBrief();

    const scripts15 = buildProductBatchScripts(sample, {
      count: 6,
      targetDurationSec: 15,
      seed: 7,
      baseVoice: 'nova',
    });
    const scripts30 = buildProductBatchScripts(sample, {
      count: 6,
      targetDurationSec: 30,
      seed: 7,
      baseVoice: 'nova',
    });
    const scripts45 = buildProductBatchScripts(sample, {
      count: 6,
      targetDurationSec: 45,
      seed: 7,
      baseVoice: 'nova',
    });

    const avg15 =
      scripts15.reduce((sum, s) => sum + countWords(s.contentText), 0) / scripts15.length;
    const avg30 =
      scripts30.reduce((sum, s) => sum + countWords(s.contentText), 0) / scripts30.length;
    const avg45 =
      scripts45.reduce((sum, s) => sum + countWords(s.contentText), 0) / scripts45.length;

    for (const s of scripts15) {
      const words = countWords(s.contentText);
      expect(words).toBeGreaterThanOrEqual(35);
      expect(words).toBeLessThanOrEqual(60);
    }
    for (const s of scripts30) {
      const words = countWords(s.contentText);
      expect(words).toBeGreaterThanOrEqual(70);
      expect(words).toBeLessThanOrEqual(110);
    }
    for (const s of scripts45) {
      const words = countWords(s.contentText);
      expect(words).toBeGreaterThanOrEqual(112);
      expect(words).toBeLessThanOrEqual(165);
    }

    expect(avg15).toBeLessThan(avg30);
    expect(avg30).toBeLessThan(avg45);
  });

  it('never truncates productName, USPs, or CTA mid-sentence at 15s, 30s, or 45s (TASK-023)', () => {
    const sample = getSampleProductBrief();

    for (const duration of [15, 30, 45] as const) {
      const scripts = buildProductBatchScripts(sample, {
        count: 6,
        targetDurationSec: duration,
        seed: 42,
        baseVoice: 'nova',
      });

      for (const script of scripts) {
        // Every hook contains the FULL productName intact and ends cleanly with sentence punctuation
        expect(script.hook).toContain(sample.productName);
        expect(/[.!?…]$/u.test(script.hook.trim())).toBe(true);
        expect(/[.!?…]$/u.test(script.body.trim())).toBe(true);
        expect(/[.!?…]$/u.test(script.caption.trim())).toBe(true);
        expect(/[.!?…]$/u.test(script.contentText.trim())).toBe(true);

        // Full offerCta intact in caption
        expect(script.caption).toContain(sample.offerCta);

        // USP #1 always intact verbatim; at 30s & 45s ALL 3 USPs must be intact verbatim
        expect(script.body).toContain(sample.uspList[0]);
        if (duration >= 30) {
          expect(script.body).toContain(sample.uspList[1]);
          expect(script.body).toContain(sample.uspList[2]);
        }
      }
    }
  });

  it('rotates voiceOverride without consecutive repeats when autoRotateVoices is true, and omits when false', () => {
    const sample = getSampleProductBrief();

    const rotated = buildProductBatchScripts(
      { ...sample, autoRotateVoices: true },
      { count: 8, targetDurationSec: 30, seed: 12, baseVoice: 'onyx' },
    );

    for (let i = 0; i < rotated.length; i += 1) {
      expect(rotated[i]!.voiceOverride).toBeDefined();
      expect(VOICE_ROTATION_ORDER).toContain(rotated[i]!.voiceOverride as TtsVoice);
      if (i > 0) {
        expect(rotated[i]!.voiceOverride).not.toBe(rotated[i - 1]!.voiceOverride);
      }
    }
    // First 6 videos span all 6 Male/Female voices
    expect(new Set(rotated.slice(0, 6).map((s) => s.voiceOverride)).size).toBe(6);

    const staticVoice = buildProductBatchScripts(
      { ...sample, autoRotateVoices: false },
      { count: 6, targetDurationSec: 30, seed: 12, baseVoice: 'onyx' },
    );
    for (const script of staticVoice) {
      expect(script.voiceOverride).toBeUndefined();
    }
  });

  it('defaults to all 6 angles when selectedAngles is empty and provides Vietnamese labels for every angle', () => {
    const sample: ProductBriefContract = {
      ...getSampleProductBrief(),
      selectedAngles: [],
    };
    const scripts = buildProductBatchScripts(sample, {
      count: 6,
      targetDurationSec: 30,
      baseVoice: 'nova',
    });
    expect(scripts.map((s) => s.marketingAngle)).toEqual([...MARKETING_ANGLES]);

    for (const angle of MARKETING_ANGLES) {
      expect(MARKETING_ANGLE_LABELS[angle]).toBeTruthy();
    }
  });

  it('validates ProductBriefContract strictly: blocks missing productName or all-empty uspList', () => {
    const emptyBrief = createEmptyProductBrief();
    const resEmpty = validateProductBrief(emptyBrief);
    expect(resEmpty.ok).toBe(false);
    if (!resEmpty.ok) {
      expect(resEmpty.issues.some((i) => i.path === 'productBrief.productName')).toBe(true);
      expect(resEmpty.issues.some((i) => i.path === 'productBrief.uspList')).toBe(true);
    }

    const noName = validateProductBrief({
      ...getSampleProductBrief(),
      productName: '   ',
    });
    expect(noName.ok).toBe(false);
    if (!noName.ok) {
      expect(noName.issues.some((i) => i.path === 'productBrief.productName')).toBe(true);
    }

    const noUsps = validateProductBrief({
      ...getSampleProductBrief(),
      uspList: ['', '   ', ''],
    });
    expect(noUsps.ok).toBe(false);
    if (!noUsps.ok) {
      expect(noUsps.issues.some((i) => i.path === 'productBrief.uspList')).toBe(true);
    }

    const oneUspValid = validateProductBrief({
      ...getSampleProductBrief(),
      uspList: ['Chống nước IPX7', '', ''],
    });
    expect(oneUspValid.ok).toBe(true);

    const sampleValid = validateProductBrief(getSampleProductBrief());
    expect(sampleValid.ok).toBe(true);
  });

  it('falls back smoothly to local generation in enrichBatchScriptsWithByokLlm when no API key or network fails', async () => {
    const sample = getSampleProductBrief();

    const noKeyRes = await enrichBatchScriptsWithByokLlm(sample, {
      count: 4,
      targetDurationSec: 30,
      baseVoice: 'nova',
      provider: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: '' },
      storageOverride: null,
    });
    expect(noKeyRes.usedByokLlm).toBe(false);
    expect(noKeyRes.scripts).toHaveLength(4);
    expect(new Set(noKeyRes.scripts.map((s) => s.hook)).size).toBe(4);

    const failingFetch = vi.fn(async () => {
      throw new Error('Simulated offline network error');
    }) as unknown as typeof fetch;

    const netFailRes = await enrichBatchScriptsWithByokLlm(sample, {
      count: 3,
      targetDurationSec: 15,
      baseVoice: 'onyx',
      provider: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: 'sk-test' },
      fetchImpl: failingFetch,
    });
    expect(netFailRes.usedByokLlm).toBe(false);
    expect(netFailRes.fallbackReason).toBeTruthy();
    expect(netFailRes.scripts).toHaveLength(3);
  });
});
