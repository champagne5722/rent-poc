import { describe, expect, it } from 'vitest';
import { createPdfWriter } from './pdf';

// 避頭點的斷行（#862）。英數字排在行首時，這個字型的字距會變寬而超出表格，所以英數字不得排在行首。

describe('strictWrap', () => {
  const TEXT = '混凝土中最大水溶性氯離子含量參照 CNS 3090 檢測標準，容許值含量為 0.15 ㎏/m3。（事由見附註）□有＿＿＿件';

  it('每一行都放得下，行首不是英數字、不是收尾標點，底線不拆開，文字不變', async () => {
    const w = await createPdfWriter();
    for (let width = 70; width <= 260; width += 7) {
      const lines = w.strictWrap(TEXT, 10, width);
      expect(lines.join('')).toBe(TEXT);
      for (const [i, line] of lines.entries()) {
        expect(w.font.widthOfTextAtSize(line, 10)).toBeLessThanOrEqual(width);
        if (i > 0) expect(line).not.toMatch(/^[\x20-\x7e，。、；：？）」＿]/);
      }
    }
  });

  it('換行符號照樣斷行，放不下的英數字串硬斷', async () => {
    const w = await createPdfWriter();
    expect(w.strictWrap('甲\n\n乙', 10, 100)).toEqual(['甲', '', '乙']);
    expect(w.strictWrap('a'.repeat(100), 10, 60).length).toBeGreaterThan(1);
  });
});
