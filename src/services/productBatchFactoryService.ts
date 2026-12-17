/**
 * TASK-022: 1-Click Product-to-Batch Factory Service (100% Pure TypeScript, Zero Backend).
 *
 * Generates N distinct, conversion-focused short video scripts from a single
 * `ProductBriefContract` by cycling across 6 marketing angles with 0% duplicate
 * opening hooks, 5-beat alignment for `scriptBeatAnalyzer.ts`, duration-aware
 * word budgets (15s / 30s / 45s), and automatic Male/Female TTS voice rotation.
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

// ─── Text & Word Budget Utilities ─────────────────────────────────────────────

function normalizeSentence(text: string): string {
  const cleaned = text.replace(/\s+/gu, ' ').trim();
  if (!cleaned) return '';
  return /[.!?…]$/u.test(cleaned) ? cleaned : `${cleaned}.`;
}

function stripTrailingPunct(text: string): string {
  return text.replace(/[.!?…,:;]+$/gu, '').trim();
}

function clampChars(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/gu, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  const sliced = cleaned.slice(0, maxLen).trim();
  const lastSpace = sliced.lastIndexOf(' ');
  return lastSpace > maxLen * 0.6 ? sliced.slice(0, lastSpace).trim() : sliced;
}

function trimToMaxWords(text: string, maxWords: number): string {
  const words = text.replace(/\s+/gu, ' ').trim().split(' ').filter(Boolean);
  if (words.length <= maxWords) return words.join(' ');
  return words.slice(0, Math.max(1, maxWords)).join(' ');
}

function resolveWordBudget(targetDurationSec: number): {
  tier: 'short' | 'medium' | 'long';
  minWords: number;
  maxWords: number;
} {
  if (targetDurationSec <= 20) {
    if (targetDurationSec >= 13 && targetDurationSec <= 18) {
      return { tier: 'short', minWords: 38, maxWords: 48 };
    }
    const min = Math.max(10, Math.round(targetDurationSec * 2.4));
    const max = Math.max(min + 6, Math.round(targetDurationSec * 3.1));
    return { tier: 'short', minWords: min, maxWords: max };
  }
  if (targetDurationSec <= 37) {
    if (targetDurationSec >= 26 && targetDurationSec <= 34) {
      return { tier: 'medium', minWords: 78, maxWords: 95 };
    }
    const min = Math.round(targetDurationSec * 2.55);
    const max = Math.round(targetDurationSec * 3.1);
    return { tier: 'medium', minWords: min, maxWords: max };
  }
  if (targetDurationSec >= 40 && targetDurationSec <= 50) {
    return { tier: 'long', minWords: 115, maxWords: 135 };
  }
  const min = Math.round(targetDurationSec * 2.55);
  const max = Math.round(targetDurationSec * 3.05);
  return { tier: 'long', minWords: min, maxWords: max };
}

// ─── Multi-Angle Hook & 5-Beat Story Builders ─────────────────────────────────

interface HookTemplateInput {
  product: string;
  shortProduct: string;
  audience: string;
  usp1Short: string;
}

type HookBuilder = (ctx: HookTemplateInput) => string;

const HOOK_TEMPLATES_BY_ANGLE: Record<MarketingAngle, readonly HookBuilder[]> = {
  'pain-point': [
    ({ shortProduct }) => `Còn chịu cảnh rát da bất tiện mỗi sáng khi chưa biết ${shortProduct}?`,
    ({ shortProduct }) => `Đừng tốn thời gian loay hoay nữa nếu bạn chưa thử ${shortProduct}!`,
    ({ shortProduct }) => `Phiền toái lớn nhất mỗi sáng được giải quyết gọn bằng ${shortProduct}!`,
    ({ shortProduct }) => `Bạn vẫn đang tốn tiền thay đồ cũ vì chưa gặp ${shortProduct}?`,
    ({ shortProduct }) => `Chấm dứt ngay cảm giác khó chịu hàng ngày với ${shortProduct}!`,
    ({ shortProduct }) => `Đừng để rắc rối nhỏ làm hỏng cả buổi sáng khi đã có ${shortProduct}!`,
  ],
  'honest-review': [
    ({ shortProduct }) => `Review thật sau 30 ngày dùng ${shortProduct}: có đáng tiền không?`,
    ({ shortProduct }) => `Đập hộp và đánh giá thẳng thắn ${shortProduct} đang gây sốt!`,
    ({ shortProduct }) => `Trải nghiệm thực tế ${shortProduct}: điểm khen và lý do nên chọn!`,
    ({ shortProduct }) => `Thử nghiệm ${shortProduct} suốt một tháng và cái kết cực bất ngờ!`,
    ({ shortProduct }) => `Nhận xét công tâm về ${shortProduct} cho ai đang phân vân chốt đơn!`,
    ({ shortProduct }) => `Mở hộp cận cảnh ${shortProduct}: dùng rồi mới hiểu vì sao bán chạy!`,
  ],
  comparison: [
    ({ shortProduct }) => `So sánh trực tiếp đồ thường và ${shortProduct}: khác biệt rõ rệt!`,
    ({ shortProduct }) => `Tại sao nhiều người bỏ mẫu cũ để chuyển hẳn sang ${shortProduct}?`,
    ({ shortProduct }) => `Đặt lên bàn cân giữa hàng phổ thông và ${shortProduct} thế hệ mới!`,
    ({ shortProduct }) => `Khác biệt một trời một vực khi nâng cấp từ mẫu cũ lên ${shortProduct}!`,
    ({ shortProduct }) => `Cùng tầm giá nhưng ${shortProduct} vượt trội hơn hẳn ở điểm nào?`,
    ({ shortProduct }) => `Lý do ${shortProduct} ăn đứt các mẫu truyền thống ngay lần thử đầu!`,
  ],
  'gift-lifestyle': [
    ({ shortProduct }) => `Món quà cực tinh tế khiến người nhận mê ngay: ${shortProduct}!`,
    ({ shortProduct }) => `Chưa biết tặng quà gì thiết thực? Chọn ngay ${shortProduct}!`,
    ({ shortProduct }) => `Nâng tầm thói quen sống gọn gàng hiện đại cùng ${shortProduct}!`,
    ({ shortProduct }) => `Quà tặng vừa sang vừa dùng được mỗi ngày: chính là ${shortProduct}!`,
    ({ shortProduct }) => `Gợi ý quà tặng cực ghi điểm cho người thân với ${shortProduct}!`,
    ({ shortProduct }) => `Bí quyết sống chỉn chu tự tin mỗi sáng nhờ ${shortProduct}!`,
  ],
  'flash-sale-fomo': [
    ({ shortProduct }) => `Săn deal hời nhất hôm nay: ${shortProduct} đang giảm giá cực sâu!`,
    ({ shortProduct }) => `Chậm tay là hết suất ưu đãi sốc cho ${shortProduct} hôm nay!`,
    ({ shortProduct }) => `Giá đang chạm đáy hiếm có, chốt ngay ${shortProduct} kẻo lỡ!`,
    ({ shortProduct }) => `Flash Sale giới hạn trong ngày dành riêng cho ${shortProduct}!`,
    ({ shortProduct }) => `Ai đang chờ sale thì vào ngay vì ${shortProduct} vừa mở deal đậm!`,
    ({ shortProduct }) => `Cơ hội sở hữu ${shortProduct} giá hời nhất tuần chỉ còn vài giờ!`,
  ],
  'feature-deep-dive': [
    ({ shortProduct }) => `Soi kỹ công nghệ bên trong ${shortProduct} có gì mà ai cũng khen!`,
    ({ shortProduct }) => `3 điểm đắt giá trên thiết kế ${shortProduct} nhìn cận mới thấy!`,
    ({ shortProduct }) => `Giải mã cấu tạo thông minh giúp ${shortProduct} bền và mượt hơn!`,
    ({ shortProduct }) => `Cận cảnh từng chi tiết hoàn thiện cao cấp của ${shortProduct}!`,
    ({ shortProduct }) => `Điều gì làm nên sức hút kỹ thuật của ${shortProduct} thế hệ mới?`,
    ({ shortProduct }) => `Khám phá bộ tính năng nâng cấp đáng tiền nhất trên ${shortProduct}!`,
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
    closeupLead: 'Nhìn cận cảnh thiết kế công nghệ cực chất:',
    actionLead: 'Bật máy lướt thử thực tế mới thấy đã tay:',
    lifestyleLead: 'Nhờ vậy mỗi sáng đều tự tin, thoải mái và tiết kiệm thời gian:',
    longCloseupExtra:
      'Từng chi tiết bề mặt và cấu tạo chắc tay được hoàn thiện cực kỳ chỉn chu nên cầm lên là thấy khác biệt rõ rệt.',
    longActionExtra:
      'Khi thao tác sử dụng và test liên tục nhiều nhịp, máy vẫn chạy mượt, ôm sát êm nhẹ mà không hề gây khó chịu.',
    longLifestyleExtra:
      'Dù đi làm, đi công tác hay làm quà tặng cho người thân đều cực kỳ sang trọng, bền bỉ và xứng đáng từng đồng.',
    ctaLead: 'Chốt ngay kẻo lỡ:',
    shortPadPool: [
      'Thiết kế nhỏ gọn cầm cực chắc tay.',
      'Trải nghiệm thực tế mượt êm bất ngờ.',
      'Rất xứng đáng để sở hữu ngay hôm nay.',
    ],
    longPadPool: [
      'Dùng vài ngày là thấy thói quen mỗi sáng gọn gàng và nhàn hơn hẳn trước đây.',
      'Nhiều khách mua xong còn quay lại đặt thêm làm quà tặng cho gia đình và bạn bè.',
      'Đặt hôm nay vừa tiết kiệm chi phí vừa yên tâm chính hãng bảo hành đầy đủ.',
    ],
  },
  'expert-review': {
    closeupLead: 'Xét cận cảnh cấu tạo và công nghệ hoàn thiện:',
    actionLead: 'Qua bài test thao tác sử dụng thực tế cho thấy:',
    lifestyleLead: 'Về giá trị bền bỉ và sự thoải mái lâu dài:',
    longCloseupExtra:
      'Kết cấu bề mặt và chất liệu được gia công chính xác, tối ưu công thái học giúp cầm nắm chắc tay suốt quá trình dùng.',
    longActionExtra:
      'Trong bài kiểm tra lướt chạy thực tế ở nhiều điều kiện khác nhau, hiệu năng giữ ổn định và xử lý cực kỳ gọn gàng.',
    longLifestyleExtra:
      'Đây là lựa chọn hiện đại, tiết kiệm thời gian mỗi sáng và xứng đáng đầu tư dài hạn hoặc chọn làm quà tặng thiết thực.',
    ctaLead: 'Tham khảo ưu đãi chính hãng:',
    shortPadPool: [
      'Hoàn thiện kỹ thuật chắc chắn rõ nét.',
      'Hiệu năng vận hành thực tế rất ổn định.',
      'Đáng cân nhắc trong phân khúc hiện tại.',
    ],
    longPadPool: [
      'Tổng thể hiệu năng trên mức giá đạt độ cân bằng rất tốt cho nhu cầu sử dụng hằng ngày.',
      'So với các mẫu cùng tầm giá, độ ổn định và cảm giác cầm nắm thực sự nổi bật hơn hẳn.',
      'Bạn có thể kiểm tra chi tiết thông số và chính sách bảo hành chính hãng ngay tại liên kết.',
    ],
  },
  'luxury-minimal': {
    closeupLead: 'Tinh tế trong từng chi tiết thiết kế công nghệ:',
    actionLead: 'Trải nghiệm thao tác lướt chạy nhẹ nhàng chuẩn mực:',
    lifestyleLead: 'Nâng tầm phong thái tự tin và sang trọng mỗi sáng:',
    longCloseupExtra:
      'Chất liệu cao cấp cùng đường nét tối giản tạo cảm giác cầm chắc tay, gọn gàng và thanh lịch ở mọi góc nhìn.',
    longActionExtra:
      'Mỗi lần bật dùng thử đều mang lại cảm giác êm ái, trơn tru và hoàn toàn dễ chịu ngay từ chạm đầu tiên.',
    longLifestyleExtra:
      'Lựa chọn hoàn hảo cho nhịp sống hiện đại, thuận tiện mang theo công tác và tinh tế khi trao làm quà tặng cao cấp.',
    ctaLead: 'Trải nghiệm đặc quyền hôm nay:',
    shortPadPool: [
      'Đường nét tối giản sang trọng tinh tế.',
      'Cảm giác sử dụng êm nhẹ đầy thoải mái.',
      'Xứng tầm đồng hành cùng bạn mỗi ngày.',
    ],
    longPadPool: [
      'Sự chỉn chu từ những vật dụng cá nhân nhỏ nhất luôn tạo nên ấn tượng đẳng cấp khác biệt.',
      'Thiết kế nhỏ gọn tinh tế giúp bạn luôn giữ phong thái lịch lãm dù ở nhà hay đi công tác xa.',
      'Sở hữu phiên bản chính hãng ngay hôm nay để tận hưởng trọn vẹn sự tiện nghi lâu dài.',
    ],
  },
};

function buildUniqueHook(params: {
  angle: MarketingAngle;
  slotIndex: number;
  cycleIndex: number;
  seed: number;
  productName: string;
  targetAudience: string;
  usp1: string;
  usedHooks: Set<string>;
}): string {
  const { angle, slotIndex, cycleIndex, seed, productName, targetAudience, usp1, usedHooks } =
    params;
  const templates = HOOK_TEMPLATES_BY_ANGLE[angle];
  const shortProduct = trimToMaxWords(productName, 6);
  const ctx: HookTemplateInput = {
    product: productName,
    shortProduct,
    audience: targetAudience,
    usp1Short: trimToMaxWords(usp1, 7),
  };

  const baseIdx = Math.abs(Math.trunc(seed) + cycleIndex + slotIndex) % templates.length;
  for (let offset = 0; offset < templates.length; offset += 1) {
    const candidate = clampChars(
      normalizeSentence(templates[(baseIdx + offset) % templates.length]!(ctx)),
      LIMITS.maxHookLength,
    );
    const key = candidate.toLowerCase();
    if (!usedHooks.has(key)) {
      usedHooks.add(key);
      return candidate;
    }
  }

  // Fallback suffix if count > templates.length * angles.length (e.g. 40+ scripts on 1 angle)
  const angleLabel = MARKETING_ANGLE_LABELS[angle];
  const fallback = clampChars(
    normalizeSentence(`Góc ${angleLabel} #${slotIndex + 1}: Khám phá ngay ${shortProduct}!`),
    LIMITS.maxHookLength,
  );
  usedHooks.add(fallback.toLowerCase());
  return fallback;
}

function resolveUspTriple(uspList: readonly string[]): [string, string, string] {
  const clean = uspList.map((u) => stripTrailingPunct(u)).filter((u) => u.length > 0);
  const primary = clean[0] ?? 'Thiết kế hiện đại tối ưu trải nghiệm sử dụng';
  const secondary = clean[1] ?? primary;
  const tertiary = clean[2] ?? clean[1] ?? primary;
  return [primary, secondary, tertiary];
}

function buildBeatSentences(params: {
  angle: MarketingAngle;
  brief: ProductBriefContract;
  tier: 'short' | 'medium' | 'long';
  hook: string;
  slotIndex: number;
}): { hook: string; bodyBeats: string[]; cta: string } {
  const { angle, brief, tier, hook, slotIndex } = params;
  const flavor = TONE_FLAVORS[brief.toneStyle] ?? TONE_FLAVORS['energetic-tiktok'];
  const [usp1, usp2, usp3] = resolveUspTriple(brief.uspList);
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
      closeup: 'So với mẫu cũ, thiết kế và công nghệ vượt trội nhờ:',
      action: 'Test thao tác lướt thực tế thấy khác biệt rõ:',
      lifestyle: 'Nâng cấp một lần dùng bền bỉ cho',
    },
    'gift-lifestyle': {
      closeup: 'Cận cảnh thiết kế nhỏ gọn sang trọng với chi tiết:',
      action: 'Thao tác sử dụng cực đơn giản, chỉ cần bật lên lướt nhẹ:',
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
    // 15s (~38–48 words): Hook + 2 strongest USPs (closeup + action-demo) + crisp CTA
    const usp1Short = trimToMaxWords(usp1, 9);
    const usp2Short = trimToMaxWords(usp2, 9);
    const beatCloseup = normalizeSentence(`Thiết kế công nghệ ${usp1Short}`);
    const beatAction = normalizeSentence(`Lướt dùng thử thực tế: ${usp2Short}`);
    const cta = clampChars(
      normalizeSentence(trimToMaxWords(rawOffer, 12)),
      LIMITS.maxCaptionLength,
    );
    return {
      hook,
      bodyBeats: [beatCloseup, beatAction],
      cta,
    };
  }

  if (tier === 'medium') {
    // 30s (~78–95 words): Complete 5 beats matching all 3 USPs & targetAudience
    const beatCloseup = normalizeSentence(
      `${slotIndex % 2 === 0 ? flavor.closeupLead : anglePrefix.closeup} ${usp1}, hoàn thiện chi tiết chắc tay`,
    );
    const beatAction = normalizeSentence(
      `${slotIndex % 2 === 0 ? flavor.actionLead : anglePrefix.action} ${usp2}, thao tác lướt mượt mà ngay lần đầu`,
    );
    const beatLifestyle = normalizeSentence(
      `${anglePrefix.lifestyle} ${audience}, thêm lợi thế ${usp3} giúp tự tin và tiết kiệm mỗi sáng`,
    );
    const cta = clampChars(
      normalizeSentence(`${flavor.ctaLead} ${rawOffer}`),
      LIMITS.maxCaptionLength,
    );
    return {
      hook,
      bodyBeats: [beatCloseup, beatAction, beatLifestyle],
      cta,
    };
  }

  // 45s (~115–135 words): Expanded 5 beats with vivid proof, demo detail & lifestyle benefits
  const beatCloseup = normalizeSentence(
    `${anglePrefix.closeup} ${usp1}. ${flavor.longCloseupExtra}`,
  );
  const beatAction = normalizeSentence(`${anglePrefix.action} ${usp2}. ${flavor.longActionExtra}`);
  const beatLifestyle = normalizeSentence(
    `${flavor.lifestyleLead} ${usp3}, đặc biệt lý tưởng cho ${audience}. ${flavor.longLifestyleExtra}`,
  );
  const cta = clampChars(
    normalizeSentence(`${flavor.ctaLead} ${rawOffer}, bảo hành chính hãng yên tâm đặt mua ngay`),
    LIMITS.maxCaptionLength,
  );
  return {
    hook,
    bodyBeats: [beatCloseup, beatAction, beatLifestyle],
    cta,
  };
}

function calibrateScriptBeats(params: {
  hook: string;
  bodyBeats: string[];
  cta: string;
  targetDurationSec: number;
  toneStyle: ProductToneStyle;
  slotIndex: number;
}): { hook: string; body: string; caption: string; contentText: string } {
  const { hook, cta, targetDurationSec, toneStyle, slotIndex } = params;
  const budget = resolveWordBudget(targetDurationSec);
  const flavor = TONE_FLAVORS[toneStyle] ?? TONE_FLAVORS['energetic-tiktok'];
  const beats = [...params.bodyBeats];

  const totalWords = () => countWords([hook, ...beats, cta].filter(Boolean).join(' '));

  // 1. Expand gently if user provided very short USPs so duration pacing stays rich & natural.
  const padPool = budget.tier === 'short' ? flavor.shortPadPool : flavor.longPadPool;
  let padStep = 0;
  while (totalWords() < budget.minWords && padStep < padPool.length) {
    const padSentence = padPool[(slotIndex + padStep) % padPool.length]!;
    if (totalWords() + countWords(padSentence) <= budget.maxWords + 4) {
      beats.push(padSentence);
    } else {
      const remaining = Math.max(3, budget.maxWords - totalWords());
      beats.push(normalizeSentence(trimToMaxWords(padSentence, remaining)));
    }
    padStep += 1;
  }

  // 2. If still slightly under minWords (e.g. ultra-short 1-word USPs on 45s), add concise reinforcement.
  const extraReinforcements = [
    'Cảm giác sử dụng thực tế êm nhẹ, bền bỉ và cực kỳ tiện lợi mỗi ngày.',
    'Thiết kế tinh gọn dễ mang theo đi làm hay đi công tác xa rất thoải mái.',
    'Đây là khoản đầu tư xứng đáng giúp bạn luôn tự tin và tiết kiệm thời gian.',
  ];
  let extraIdx = 0;
  while (totalWords() < budget.minWords && extraIdx < extraReinforcements.length) {
    const needed = budget.minWords - totalWords();
    const sentence = extraReinforcements[(slotIndex + extraIdx) % extraReinforcements.length]!;
    beats.push(
      countWords(sentence) <= needed + 8
        ? sentence
        : normalizeSentence(trimToMaxWords(sentence, Math.max(4, needed + 3))),
    );
    extraIdx += 1;
  }

  // 3. Tighten body beats smoothly if user entered very long USPs that overflow maxWords.
  if (totalWords() > budget.maxWords && beats.length > 0) {
    const fixedWords = countWords(hook) + countWords(cta);
    const allowedBodyWords = Math.max(8, budget.maxWords - fixedWords);
    const currentBodyWords = beats.reduce((sum, b) => sum + countWords(b), 0);
    if (currentBodyWords > allowedBodyWords) {
      const ratio = allowedBodyWords / currentBodyWords;
      for (let i = 0; i < beats.length; i += 1) {
        const targetBeatWords = Math.max(5, Math.floor(countWords(beats[i]!) * ratio));
        beats[i] = normalizeSentence(
          trimToMaxWords(stripTrailingPunct(beats[i]!), targetBeatWords),
        );
      }
    }
  }

  const body = clampChars(beats.join(' '), LIMITS.maxBodyLength);
  const caption = clampChars(cta, LIMITS.maxCaptionLength);
  const contentText = clampChars(
    [hook, body, caption].filter(Boolean).join(' '),
    LIMITS.maxBodyLength,
  );

  return { hook, body, caption, contentText };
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
 * guarantees 0% duplicate opening Hooks, aligns 5 beats to `scriptBeatAnalyzer.ts`,
 * calibrates word budget for 15s / 30s / 45s, and rotates Male/Female TTS voices.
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
  const budget = resolveWordBudget(safeDuration);
  const usedHooks = new Set<string>();
  const productName = brief.productName.trim() || 'Sản phẩm nổi bật';

  const scripts: VideoScriptItem[] = [];
  for (let idx = 0; idx < safeCount; idx += 1) {
    const angle = angles[idx % angles.length]!;
    const cycleIndex = Math.floor(idx / angles.length);
    const [usp1] = resolveUspTriple(brief.uspList);

    const hook = buildUniqueHook({
      angle,
      slotIndex: idx,
      cycleIndex,
      seed,
      productName,
      targetAudience: brief.targetAudience,
      usp1,
      usedHooks,
    });

    const rawBeats = buildBeatSentences({
      angle,
      brief: { ...brief, productName },
      tier: budget.tier,
      hook,
      slotIndex: idx,
    });

    const calibrated = calibrateScriptBeats({
      hook: rawBeats.hook,
      bodyBeats: rawBeats.bodyBeats,
      cta: rawBeats.cta,
      targetDurationSec: safeDuration,
      toneStyle: brief.toneStyle,
      slotIndex: idx,
    });

    const angleLabel = MARKETING_ANGLE_LABELS[angle];
    const title = clampChars(
      `${angleLabel} — ${trimToMaxWords(productName, 5)}`,
      LIMITS.maxTitleLength,
    );
    const voiceOverride = resolveRotatedVoice(brief.autoRotateVoices, options.baseVoice, seed, idx);

    scripts.push({
      slotIndex: idx,
      title,
      hook: calibrated.hook,
      body: calibrated.body,
      caption: calibrated.caption,
      targetDurationSec: safeDuration,
      contentText: calibrated.contentText,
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
