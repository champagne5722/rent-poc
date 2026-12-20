import { describe, expect, it } from 'vitest';
import { LEASE_CASE_STATES, MANAGEMENT_CASE_STATES, type CaseState } from './cases';
import { abandonPanelView, type AbandonViewInput } from './case-abandon-view';
import { ABANDON_ACTION_LABEL, abandonErrorText, CASE_ABANDON_TEXT } from './labels/case-abandon-labels';

// 放棄案件區段的顯示條件與文字（MIL-253）。

const base: AbandonViewInput = { state: 'draft', isHost: true, readOnly: false, canAbandon: true, abandonBlocker: null };
const ALL_STATES = [...new Set<CaseState>([...LEASE_CASE_STATES, ...MANAGEMENT_CASE_STATES])];

describe('顯示條件', () => {
  it('草稿、主辦組織、有權限：顯示按鈕版', () => {
    expect(abandonPanelView(base)).toEqual({ mode: 'abandon', draft: true });
  });

  it('沒有權限（viewer、屋主）：不顯示', () => {
    expect(abandonPanelView({ ...base, canAbandon: false })).toBeNull();
    expect(abandonPanelView({ ...base, state: 'signing', canAbandon: false })).toBeNull();
  });

  it('簽署中、還有文件在簽：只顯示順序說明', () => {
    expect(abandonPanelView({ ...base, state: 'signing', abandonBlocker: 'document_in_signing' })).toEqual({ mode: 'withdraw_first' });
  });

  it('簽署中、沒有文件在簽而且契約沒有簽完：顯示按鈕版', () => {
    expect(abandonPanelView({ ...base, state: 'signing' })).toEqual({ mode: 'abandon', draft: false });
  });

  it('簽署中、契約已簽完而另一份文件沒有完成：要確認雙方已同意終止（#855）', () => {
    expect(abandonPanelView({ ...base, state: 'signing', abandonBlocker: 'completed_contract_needs_agreement' })).toEqual({ mode: 'abandon_completed' });
  });

  it('唯讀的案件成員版本與非主辦組織：一律不顯示', () => {
    expect(abandonPanelView({ ...base, readOnly: true })).toBeNull();
    expect(abandonPanelView({ ...base, isHost: false })).toBeNull();
    expect(abandonPanelView({ ...base, state: 'signing', abandonBlocker: 'document_in_signing', readOnly: true })).toBeNull();
  });

  it('其他狀態一律不顯示', () => {
    for (const state of ALL_STATES.filter((s) => s !== 'draft' && s !== 'signing')) {
      expect(abandonPanelView({ ...base, state, abandonBlocker: 'wrong_state' }), state).toBeNull();
    }
  });
});

describe('文字', () => {
  it('名稱是「放棄案件」，確認視窗寫明唯讀、不能復原、從物件建立新案件；合約不終止也不刪除另寫（#1049）', () => {
    expect(ABANDON_ACTION_LABEL).toBe('放棄案件');
    expect(CASE_ABANDON_TEXT.confirmBody).toContain('唯讀');
    expect(CASE_ABANDON_TEXT.confirmBody).toContain('不能復原');
    expect(CASE_ABANDON_TEXT.notTerminate).toBe('放棄案件不終止合約，也不刪除案件底下的合約。');
    expect(CASE_ABANDON_TEXT.confirmBody).toContain('從物件建立新的案件');
  });

  it('還有文件在簽的說明寫明順序：先撤回，才能放棄', () => {
    expect(CASE_ABANDON_TEXT.signingOrder).toContain('先撤回送簽');
  });

  it('每一句不超過 40 字', () => {
    for (const text of Object.values(CASE_ABANDON_TEXT)) {
      for (const sentence of text.split(/[。]/).filter(Boolean)) expect(sentence.length, sentence).toBeLessThanOrEqual(40);
    }
  });

  it('錯誤文字：依狀態碼對照，409 帶入伺服器說明，沒有說明時用固定文字', () => {
    expect(abandonErrorText(0, null)).toContain('網路連線失敗');
    expect(abandonErrorText(404, null)).toContain('找不到這個案件');
    expect(abandonErrorText(409, 'wrong_state', '只有草稿或簽署中的案件能放棄')).toContain('只有草稿或簽署中的案件能放棄');
    expect(abandonErrorText(409, 'wrong_state')).toContain('案件已生效或已結束');
    expect(abandonErrorText(500, null)).toBe('放棄失敗，請稍後再試。');
  });
});
