import { describe, expect, it } from 'vitest';
import { CONFIRM_BUTTON_LABEL, DECLINE_BUTTON_LABEL, formatSignedOn, gateHint, reasonLabel, reviewPrompt, seatLine } from './screen-texts';

describe('紙本簽署確認頁的畫面文字', () => {
  it('句子照現行畫面的寫法', () => {
    expect(seatLine('承租人')).toBe('你是這份契約的承租人。');
    expect(gateHint()).toBe('勾選「我已閱讀個人資料告知」後，才能按下按鈕。');
    expect(reviewPrompt('confirmed')).toBe(`你要記錄「${CONFIRM_BUTTON_LABEL}」嗎？送出後不能更改。`);
    expect(reviewPrompt('declined')).toBe(`你要記錄「${DECLINE_BUTTON_LABEL}」嗎？送出後不能更改。`);
    expect(reasonLabel()).toBe('原因（選填，200 字以內）');
  });
  it('簽署日寫成年月日，格式不符時照原文', () => {
    expect(formatSignedOn('2026-11-01')).toBe('2026 年 11 月 1 日');
    expect(formatSignedOn('不是日期')).toBe('不是日期');
  });
});
