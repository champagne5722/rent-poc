import { describe, expect, it } from 'vitest';
import { LEASE_CASE_STATES, MANAGEMENT_CASE_STATES, type CaseState } from './cases';
import { hasActionableSection, releasePanelView, showOwnerSettlement, showTerminatePanel, type MandateEndViewInput } from './mandate-end-view';

// 終止委託、結束此案件與屋主結算的顯示條件（MIL-245、MIL-246 畫面段）。

const base: MandateEndViewInput = {
  caseKind: 'lease',
  businessType: 'managed',
  state: 'active',
  isHost: false,
  canTerminate: false,
  canRelease: true,
  mandateEnded: true,
};
const ALL_STATES = [...new Set<CaseState>([...LEASE_CASE_STATES, ...MANAGEMENT_CASE_STATES])];

describe('終止委託區段', () => {
  const mgmt: MandateEndViewInput = { ...base, caseKind: 'management', businessType: null, canTerminate: true, canRelease: false, mandateEnded: false };

  it('委託管理案件在生效中、有權限：顯示（業者與屋主都一樣，不看 isHost 與唯讀）', () => {
    expect(showTerminatePanel({ ...mgmt, isHost: true })).toBe(true);
    expect(showTerminatePanel({ ...mgmt, isHost: false })).toBe(true);
  });

  it('沒有權限不顯示', () => {
    expect(showTerminatePanel({ ...mgmt, canTerminate: false })).toBe(false);
  });

  it('只有生效中顯示：其他狀態都不顯示', () => {
    for (const state of ALL_STATES.filter((s) => s !== 'active')) expect(showTerminatePanel({ ...mgmt, state }), state).toBe(false);
  });

  it('租賃案件不顯示，即使旗標是 true', () => {
    expect(showTerminatePanel({ ...mgmt, caseKind: 'lease', businessType: 'managed' })).toBe(false);
    expect(showTerminatePanel({ ...mgmt, caseKind: 'master_lease' })).toBe(false);
  });
});

describe('結束此案件區段', () => {
  it('屋主頁：代管租賃案件在生效中或退租中、委託已無效、有權限：owner', () => {
    expect(releasePanelView(base)).toEqual({ mode: 'owner' });
    expect(releasePanelView({ ...base, state: 'move_out' })).toEqual({ mode: 'owner' });
  });

  it('屋主頁沒有權限：不顯示', () => {
    expect(releasePanelView({ ...base, canRelease: false })).toBeNull();
  });

  it('委託仍然有效：兩邊都不顯示', () => {
    expect(releasePanelView({ ...base, mandateEnded: false })).toBeNull();
    expect(releasePanelView({ ...base, isHost: true, mandateEnded: false })).toBeNull();
  });

  it('主辦組織頁：顯示「待屋主處理」，只有有權限的人有按鈕，沒有權限的人也看得到說明', () => {
    expect(releasePanelView({ ...base, isHost: true, canRelease: true })).toEqual({ mode: 'host', canRelease: true });
    expect(releasePanelView({ ...base, isHost: true, canRelease: false })).toEqual({ mode: 'host', canRelease: false });
  });

  it('只有生效中與退租中顯示', () => {
    for (const state of ALL_STATES.filter((s) => s !== 'active' && s !== 'move_out')) {
      expect(releasePanelView({ ...base, state }), state).toBeNull();
      expect(releasePanelView({ ...base, state, isHost: true }), state).toBeNull();
    }
  });

  it('不是代管租賃案件不顯示：自管、包租、轉租、委託管理', () => {
    expect(releasePanelView({ ...base, businessType: 'self_managed' })).toBeNull();
    expect(releasePanelView({ ...base, businessType: null })).toBeNull();
    for (const caseKind of ['master_lease', 'sublease', 'management']) expect(releasePanelView({ ...base, caseKind })).toBeNull();
  });
});

