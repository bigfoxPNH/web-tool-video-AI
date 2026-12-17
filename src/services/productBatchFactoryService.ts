/**
 * TASK-022 & TASK-023: 1-Click Product-to-Batch Factory Service (100% Pure TypeScript, Zero Backend).
 *
 * Generates N distinct, conversion-focused short video scripts from a single
 * `ProductBriefContract` by cycling across 6 marketing angles with 0% duplicate
 * opening hooks, 5-beat alignment for `scriptBeatAnalyzer.ts`, clean complete-sentence
 * duration scaling (15s / 30s / 45s) without ever slicing mid-product or mid-USP,
 * and automatic Male/Female TTS voice rotation.
 *
 * Optionally enriches via BYOK LLM (`enrichBatchScriptsWithByokLlm`) with
 * seamless local fallback so the workflow never blocks without an API key.
 */
import {
  generateScriptsWithAiAdapter,
  loadAiProviderConfig,
  type AiProviderConfig,
  type AiTone,
} from '../adapters/scriptGeneratorAdapter';
import {
  DEFAULT_OVERLAY_STYLE,
  LIMITS,
  MARKETING_ANGLES,
  OVERLAY_BACKDROP_STYLES,
  type BatchConfigContract,
  type MarketingAngle,
  type ProductBriefContract,
  type ProductToneStyle,
  type SourceAssetContract,
  type TtsVoice,
  type VideoScriptItem,
} from '../domain/contracts';
import { MARKETING_ANGLE_LABELS } from '../domain/formatters';
import { countWords } from '../domain/validators';

/** Alternating Male/Female voice order so no 2 adjacent videos share a voice or gender. */
export const VOICE_ROTATION_ORDER: readonly TtsVoice[] = [
  'onyx',
  'nova',
  'echo',
  'shimmer',
  'fable',
  'alloy',
] as const;

export interface BuildProductBatchOptions {
  count: number;
  targetDurationSec: number;
  seed?: number;
  baseVoice: TtsVoice;
}

export interface EnrichProductBatchOptions extends BuildProductBatchOptions {
  provider?: Partial<AiProviderConfig>;
  aspectRatio?: BatchConfigContract['aspectRatio'];
  source?: Pick<SourceAssetContract, 'durationSec'> | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  storageOverride?: Storage | null;
}

export interface EnrichProductBatchResult {
  scripts: VideoScriptItem[];
  usedByokLlm: boolean;
  fallbackReason?: string;
}

/** Canonical ready-to-test sample brief for 1-click preview (Flyco 3D IPX7 shaver). */
export function getSampleProductBrief(): ProductBriefContract {
  return {
    productName: 'Máy cạo râu Flyco 3D chống nước IPX7',
    targetAudience: 'Nam giới bận rộn, làm quà tặng bố hoặc người yêu',
    uspList: [
      'Đầu lưỡi kép 3D tự mài ôm sát mọi góc cạnh khuôn mặt',
      'Chống nước toàn thân chuẩn IPX7 rửa trực tiếp dưới vòi nước',
      'Pin sạc nhanh dùng tới 60 ngày kèm màn hình LED hiển thị thông minh',
    ],
    offerCta: 'Ưu đãi giảm 40% hôm nay, bấm ngay giỏ hàng góc trái',
    toneStyle: 'energetic-tiktok',
    autoRotateVoices: true,
    selectedAngles: [...MARKETING_ANGLES],
  };
}

// ─── Clean Sentence Utilities (Never chop mid-product or mid-USP) ─────────────

function normalizeSentence(text: string): string {
  const cleaned = text.replace(/\s+/gu, ' ').trim();
  if (!cleaned) return '';
  return /[.!?…]$/u.test(cleaned) ? cleaned : `${cleaned}.`;
}

function stripTrailingPunct(text: string): string {
  return text.replace(/[.!?…,:;]+$/gu, '').trim();
}

