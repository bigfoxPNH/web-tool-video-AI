/**
 * Pure Vietnamese display formatters & labels for domain enumerations.
 * Zero React, zero Ant Design, zero DOM/side effects.
 */
import type { MarketingAngle, ProductToneStyle } from './contracts';

export const MARKETING_ANGLE_LABELS: Record<MarketingAngle, string> = {
  'pain-point': 'Nỗi đau',
  'honest-review': 'Review thực tế',
  comparison: 'So sánh',
  'gift-lifestyle': 'Quà tặng',
  'flash-sale-fomo': 'Flash Sale',
  'feature-deep-dive': 'Soi tính năng',
};

export const MARKETING_ANGLE_COLORS: Record<MarketingAngle, string> = {
  'pain-point': 'volcano',
  'honest-review': 'cyan',
  comparison: 'purple',
  'gift-lifestyle': 'magenta',
  'flash-sale-fomo': 'red',
  'feature-deep-dive': 'geekblue',
};

export const PRODUCT_TONE_LABELS: Record<ProductToneStyle, string> = {
  'energetic-tiktok': 'TikTok Năng lượng',
  'expert-review': 'Review Chuyên gia',
  'luxury-minimal': 'Tối giản Sang trọng',
};