describe('包租案件的結束此案件區段（MIL-257）', () => {
  const master: MandateEndViewInput = { ...base, caseKind: 'master_lease', businessType: null, mandateEnded: false, masterLeaseRelease: 'ok' };

  it('屋主頁、旗標 ok：能結束，沒有阻擋原因', () => {
    expect(releasePanelView(master)).toEqual({ mode: 'owner_master_lease', blocked: null });
  });

  it('屋主頁、旗標是原因：顯示區段，帶原因', () => {
    expect(releasePanelView({ ...master, masterLeaseRelease: 'term_not_ended' })).toEqual({ mode: 'owner_master_lease', blocked: 'term_not_ended' });
    expect(releasePanelView({ ...master, masterLeaseRelease: 'sublease_in_progress' })).toEqual({ mode: 'owner_master_lease', blocked: 'sublease_in_progress' });
  });

  it('旗標是 null 或沒傳：不顯示', () => {
    expect(releasePanelView({ ...master, masterLeaseRelease: null })).toBeNull();
    expect(releasePanelView({ ...master, masterLeaseRelease: undefined })).toBeNull();
  });

  it('主辦組織（業者）的頁面不顯示，即使旗標是 ok', () => {
    expect(releasePanelView({ ...master, isHost: true })).toBeNull();
  });

  it('只有生效中、退租中與結算中顯示', () => {
    for (const state of ALL_STATES) {
      const shown = releasePanelView({ ...master, state }) !== null;
      expect(shown, state).toBe(state === 'active' || state === 'move_out' || state === 'settling');
    }
  });

  it('委託已無效的旗標不影響包租案件', () => {
    expect(releasePanelView({ ...master, mandateEnded: true })).toEqual({ mode: 'owner_master_lease', blocked: null });
  });

  it('代管租賃的既有結果不變：有旗標也不改成包租的樣子', () => {
    expect(releasePanelView({ ...base, masterLeaseRelease: 'ok' })).toEqual({ mode: 'owner' });
    expect(releasePanelView({ ...base, isHost: true, masterLeaseRelease: 'ok' })).toEqual({ mode: 'host', canRelease: true });
    expect(releasePanelView({ ...base, caseKind: 'sublease', businessType: null, masterLeaseRelease: 'ok' })).toBeNull();
  });
});

describe('屋主的系統外結算', () => {
  const settling: MandateEndViewInput = { ...base, state: 'settling' };

  it('屋主頁、代管租賃案件、結算中、委託已無效：顯示', () => {
    expect(showOwnerSettlement(settling)).toBe(true);
  });

  it('委託仍然有效、不在結算中、主辦組織頁、別的案件種類：不顯示', () => {
    expect(showOwnerSettlement({ ...settling, mandateEnded: false })).toBe(false);
    for (const state of ALL_STATES.filter((s) => s !== 'settling')) expect(showOwnerSettlement({ ...settling, state }), state).toBe(false);
    expect(showOwnerSettlement({ ...settling, isHost: true })).toBe(false);
    expect(showOwnerSettlement({ ...settling, businessType: 'self_managed' })).toBe(false);
    expect(showOwnerSettlement({ ...settling, caseKind: 'management', businessType: null })).toBe(false);
  });
});

describe('頁首標籤：唯讀或檢視', () => {
  it('頁上有能操作的區段時是檢視', () => {
    expect(hasActionableSection(base)).toBe(true);
    expect(hasActionableSection({ ...base, state: 'settling' })).toBe(true);
    expect(hasActionableSection({ ...base, caseKind: 'management', businessType: null, canTerminate: true, canRelease: false, mandateEnded: false })).toBe(true);
  });

  it('包租案件：能結束時是檢視，只有原因或沒有旗標時是唯讀（MIL-257）', () => {
    const master: MandateEndViewInput = { ...base, caseKind: 'master_lease', businessType: null, mandateEnded: false, masterLeaseRelease: 'ok' };
    expect(hasActionableSection(master)).toBe(true);
    expect(hasActionableSection({ ...master, masterLeaseRelease: 'term_not_ended' })).toBe(false);
    expect(hasActionableSection({ ...master, masterLeaseRelease: 'sublease_in_progress' })).toBe(false);
    expect(hasActionableSection({ ...master, masterLeaseRelease: null })).toBe(false);
    expect(hasActionableSection({ ...master, isHost: true })).toBe(false);
  });

  it('沒有能操作的區段時是唯讀：委託有效、沒有權限、已結案、主辦組織的說明（沒有按鈕不算）', () => {
    expect(hasActionableSection({ ...base, mandateEnded: false })).toBe(false);
    expect(hasActionableSection({ ...base, canRelease: false })).toBe(false);
    expect(hasActionableSection({ ...base, state: 'closed' })).toBe(false);
    expect(hasActionableSection({ ...base, isHost: true })).toBe(false);
  });
});