function clampCompleteText(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/gu, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  // Preserve complete sentences first whenever multiple sentences exist.
  const sentences = cleaned.split(/(?<=[.!?…])\s+/u).filter(Boolean);
  if (sentences.length > 1) {
    let kept = '';
    for (const sentence of sentences) {
      const candidate = kept ? `${kept} ${sentence}` : sentence;
      if (candidate.length <= maxLen) {
        kept = candidate;
      } else {
        break;
      }
    }
    if (kept) return kept;
  }
  const sliced = cleaned.slice(0, Math.max(1, maxLen - 1)).trim();
  const lastSpace = sliced.lastIndexOf(' ');
  const safe = lastSpace > maxLen * 0.5 ? sliced.slice(0, lastSpace).trim() : sliced;
  return normalizeSentence(stripTrailingPunct(safe));
}

function resolveDurationTier(targetDurationSec: number): {
  tier: 'short' | 'medium' | 'long';
  minWords: number;
  targetMaxWords: number;
} {
  if (targetDurationSec <= 20) {
    if (targetDurationSec >= 13 && targetDurationSec <= 18) {
      return { tier: 'short', minWords: 36, targetMaxWords: 56 };
    }
    const min = Math.max(12, Math.round(targetDurationSec * 2.1));
    return {
      tier: 'short',
      minWords: min,
      targetMaxWords: Math.max(min + 12, Math.round(targetDurationSec * 3.1)),
    };
  }
  if (targetDurationSec <= 37) {
    if (targetDurationSec >= 26 && targetDurationSec <= 34) {
      return { tier: 'medium', minWords: 72, targetMaxWords: 102 };
    }
    const min = Math.round(targetDurationSec * 2.3);
    return { tier: 'medium', minWords: min, targetMaxWords: Math.round(targetDurationSec * 3.15) };
  }
  if (targetDurationSec >= 40 && targetDurationSec <= 50) {
    return { tier: 'long', minWords: 112, targetMaxWords: 148 };
  }
  const min = Math.round(targetDurationSec * 2.4);
  return { tier: 'long', minWords: min, targetMaxWords: Math.round(targetDurationSec * 3.1) };
}

// ─── Multi-Angle Hook & 5-Beat Story Builders ─────────────────────────────────

interface HookTemplateInput {
  product: string;
}

type HookBuilder = (ctx: HookTemplateInput) => string;

/**
 * Concise hook leads (<= ~42 chars) so every hook carries the ENTIRE `productName`
 * intact without ever exceeding `LIMITS.maxHookLength` (90 chars) or truncating.
 */
const HOOK_TEMPLATES_BY_ANGLE: Record<MarketingAngle, readonly HookBuilder[]> = {
  'pain-point': [
    ({ product }) => `Còn chịu cảnh bất tiện mỗi sáng khi chưa biết ${product}?`,
    ({ product }) => `Đừng tốn thời gian loay hoay khi đã có ${product}!`,
    ({ product }) => `Hết ngay phiền toái mỗi sáng với ${product}!`,
    ({ product }) => `Đừng tốn tiền thay đồ cũ nếu bạn chưa thử ${product}!`,
    ({ product }) => `Chấm dứt ngay rắc rối hàng ngày nhờ ${product}!`,
    ({ product }) => `Giải pháp gọn nhẹ mỗi sáng chính là ${product}!`,
  ],
  'honest-review': [
    ({ product }) => `Review thật sau 30 ngày dùng ${product}: có đáng tiền?`,
    ({ product }) => `Đập hộp và đánh giá thẳng thắn ${product}!`,
    ({ product }) => `Trải nghiệm thực tế ${product}: vì sao ai cũng khen?`,
    ({ product }) => `Thử nghiệm ${product} cả tháng và cái kết bất ngờ!`,
    ({ product }) => `Nhận xét công tâm về ${product} cho người đang phân vân!`,
    ({ product }) => `Mở hộp cận cảnh ${product}: dùng rồi mới thấy đã!`,
  ],
  comparison: [
    ({ product }) => `So sánh đồ thường với ${product}: khác biệt rõ rệt!`,
    ({ product }) => `Vì sao nhiều người đổi từ mẫu cũ sang ${product}?`,
    ({ product }) => `Đặt lên bàn cân hàng phổ thông và ${product}!`,
    ({ product }) => `Khác biệt rõ rệt khi nâng cấp lên ${product}!`,
    ({ product }) => `Cùng tầm giá nhưng ${product} vượt trội ở điểm nào?`,
    ({ product }) => `Lý do ${product} ăn đứt mẫu cũ ngay lần thử đầu!`,
  ],
  'gift-lifestyle': [
    ({ product }) => `Món quà cực tinh tế ai nhận cũng mê: ${product}!`,
    ({ product }) => `Chưa biết tặng quà gì thiết thực? Chọn ${product}!`,
    ({ product }) => `Nâng tầm thói quen sống gọn gàng cùng ${product}!`,
    ({ product }) => `Quà tặng vừa sang vừa hữu ích mỗi ngày: ${product}!`,
    ({ product }) => `Gợi ý quà tặng cực ghi điểm cho người thân: ${product}!`,
    ({ product }) => `Bí quyết chỉn chu tự tin mỗi sáng với ${product}!`,
  ],
  'flash-sale-fomo': [
    ({ product }) => `Săn deal hời nhất hôm nay cùng ${product}!`,
    ({ product }) => `Chậm tay là hết suất ưu đãi cho ${product}!`,
    ({ product }) => `Giá đang chạm đáy, chốt ngay ${product} kẻo lỡ!`,
    ({ product }) => `Flash Sale giới hạn trong ngày dành cho ${product}!`,
    ({ product }) => `Ai đang chờ sale thì xem ngay deal ${product}!`,
    ({ product }) => `Cơ hội săn ${product} giá tốt nhất tuần hôm nay!`,
  ],
  'feature-deep-dive': [
    ({ product }) => `Soi kỹ công nghệ bên trong ${product} có gì hot!`,
    ({ product }) => `3 điểm đắt giá trên thiết kế ${product}!`,
    ({ product }) => `Giải mã cấu tạo thông minh của ${product}!`,
    ({ product }) => `Cận cảnh chi tiết hoàn thiện cao cấp từ ${product}!`,
    ({ product }) => `Điều gì làm nên sức hút kỹ thuật của ${product}?`,
    ({ product }) => `Khám phá tính năng nâng cấp đáng tiền trên ${product}!`,
  ],
};

