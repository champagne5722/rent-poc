import { describe, expect, it } from 'vitest';
import { TERMINATE_CONSEQUENCE_NOTICE } from '../mandate-terminate-rules';
import { CASE_RELEASE_TEXT, MANDATE_TERMINATE_TEXT, RELEASE_ACTION_LABEL, releaseErrorText, terminateErrorText } from './mandate-end-labels';

// 終止委託與結束此案件的文字（MIL-245、MIL-246 畫面段）。

const allStrings = (obj: Record<string, unknown>): string[] => Object.values(obj).filter((v): v is string => typeof v === 'string');

describe('用詞', () => {
  it('固定名稱是「結束此案件」，終止的確認視窗與主辦組織的說明都用它', () => {
    expect(RELEASE_ACTION_LABEL).toBe('結束此案件');
    expect(CASE_RELEASE_TEXT.title).toBe('結束此案件');
    expect(CASE_RELEASE_TEXT.submit).toBe('結束此案件');
    expect(MANDATE_TERMINATE_TEXT.confirmBody).toContain('「結束此案件」');
    expect(CASE_RELEASE_TEXT.hostLead).toContain('「結束此案件」');
  });

  it('終止的確認視窗沿用規則檔的後果說明，再加上不能復原與底下租賃案件的去向', () => {
    expect(MANDATE_TERMINATE_TEXT.confirmBody.startsWith(TERMINATE_CONSEQUENCE_NOTICE)).toBe(true);
    expect(MANDATE_TERMINATE_TEXT.confirmBody).toContain('續約');
  });

  it('文字不用破折號，款項與押金的交付寫在系統外。舊用詞由 raw-text-terms.lint.test.ts 與 legacy-terms.lint.test.ts 掃描', () => {
    const texts = [...allStrings(MANDATE_TERMINATE_TEXT), ...allStrings(CASE_RELEASE_TEXT)];
    expect(texts.length).toBeGreaterThan(15);
    for (const text of texts) expect(text).not.toMatch(/[—–]/);
    expect(CASE_RELEASE_TEXT.confirmBody).toContain('在系統外');
  });

  it('每句 40 字以內（STE）', () => {
    const texts = [...allStrings(MANDATE_TERMINATE_TEXT), ...allStrings(CASE_RELEASE_TEXT)];
    for (const text of texts) {
      for (const sentence of text.split('。').filter(Boolean)) expect([...sentence].length, sentence).toBeLessThanOrEqual(40);
    }
  });
});

describe('終止失敗的固定文字', () => {
  it('409 wrong_state、404 與 403、網路失敗、保底', () => {
    expect(terminateErrorText(409, 'wrong_state')).toContain('案件不在生效中');
    expect(terminateErrorText(404, null)).toContain('找不到這個案件');
    expect(terminateErrorText(403, null)).toContain('找不到這個案件');
    expect(terminateErrorText(0, null)).toContain('網路連線失敗');
    expect(terminateErrorText(500, null)).toContain('終止失敗');
  });

  it('400 顯示伺服器的欄位檢查說明，沒有說明時用保底', () => {
    expect(terminateErrorText(400, null, '請填寫終止原因')).toBe('請填寫終止原因');
    expect(terminateErrorText(400, null)).toContain('終止失敗');
  });

  it('每一種失敗都提醒輸入的原因還在，或是不需要提醒', () => {
    expect(terminateErrorText(0, null)).toContain('原因還在');
    expect(terminateErrorText(500, null)).toContain('原因還在');
  });
});

describe('結束失敗的固定文字', () => {
  it('409 mandate_still_valid 與 wrong_state 是兩句不同的話', () => {
    const valid = releaseErrorText(409, 'mandate_still_valid');
    const wrong = releaseErrorText(409, 'wrong_state');
    expect(valid).toBe('委託仍然有效，由業者照常處理。');
    expect(wrong).toBe('案件目前的狀態不能結束。請重新整理頁面確認案件狀態。');
    expect(valid).not.toBe(wrong);
  });

  it('包租案件的兩個 409 各有固定文字，不帶案件編號與數量（MIL-257）', () => {
    expect(releaseErrorText(409, 'master_lease_term_not_ended')).toBe('包租合約的租期還沒有屆滿。租期最後一天的隔天起才能結束案件。');
    expect(releaseErrorText(409, 'sublease_in_progress')).toBe('這個物件還有進行中的轉租案件。請等業者處理轉租案件後再結束。');
  });

  it('包租案件的說明與確認視窗內文（MIL-257）', () => {
    expect(CASE_RELEASE_TEXT.masterLeaseReady).toBe('包租合約的租期已經屆滿，這個物件也沒有進行中的轉租案件。你能在這裡記錄案件已經結束。');
    expect(CASE_RELEASE_TEXT.masterLeaseConfirmBody).toBe('結束後案件變成唯讀，不能復原。房屋的返還、款項與押金的交付在系統外處理。');
  });

  it('404、403、網路失敗、保底', () => {
    expect(releaseErrorText(404, null)).toContain('找不到這個案件');
    expect(releaseErrorText(403, null)).toContain('找不到這個案件');
    expect(releaseErrorText(0, null)).toContain('網路連線失敗');
    expect(releaseErrorText(500, null)).toBe('結束失敗，請稍後再試。');
  });

  it('待取消的應收期別、終止日用不了（#1784）：顯示伺服器的訊息（哪幾期、收了多少、誰可以取消、去哪裡按）', () => {
    const server = '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），上面已經收了 60,000 元租金。你可以取消：請先在這個案件的「取消終止日之後的應收期別」按「取消應收期別」，再結束此案件';
    expect(releaseErrorText(409, 'periods_pending_cancellation', server)).toBe(`${server}。`);
    expect(releaseErrorText(409, 'termination_date_unusable', '案件記下的終止日用不了')).toBe('案件記下的終止日用不了。');
    // 沒有訊息時的保底仍然說得出要做什麼
    expect(releaseErrorText(409, 'periods_pending_cancellation')).toBe('終止日之後還有沒取消的應收期別。請先取消應收期別，再結束此案件。');
  });

  it('沒有碼的 409 走保底，不誤報成別的原因', () => {
    expect(releaseErrorText(409, null)).toBe('結束失敗，請稍後再試。');
  });
});
