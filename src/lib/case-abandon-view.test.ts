import { describe, expect, it } from 'vitest';
import { LEASE_CASE_STATES, MANAGEMENT_CASE_STATES, type CaseState } from './cases';
import { abandonPanelView, type AbandonViewInput } from './case-abandon-view';
import { ABANDON_ACTION_LABEL, abandonErrorText, CASE_ABANDON_TEXT } from './labels/case-abandon-labels';

// 放棄案件區段的顯示條件與文字（MIL-253）。

const base: AbandonViewInput = { state: 'draft', isHost: true, readOnly: false, canAbandon: true, abandonNeedsWithdraw: false };
const ALL_STATES = [...new Set<CaseState>([...LEASE_CASE_STATES, ...MANAGEMENT_CASE_STATES])];

describe('顯示條件', () => {
  it('草稿、主辦組織、有權限：顯示按鈕版', () => {
    expect(abandonPanelView(base)).toEqual({ mode: 'abandon' });
  });

  it('草稿但沒有權限（viewer、屋主）：不顯示', () => {
    expect(abandonPanelView({ ...base, canAbandon: false })).toBeNull();
  });

  it('簽署中、有權限的人（只差狀態）：只顯示順序說明', () => {
    expect(abandonPanelView({ ...base, state: 'signing', canAbandon: false, abandonNeedsWithdraw: true })).toEqual({ mode: 'withdraw_first' });
  });

  it('簽署中、沒有權限的人：不顯示', () => {
    expect(abandonPanelView({ ...base, state: 'signing', canAbandon: false, abandonNeedsWithdraw: false })).toBeNull();
  });

  it('唯讀的案件成員版本與非主辦組織：一律不顯示，即使旗標是 true', () => {
    expect(abandonPanelView({ ...base, readOnly: true })).toBeNull();
    expect(abandonPanelView({ ...base, isHost: false })).toBeNull();
    expect(abandonPanelView({ ...base, state: 'signing', canAbandon: false, abandonNeedsWithdraw: true, readOnly: true })).toBeNull();
  });

  it('其他狀態一律不顯示', () => {
    for (const state of ALL_STATES.filter((s) => s !== 'draft' && s !== 'signing')) {
      expect(abandonPanelView({ ...base, state }), state).toBeNull();
    }
  });

  it('按鈕版只在草稿，順序說明只在簽署中', () => {
    expect(abandonPanelView({ ...base, state: 'signing' })).toBeNull();
    expect(abandonPanelView({ ...base, abandonNeedsWithdraw: true })).toEqual({ mode: 'abandon' });
  });
});

describe('文字', () => {
  it('名稱是「放棄案件」，確認視窗寫明唯讀、不能復原、合約不刪除、從物件建立新案件', () => {
    expect(ABANDON_ACTION_LABEL).toBe('放棄案件');
    expect(CASE_ABANDON_TEXT.confirmBody).toContain('唯讀');
    expect(CASE_ABANDON_TEXT.confirmBody).toContain('不能復原');
    expect(CASE_ABANDON_TEXT.confirmBody).toContain('合約不會刪除');
    expect(CASE_ABANDON_TEXT.confirmBody).toContain('從物件建立新的案件');
  });

  it('簽署中的說明寫明順序：先撤回送簽，回到草稿後才能放棄', () => {
    expect(CASE_ABANDON_TEXT.signingOrder).toContain('撤回送簽');
    expect(CASE_ABANDON_TEXT.signingOrder).toContain('回到草稿');
  });

  it('每一句不超過 40 字', () => {
    for (const text of Object.values(CASE_ABANDON_TEXT)) {
      for (const sentence of text.split(/[。]/).filter(Boolean)) expect(sentence.length, sentence).toBeLessThanOrEqual(40);
    }
  });

  it('錯誤文字：依狀態碼對照，409 帶入伺服器說明，沒有說明時用固定文字', () => {
    expect(abandonErrorText(0, null)).toContain('網路連線失敗');
    expect(abandonErrorText(404, null)).toContain('找不到這個案件');
    expect(abandonErrorText(409, 'wrong_state', '簽署中的案件必須先撤回送簽，回到草稿後才能放棄')).toContain('必須先撤回送簽');
    expect(abandonErrorText(409, 'wrong_state')).toContain('案件已不在草稿');
    expect(abandonErrorText(500, null)).toBe('放棄失敗，請稍後再試。');
  });
});