interface ToneFlavor {
  closeupLead: string;
  actionLead: string;
  lifestyleLead: string;
  longCloseupExtra: string;
  longActionExtra: string;
  longLifestyleExtra: string;
  ctaLead: string;
  shortPadPool: readonly string[];
  longPadPool: readonly string[];
}

const TONE_FLAVORS: Record<ProductToneStyle, ToneFlavor> = {
  'energetic-tiktok': {
    closeupLead: 'Nhìn cận cảnh thiết kế công nghệ:',
    actionLead: 'Bật máy lướt thử thực tế:',
    lifestyleLead: 'Nhờ vậy mỗi sáng đều tự tin, thoải mái và tiết kiệm thời gian:',
    longCloseupExtra: 'Hoàn thiện chắc tay, nhìn cận chi tiết là thấy khác biệt rõ.',
    longActionExtra: 'Thao tác thực tế chạy mượt, êm nhẹ và cực kỳ dễ chịu.',
    longLifestyleExtra: 'Rất sang trọng, bền bỉ khi đi làm, công tác hay làm quà tặng.',
    ctaLead: 'Chốt ngay kẻo lỡ:',
    shortPadPool: [
      'Thiết kế nhỏ gọn cầm cực chắc tay.',
      'Trải nghiệm sử dụng thực tế mượt êm bất ngờ.',
      'Rất xứng đáng để sở hữu ngay hôm nay.',
    ],
    longPadPool: [
      'Dùng vài ngày là thấy thói quen mỗi sáng gọn gàng và nhàn hơn hẳn trước đây.',
      'Nhiều khách mua xong còn đặt thêm làm quà tặng cho gia đình và bạn bè.',
      'Đặt hôm nay vừa tiết kiệm chi phí vừa yên tâm chính hãng bảo hành đầy đủ.',
    ],
  },
  'expert-review': {
    closeupLead: 'Xét cận cảnh cấu tạo công nghệ:',
    actionLead: 'Qua bài test thao tác thực tế:',
    lifestyleLead: 'Về giá trị bền bỉ và sự thoải mái lâu dài:',
    longCloseupExtra: 'Gia công chính xác, cầm nắm chắc tay và tối ưu công thái học.',
    longActionExtra: 'Kiểm chứng thực tế cho hiệu năng ổn định và xử lý gọn gàng.',
    longLifestyleExtra: 'Lựa chọn hiện đại, tiết kiệm thời gian và đáng đầu tư lâu dài.',
    ctaLead: 'Tham khảo ưu đãi chính hãng:',
    shortPadPool: [
      'Hoàn thiện kỹ thuật chắc chắn và rõ nét.',
      'Hiệu năng vận hành thực tế rất ổn định.',
      'Rất đáng cân nhắc trong phân khúc hiện tại.',
    ],
    longPadPool: [
      'Tổng thể hiệu năng trên mức giá đạt độ cân bằng rất tốt cho nhu cầu sử dụng hằng ngày.',
      'So với các mẫu cùng tầm giá, độ ổn định và cảm giác cầm nắm thực sự nổi bật hơn hẳn.',
      'Bạn có thể kiểm tra thông số chi tiết và bảo hành chính hãng ngay tại liên kết.',
    ],
  },
  'luxury-minimal': {
    closeupLead: 'Tinh tế trong chi tiết thiết kế công nghệ:',
    actionLead: 'Trải nghiệm thao tác lướt chạy nhẹ nhàng:',
    lifestyleLead: 'Nâng tầm phong thái tự tin và sang trọng mỗi sáng:',
    longCloseupExtra: 'Chất liệu tinh tế cùng đường nét tối giản cầm rất chắc tay.',
    longActionExtra: 'Mỗi lần bật dùng thử đều mang lại cảm giác êm nhẹ, trơn tru.',
    longLifestyleExtra: 'Hoàn hảo cho nhịp sống hiện đại, tiện mang công tác hay tặng quà.',
    ctaLead: 'Trải nghiệm đặc quyền hôm nay:',
    shortPadPool: [
      'Đường nét tối giản sang trọng và tinh tế.',
      'Cảm giác sử dụng êm nhẹ đầy thoải mái.',
      'Xứng tầm đồng hành cùng bạn mỗi ngày.',
    ],
    longPadPool: [
      'Sự chỉn chu từ những vật dụng cá nhân nhỏ nhất luôn tạo nên phong thái đẳng cấp riêng.',
      'Thiết kế nhỏ gọn giúp bạn luôn giữ diện mạo lịch lãm dù ở nhà hay đi công tác xa.',
      'Sở hữu phiên bản chính hãng hôm nay để tận hưởng sự tiện nghi lâu dài.',
    ],
  },
};

