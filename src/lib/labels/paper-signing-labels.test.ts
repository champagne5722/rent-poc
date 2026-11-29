import { describe, expect, it } from 'vitest';
import { HOST_REFUSALS } from '../paper-signing/host';
import {
  PAPER_FALLBACK_ERROR,
  PAPER_HOST_ERRORS,
  PAPER_NEXT_STEP,
  PAPER_SEAT_STATUS_LABELS,
  PAPER_SIGNING_TEXT,
  PAPER_STAGE_LABELS,
  PAPER_UPLOAD_FIELD_ERRORS,
  SIGNING_METHOD_TEXT,
  confirmationUrl,
  maxMegabytes,
  paperErrorText,
} from './paper-signing-labels';

// 紙本簽署業者端畫面的文字（MIL-250 畫面段甲）。錯誤碼對應集中在一個檔，這裡檢查它與 API 的碼清單一致。

function allStrings(): string[] {
  const out: string[] = [];
  const visit = (value: unknown) => {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  visit(SIGNING_METHOD_TEXT);
  visit(PAPER_STAGE_LABELS);
  visit(PAPER_SEAT_STATUS_LABELS);
  visit(PAPER_NEXT_STEP);
  visit(PAPER_HOST_ERRORS);
  for (const value of Object.values(PAPER_SIGNING_TEXT)) {
    visit(typeof value === 'function' ? (value as (...args: number[]) => string)(2, 3) : value);
  }
  visit(PAPER_UPLOAD_FIELD_ERRORS.fileRequired);
  visit(PAPER_UPLOAD_FIELD_ERRORS.fileTooLarge(10));
  return out;
}

describe('錯誤碼對應', () => {
  it('API 的每個拒絕碼都有固定文字，沒有多的碼', () => {
    expect(Object.keys(PAPER_HOST_ERRORS).sort()).toEqual(Object.keys(HOST_REFUSALS).sort());
  });

  it('有碼用碼的文字，不顯示伺服器的原文', () => {
    expect(paperErrorText(409, 'scan_already_uploaded')).toBe(PAPER_HOST_ERRORS.scan_already_uploaded);
    expect(paperErrorText(409, 'scan_already_uploaded')).toContain('撤回');
    expect(paperErrorText(409, 'scan_already_uploaded')).toContain('複製成新草稿');
  });

  it('沒有碼或碼不認得：依狀態碼，最後用後備句', () => {
    expect(paperErrorText(0, null)).toContain('無法連線');
    expect(paperErrorText(401, null)).toContain('登入');
    expect(paperErrorText(403, null)).toContain('沒有權限');
    expect(paperErrorText(404, 'nope')).toContain('找不到');
    expect(paperErrorText(500, null)).toBe(PAPER_FALLBACK_ERROR);
    // 原型鏈上的名稱不是碼
    expect(paperErrorText(500, 'toString')).toBe(PAPER_FALLBACK_ERROR);
  });
});

describe('用詞', () => {
  it('不用「電子簽署」「已簽署」稱呼確認，也沒有舊用詞', () => {
    for (const text of allStrings()) {
      expect(text, text).not.toMatch(/電子簽署|已簽署|產權錨點|物件清單|房源|代管方/);
    }
  });

  it('每句 40 字以內', () => {
    for (const text of allStrings()) {
      for (const sentence of text.split(/[。！？]/)) {
        expect(sentence.length, sentence).toBeLessThanOrEqual(40);
      }
    }
  });

  it('階段用「待上傳掃描檔」與「待對方確認」，確認用「對方已確認」', () => {
    expect(PAPER_STAGE_LABELS.awaiting_scan).toBe('待上傳掃描檔');
    expect(PAPER_STAGE_LABELS.awaiting_confirmation).toBe('待對方確認');
    expect(PAPER_SIGNING_TEXT.seatsSummary(1, 2)).toBe('對方已確認 1 位，共 2 位。');
    expect(PAPER_STAGE_LABELS.completed).toContain('對方已全部確認');
  });

  it('席位狀態有五種，對應決定 7 的文字', () => {
    expect(PAPER_SEAT_STATUS_LABELS).toEqual({
      no_link: '沒有連結',
      pending: '待確認',
      expired: '已過期',
      confirmed: '已確認',
      declined: '已否認',
    });
  });

  it('選紙本的說明是列印、雙方簽章、上傳掃描檔三步，並寫明平台不寄信', () => {
    expect(SIGNING_METHOD_TEXT.paperSteps).toHaveLength(3);
    expect(SIGNING_METHOD_TEXT.paperSteps[0]).toContain('列印');
    expect(SIGNING_METHOD_TEXT.paperSteps[1]).toContain('簽章');
    expect(SIGNING_METHOD_TEXT.paperSteps[2]).toContain('上傳掃描檔');
    expect(SIGNING_METHOD_TEXT.paperNoMail).toContain('平台不寄信');
  });

  it('連結只顯示一次的提示寫明現在複製並交給對方', () => {
    expect(PAPER_SIGNING_TEXT.linksOnce).toBe('連結只顯示這一次，請現在複製並交給對方。');
  });
});

describe('純函式', () => {
  it('確認連結的完整網址是目前的網域加站內路徑', () => {
    expect(confirmationUrl('https://rent.example.com', '/confirm/abc')).toBe('https://rent.example.com/confirm/abc');
    expect(confirmationUrl('https://rent.example.com/', 'confirm/abc')).toBe('https://rent.example.com/confirm/abc');
  });

  it('檔案上限換成 MB', () => {
    expect(maxMegabytes(10 * 1024 * 1024)).toBe(10);
  });
});
