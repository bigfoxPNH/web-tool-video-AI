import { describe, expect, it } from 'vitest';

import { analyzeScriptBeats, classifyBeatIntent } from '../../src/services/scriptBeatAnalyzer';

describe('scriptBeatAnalyzer (TASK-020)', () => {
  it('splits Vietnamese script into natural beats whose total duration matches totalDurationSec exactly', () => {
    const script = [
      'Đừng bỏ qua chiếc máy cạo râu nhỏ gọn này!',
      'Đầu lưỡi kép 3D thiết kế inox chống nước IPX7 cực kỳ sắc bén.',
      'Thử cạo trực tiếp dưới vòi nước, lướt êm và ôm sát mọi góc hàm.',
      'Mang lại cảm giác tự tin thoải mái mỗi sáng đi công tác.',
      'Bấm ngay vào giỏ hàng góc trái bên dưới để nhận ưu đãi chính hãng!',
    ].join(' ');

    const totalDurationSec = 18;
    const beats = analyzeScriptBeats(script, totalDurationSec);

    expect(beats).toHaveLength(5);
    const total = beats.reduce((sum, beat) => sum + beat.targetDurationSec, 0);
    expect(total).toBeCloseTo(totalDurationSec, 3);
    expect(beats[0]?.targetStartSec).toBe(0);
    expect(beats.at(-1)?.targetEndSec).toBeCloseTo(totalDurationSec, 3);

    // Contiguous timeline across beats
    for (let i = 1; i < beats.length; i += 1) {
      expect(beats[i]!.targetStartSec).toBeCloseTo(beats[i - 1]!.targetEndSec, 3);
      expect(beats[i]!.beatIndex).toBe(i);
    }

    // Accurately classifies all 5 Vietnamese narrative intents
    expect(beats[0]!.intent).toBe('hook-impact');
    expect(beats[1]!.intent).toBe('product-closeup');
    expect(beats[1]!.matchedKeywords.length).toBeGreaterThan(0);
    expect(beats[2]!.intent).toBe('action-demo');
    expect(beats[2]!.matchedKeywords.length).toBeGreaterThan(0);
    expect(beats[3]!.intent).toBe('lifestyle-benefit');
    expect(beats[3]!.matchedKeywords.length).toBeGreaterThan(0);
    expect(beats[4]!.intent).toBe('cta-closing');
    expect(beats[4]!.matchedKeywords.length).toBeGreaterThan(0);
  });

  it('splits overly long sentences at commas and respects target duration proportions', () => {
    const longScript =
      'Bạn có biết bí quyết chọn quà tặng cho bố, với màn hình LED sắc nét và pin sạc dùng cả tháng, bạn chỉ cần bật lên và lướt nhẹ qua cằm, bấm vào giỏ hàng mua ngay hôm nay.';
    const beats = analyzeScriptBeats(longScript, 15);

    expect(beats.length).toBeGreaterThanOrEqual(3);
    expect(beats.reduce((sum, b) => sum + b.targetDurationSec, 0)).toBeCloseTo(15, 3);
    expect(beats[0]!.intent).toBe('hook-impact');
    expect(beats.at(-1)!.intent).toBe('cta-closing');
    expect(beats.some((b) => b.intent === 'product-closeup')).toBe(true);
  });

  it('classifies standalone intents accurately via Vietnamese keywords', () => {
    expect(classifyBeatIntent('Cận cảnh đầu lưỡi kép 3D và màn hình LED', 1, 5).intent).toBe(
      'product-closeup',
    );
    expect(classifyBeatIntent('Rửa sạch trực tiếp dưới vòi nước khi đang chạy', 2, 5).intent).toBe(
      'action-demo',
    );
    expect(classifyBeatIntent('Món quà tặng bền bỉ êm ái cho người yêu', 3, 5).intent).toBe(
      'lifestyle-benefit',
    );
    expect(classifyBeatIntent('Sở hữu ngay với deal bảo hành chính hãng', 2, 5).intent).toBe(
      'cta-closing',
    );
  });
});