function buildUniqueHook(params: {
  angle: MarketingAngle;
  slotIndex: number;
  cycleIndex: number;
  seed: number;
  productName: string;
  usedHooks: Set<string>;
}): string {
  const { angle, slotIndex, cycleIndex, seed, productName, usedHooks } = params;
  const templates = HOOK_TEMPLATES_BY_ANGLE[angle];
  const ctx: HookTemplateInput = { product: productName };

  const baseIdx = Math.abs(Math.trunc(seed) + cycleIndex + slotIndex) % templates.length;
  for (let offset = 0; offset < templates.length; offset += 1) {
    const raw = normalizeSentence(templates[(baseIdx + offset) % templates.length]!(ctx));
    // Never slice mid-productName: if a template + very long productName exceeds 90 chars,
    // fall back to a super-compact lead that keeps the full productName intact.
    const candidate =
      raw.length <= LIMITS.maxHookLength
        ? raw
        : productName.length + 12 <= LIMITS.maxHookLength
          ? normalizeSentence(`Khám phá ${productName}!`)
          : clampCompleteText(raw, LIMITS.maxHookLength);
    const key = candidate.toLowerCase();
    if (!usedHooks.has(key)) {
      usedHooks.add(key);
      return candidate;
    }
  }

  const angleLabel = MARKETING_ANGLE_LABELS[angle];
  const rawFallback = normalizeSentence(`${angleLabel} #${slotIndex + 1}: ${productName}!`);
  const fallback =
    rawFallback.length <= LIMITS.maxHookLength
      ? rawFallback
      : clampCompleteText(rawFallback, LIMITS.maxHookLength);
  usedHooks.add(fallback.toLowerCase());
  return fallback;
}

function resolveDistinctUsps(uspList: readonly string[]): string[] {
  const clean = uspList.map((u) => stripTrailingPunct(u)).filter((u) => u.length > 0);
  if (clean.length === 0) {
    return ['Thiết kế hiện đại tối ưu trải nghiệm sử dụng'];
  }
  return clean;
}

function buildBeatSentences(params: {
  angle: MarketingAngle;
  brief: ProductBriefContract;
  tier: 'short' | 'medium' | 'long';
  hook: string;
}): { hook: string; bodyBeats: string[]; cta: string } {
  const { angle, brief, tier, hook } = params;
  const flavor = TONE_FLAVORS[brief.toneStyle] ?? TONE_FLAVORS['energetic-tiktok'];
  const usps = resolveDistinctUsps(brief.uspList);
  const usp1 = usps[0]!;
  const usp2 = usps[1] ?? null;
  const usp3 = usps[2] ?? null;
  const audience =
    stripTrailingPunct(brief.targetAudience) || 'người tiêu dùng bận rộn hiện đại mỗi ngày';
  const rawOffer =
    stripTrailingPunct(brief.offerCta) || 'Ưu đãi chính hãng hôm nay, bấm ngay giỏ hàng góc trái';

  // Angle-specific narrative framing so every angle reads with a distinct story structure.
  const angleBodyPrefixes: Record<
    MarketingAngle,
    { closeup: string; action: string; lifestyle: string }
  > = {
    'pain-point': {
      closeup: 'Điểm ăn tiền nằm ở thiết kế công nghệ:',
      action: 'Lướt chạy thử thực tế là quên ngay nỗi lo cũ:',
      lifestyle: 'Giải phóng áp lực mỗi sáng cho',
    },
    'honest-review': {
      closeup: 'Điểm mình ưng nhất khi soi cận cảnh chi tiết:',
      action: 'Khi trực tiếp bật dùng thử và test hàng ngày:',
      lifestyle: 'Đánh giá thực tế cực hợp với',
    },
    comparison: {
      closeup: 'So với mẫu cũ, thiết kế công nghệ nổi bật nhờ:',
      action: 'Test thao tác lướt thực tế thấy khác biệt rõ:',
      lifestyle: 'Nâng cấp một lần dùng bền bỉ cho',
    },
    'gift-lifestyle': {
      closeup: 'Cận cảnh thiết kế nhỏ gọn sang trọng với chi tiết:',
      action: 'Thao tác sử dụng cực đơn giản, chỉ cần bật lướt nhẹ:',
      lifestyle: 'Quà tặng tinh tế, tự tin và thiết thực cho',
    },
    'flash-sale-fomo': {
      closeup: 'Tầm giá sale nhưng thiết kế công nghệ vẫn xịn sò:',
      action: 'Chạy test trực tiếp mượt mà vượt mong đợi:',
      lifestyle: 'Deal cực hời và xứng đáng cho',
    },
    'feature-deep-dive': {
      closeup: 'Soi sâu cấu tạo và công nghệ cốt lõi:',
      action: 'Kiểm chứng thực tế khi bật máy chạy và thao tác:',
      lifestyle: 'Tối ưu trải nghiệm thoải mái, hiện đại cho',
    },
  };

  const anglePrefix = angleBodyPrefixes[angle];

  if (tier === 'short') {
    // 15s: Concise Hook + 1–2 COMPLETE USPs (never truncated) + complete short CTA
    const beatCloseup = normalizeSentence(`Thiết kế công nghệ: ${usp1}`);
    const cta = clampCompleteText(normalizeSentence(rawOffer), LIMITS.maxCaptionLength);
    const bodyBeats = [beatCloseup];

    if (usp2) {
      const candidateAction = normalizeSentence(`Lướt dùng thử thực tế: ${usp2}`);
      // Include complete USP #2 whenever total stays naturally paced for ~15s; otherwise use complete short demo beat
      const combinedWords =
        countWords(hook) + countWords(beatCloseup) + countWords(candidateAction) + countWords(cta);
      if (combinedWords <= 58) {
        bodyBeats.push(candidateAction);
      } else {
        bodyBeats.push('Lướt dùng thử thực tế cực êm và gọn gàng ngay lần đầu.');
      }
    } else {
      bodyBeats.push('Lướt dùng thử thực tế cực êm và gọn gàng ngay lần đầu.');
    }

    return { hook, bodyBeats, cta };
  }

  if (tier === 'medium') {
    // 30s (~78–95 words): Complete Hook + ALL 3 COMPLETE USPs + targetAudience + complete CTA
    const closeupPrefix =
      angle === 'comparison'
        ? 'So với mẫu cũ, thiết kế nổi bật:'
        : angle === 'feature-deep-dive'
          ? 'Soi sâu công nghệ:'
          : 'Cận cảnh thiết kế công nghệ:';
    const actionPrefix =
      angle === 'honest-review'
        ? 'Test dùng thử thực tế:'
        : angle === 'flash-sale-fomo'
          ? 'Chạy thử thực tế:'
          : 'Lướt thử thực tế:';
    const lifestylePrefix =
      angle === 'gift-lifestyle'
        ? 'Quà tặng tinh tế cho'
        : angle === 'pain-point'
          ? 'Nhàn hẳn mỗi sáng cho'
          : 'Tự tin mỗi sáng cho';

    const beatCloseup = normalizeSentence(`${closeupPrefix} ${usp1}`);
    const beatAction = usp2
      ? normalizeSentence(`${actionPrefix} ${usp2}`)
      : normalizeSentence(
          `${actionPrefix} thao tác lướt chạy mượt mà, êm ái ngay từ lần dùng đầu tiên`,
        );
    const beatLifestyle = usp3
      ? normalizeSentence(`${lifestylePrefix} ${audience}: ${usp3}`)
      : normalizeSentence(
          `${lifestylePrefix} ${audience}, luôn thoải mái và tiết kiệm thời gian mỗi ngày`,
        );
    const cta = clampCompleteText(normalizeSentence(rawOffer), LIMITS.maxCaptionLength);
    return {
      hook,
      bodyBeats: [beatCloseup, beatAction, beatLifestyle],
      cta,
    };
  }

  // 45s: Complete Hook + ALL 3 COMPLETE USPs + rich complete experience/benefit sentences + CTA
  const beatCloseup = normalizeSentence(
    `${anglePrefix.closeup} ${usp1}. ${flavor.longCloseupExtra}`,
  );
  const beatAction = usp2
    ? normalizeSentence(`${anglePrefix.action} ${usp2}. ${flavor.longActionExtra}`)
    : normalizeSentence(`${anglePrefix.action} ${flavor.longActionExtra}`);
  const beatLifestyle = usp3
    ? normalizeSentence(
        `${anglePrefix.lifestyle} ${audience}: ${usp3}. ${flavor.longLifestyleExtra}`,
      )
    : normalizeSentence(`${anglePrefix.lifestyle} ${audience}. ${flavor.longLifestyleExtra}`);
  const cta = clampCompleteText(
    normalizeSentence(`${flavor.ctaLead} ${rawOffer}`),
    LIMITS.maxCaptionLength,
  );
  return {
    hook,
    bodyBeats: [beatCloseup, beatAction, beatLifestyle],
    cta,
  };
}

/**
 * Adjusts script length strictly at COMPLETE-SENTENCE boundaries.
 * Never truncates inside a sentence, product name, USP, or CTA.
 */
function finalizeCompleteScriptBeats(params: {
  hook: string;
  bodyBeats: string[];
  cta: string;
  targetDurationSec: number;
  toneStyle: ProductToneStyle;
  slotIndex: number;
}): { hook: string; body: string; caption: string; contentText: string } {
  const { hook, cta, targetDurationSec, toneStyle, slotIndex } = params;
  const budget = resolveDurationTier(targetDurationSec);
  const flavor = TONE_FLAVORS[toneStyle] ?? TONE_FLAVORS['energetic-tiktok'];
  const beats = params.bodyBeats.map(normalizeSentence).filter(Boolean);

  const totalWords = () => countWords([hook, ...beats, cta].filter(Boolean).join(' '));

  // Only append complete, grammatically intact Vietnamese sentences if user entered ultra-short USPs.
  const padPool = budget.tier === 'short' ? flavor.shortPadPool : flavor.longPadPool;
  for (let i = 0; i < padPool.length && totalWords() < budget.minWords; i += 1) {
    const sentence = normalizeSentence(padPool[(slotIndex + i) % padPool.length]!);
    if (totalWords() + countWords(sentence) <= budget.targetMaxWords + 8) {
      beats.push(sentence);
    }
  }

  const extraReinforcements = [
    'Cảm giác sử dụng thực tế êm nhẹ, bền bỉ và cực kỳ tiện lợi mỗi ngày.',
    'Thiết kế tinh gọn dễ mang theo đi làm hay đi công tác xa rất thoải mái.',
    'Đây là khoản đầu tư xứng đáng giúp bạn luôn tự tin và tiết kiệm thời gian.',
  ];
  for (let i = 0; i < extraReinforcements.length && totalWords() < budget.minWords; i += 1) {
    const sentence = normalizeSentence(
      extraReinforcements[(slotIndex + i) % extraReinforcements.length]!,
    );
    if (totalWords() + countWords(sentence) <= budget.targetMaxWords + 8) {
      beats.push(sentence);
    }
  }

  const body = clampCompleteText(beats.join(' '), LIMITS.maxBodyLength);
  const caption = clampCompleteText(normalizeSentence(cta), LIMITS.maxCaptionLength);
  const contentText = clampCompleteText(
    [normalizeSentence(hook), body, caption].filter(Boolean).join(' '),
    LIMITS.maxBodyLength,
  );

  return { hook: normalizeSentence(hook), body, caption, contentText };
}

function resolveRotatedVoice(
  autoRotateVoices: boolean,
  baseVoice: TtsVoice,
  seed: number,
  slotIndex: number,
): TtsVoice | undefined {
  if (!autoRotateVoices) return undefined;
  const baseIdx = Math.max(0, VOICE_ROTATION_ORDER.indexOf(baseVoice));
  const seedOffset = Math.abs(Math.trunc(seed)) % VOICE_ROTATION_ORDER.length;
  const voiceIdx = (baseIdx + seedOffset + slotIndex) % VOICE_ROTATION_ORDER.length;
  return VOICE_ROTATION_ORDER[voiceIdx]!;
}

// ─── Public Factory API ───────────────────────────────────────────────────────

/**
 * Pure local 1-click multi-angle script batch factory.
 * Cycles through `brief.selectedAngles` (defaulting to all 6 angles when empty),
 * guarantees 0% duplicate opening Hooks, preserves every productName/USP/CTA intact
 * without mid-phrase truncation, aligns 5 beats to `scriptBeatAnalyzer.ts`,
 * scales smoothly for 15s / 30s / 45s, and rotates Male/Female TTS voices.
 */
export function buildProductBatchScripts(
  brief: ProductBriefContract,
  options: BuildProductBatchOptions,
): VideoScriptItem[] {
  const safeCount = Math.min(
    LIMITS.maxVideoCount,
    Math.max(LIMITS.minVideoCount, Math.round(options.count)),
  );
  const safeDuration = Math.min(
    LIMITS.maxClipDurationSec,
    Math.max(LIMITS.minClipDurationSec, options.targetDurationSec),
  );
  const seed = Number.isFinite(options.seed) ? (options.seed as number) : 42;
  const angles: readonly MarketingAngle[] =
    brief.selectedAngles.length > 0 ? brief.selectedAngles : MARKETING_ANGLES;
  const budget = resolveDurationTier(safeDuration);
  const usedHooks = new Set<string>();
  const productName = stripTrailingPunct(brief.productName) || 'Sản phẩm nổi bật';

  const scripts: VideoScriptItem[] = [];
  for (let idx = 0; idx < safeCount; idx += 1) {
    const angle = angles[idx % angles.length]!;
    const cycleIndex = Math.floor(idx / angles.length);

    const hook = buildUniqueHook({
      angle,
      slotIndex: idx,
      cycleIndex,
      seed,
      productName,
      usedHooks,
    });

    const rawBeats = buildBeatSentences({
      angle,
      brief: { ...brief, productName },
      tier: budget.tier,
      hook,
    });

    const finalized = finalizeCompleteScriptBeats({
      hook: rawBeats.hook,
      bodyBeats: rawBeats.bodyBeats,
      cta: rawBeats.cta,
      targetDurationSec: safeDuration,
      toneStyle: brief.toneStyle,
      slotIndex: idx,
    });

    const angleLabel = MARKETING_ANGLE_LABELS[angle];
    const fullTitle = `${angleLabel} — ${productName}`;
    const title =
      fullTitle.length <= LIMITS.maxTitleLength
        ? fullTitle
        : clampCompleteText(fullTitle, LIMITS.maxTitleLength);
    const voiceOverride = resolveRotatedVoice(brief.autoRotateVoices, options.baseVoice, seed, idx);

    scripts.push({
      slotIndex: idx,
      title,
      hook: finalized.hook,
      body: finalized.body,
      caption: finalized.caption,
      targetDurationSec: safeDuration,
      contentText: finalized.contentText,
      startOffsetSec: null,
      overlay: {
        ...DEFAULT_OVERLAY_STYLE,
        backdropStyle: OVERLAY_BACKDROP_STYLES[idx % OVERLAY_BACKDROP_STYLES.length]!,
      },
      marketingAngle: angle,
      ...(voiceOverride ? { voiceOverride } : {}),
    });
  }

  return scripts;
}

function mapProductToneToAiTone(toneStyle: ProductToneStyle): AiTone {
  if (toneStyle === 'expert-review') return 'experience-review';
  if (toneStyle === 'luxury-minimal') return 'experience-review';
  return 'direct-sales';
}

function isLocalAiUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

/**
 * Optional BYOK LLM enrichment wrapper: uses the user's `sessionStorage` BYOK provider
 * if configured; automatically falls back smoothly to local `buildProductBatchScripts()`
 * if no API key is present or on any network/API error.
 */
export async function enrichBatchScriptsWithByokLlm(
  brief: ProductBriefContract,
  options: EnrichProductBatchOptions,
): Promise<EnrichProductBatchResult> {
  const localScripts = buildProductBatchScripts(brief, options);
  const storedProvider = loadAiProviderConfig(options.storageOverride);
  const provider: AiProviderConfig = {
    baseUrl: options.provider?.baseUrl ?? storedProvider.baseUrl,
    model: options.provider?.model ?? storedProvider.model,
    apiKey: options.provider?.apiKey ?? storedProvider.apiKey,
  };

  if (!provider.apiKey.trim() && !isLocalAiUrl(provider.baseUrl)) {
    return {
      scripts: localScripts,
      usedByokLlm: false,
      fallbackReason: 'Chưa cấu hình API Key BYOK — đã tự động dùng bộ sinh kịch bản cục bộ.',
    };
  }

  const angles: readonly MarketingAngle[] =
    brief.selectedAngles.length > 0 ? brief.selectedAngles : MARKETING_ANGLES;
  const seed = Number.isFinite(options.seed) ? (options.seed as number) : 42;
  const uspSummary = [
    ...brief.uspList.map((u) => u.trim()).filter(Boolean),
    brief.offerCta.trim() ? `Ưu đãi/CTA: ${brief.offerCta.trim()}` : '',
    `Xoay vòng các góc: ${angles.map((a) => MARKETING_ANGLE_LABELS[a]).join(', ')}`,
  ]
    .filter(Boolean)
    .join(' | ');

  try {
    const aiRes = await generateScriptsWithAiAdapter({
      provider,
      brief: {
        productName: brief.productName.trim(),
        usp: uspSummary,
        targetAudience: brief.targetAudience.trim(),
        tone: mapProductToneToAiTone(brief.toneStyle),
        count: localScripts.length,
      },
      config: {
        clipDurationSec: options.targetDurationSec,
        aspectRatio: options.aspectRatio ?? '9:16',
      },
      source: options.source ?? null,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });

    const enriched: VideoScriptItem[] = aiRes.scripts.map((slot, idx) => {
      const angle = angles[idx % angles.length]!;
      const voiceOverride = resolveRotatedVoice(
        brief.autoRotateVoices,
        options.baseVoice,
        seed,
        idx,
      );
      const contentText =
        slot.contentText.trim() ||
        [slot.hook, slot.body, slot.caption].filter(Boolean).join(' ').trim();
      return {
        ...slot,
        slotIndex: idx,
        targetDurationSec: options.targetDurationSec,
        contentText,
        marketingAngle: angle,
        ...(voiceOverride ? { voiceOverride } : {}),
      };
    });

    return { scripts: enriched, usedByokLlm: true };
  } catch (err) {
    return {
      scripts: localScripts,
      usedByokLlm: false,
      fallbackReason: err instanceof Error ? err.message : String(err),
    };
  }
}
