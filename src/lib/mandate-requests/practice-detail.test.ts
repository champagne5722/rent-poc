import { describe, expect, it } from 'vitest';
import type { MandateRequestStatus, PracticeMandateRequest, PracticeRequestCase, PracticeRequestPrincipal, PracticeRequestUnit, PracticeRequestUnitMark } from '../types';
import {
  draftFailure,
  draftState,
  hasManagementEntry,
  lettingEntry,
  managementEntry,
  masterLeaseEntry,
  practiceActions,
  practiceMainSections,
  PRINCIPAL_UNAVAILABLE_TEXT,
  showUnitsSection,
  unitRows,
} from './practice-detail';

// 業者申請詳情的純函式（MIL-210 畫面段）：受託的租賃單位、擬約入口的狀態、擬約失敗的去向。

const REQUEST_ID = '01JD3X7Z5K8M2N4P6Q8R0S2T4V';
const unit = (n: number): PracticeRequestUnit => ({ property_id: `01JD3X7Z5K8M2N4P6Q8R0S2T4${n}`, rental_unit_id: `U${n}`, name: `地址 ${n}`, address: `台北市大安區 ${n} 號` });
const GRANTED: PracticeRequestPrincipal = { access: 'granted', display_name: '王先生', email: 'wang@example.com' };
const UNAVAILABLE: PracticeRequestPrincipal = { access: 'unavailable' };
const HIDDEN: PracticeRequestPrincipal = { access: 'hidden' };

const request = (extra: Partial<Pick<PracticeMandateRequest, 'id' | 'kind' | 'status' | 'units'>> = {}) => ({
  id: REQUEST_ID,
  kind: 'management' as const,
  status: 'accepted' as const,
  units: [unit(1)],
  ...extra,
});
const kase = (extra: Partial<PracticeRequestCase> = {}): PracticeRequestCase => ({ id: 'CASE1', case_kind: 'management', state: 'draft', property_id: null, ...extra });

describe('受託的租賃單位', () => {
  const marks: PracticeRequestUnitMark[] = [
    { rental_unit_id: 'U1', building_no: '1234', rights: { kind: 'whole' } },
    { rental_unit_id: 'U2', building_no: '1235', rights: { kind: 'share', num: 1, den: 3 } },
    { rental_unit_id: 'U3', building_no: null, rights: null },
  ];

  it('逐單位列名稱、地址、建號與權利範圍：全部、N分之M、未核對', () => {
    const rows = unitRows([unit(1), unit(2), unit(3), unit(4)], marks);
    expect(rows.map((r) => [r.name, r.buildingNo, r.rightsText])).toEqual([
      ['地址 1', '1234', '全部'],
      ['地址 2', '1235', '3分之1'],
      ['地址 3', '—', '未核對'],
      ['地址 4', '—', '未核對'],
    ]);
  });

  it('只有已接受或已完成而且有租賃單位的申請顯示這一區', () => {
    expect(showUnitsSection(request())).toBe(true);
    expect(showUnitsSection(request({ status: 'completed' }))).toBe(true);
    expect(showUnitsSection(request({ units: [] }))).toBe(false);
    for (const status of ['pending_owner', 'pending_practice', 'declined', 'withdrawn', 'ended', 'expired'] as const) expect(showUnitsSection(request({ status })), status).toBe(false);
  });
});

describe('擬約入口的狀態', () => {
  const state = (extra: Parameters<typeof request>[0], canDraft: boolean, principal: PracticeRequestPrincipal) => draftState({ request: request(extra), canDraft, principal });

  it('已接受、有租賃單位、能擬約、讀得到委託人：ready', () => {
    expect(state({}, true, GRANTED)).toBe('ready');
  });

  it('讀不到委託人：principal_unavailable，文字是「屋主還沒有同意資料告知，不能擬約」', () => {
    expect(state({}, true, UNAVAILABLE)).toBe('principal_unavailable');
    expect(PRINCIPAL_UNAVAILABLE_TEXT).toBe('屋主還沒有同意資料告知，不能擬約。');
  });

  it('viewer：no_permission，不論讀不讀得到委託人', () => {
    expect(state({}, false, HIDDEN)).toBe('no_permission');
    expect(state({}, false, UNAVAILABLE)).toBe('no_permission');
  });

  it('已接受但租賃單位是空的（申請失效、屋主賣掉房子）：invalid', () => {
    expect(state({ units: [] }, true, UNAVAILABLE)).toBe('invalid');
    expect(state({ units: [] }, false, HIDDEN)).toBe('invalid');
  });

  it('不是已接受：none', () => {
    for (const status of ['pending_owner', 'pending_practice', 'declined', 'withdrawn', 'ended', 'completed', 'expired'] as const) expect(state({ status }, true, GRANTED), status).toBe('none');
  });
});

describe('委託管理申請的擬約按鈕', () => {
  const entry = (extra: Parameters<typeof request>[0], cases: PracticeRequestCase[], canDraft = true, principal: PracticeRequestPrincipal = GRANTED) =>
    managementEntry({ request: request(extra), cases, canDraft, principal });

  it('沒有案件：ready，沒有前往案件的連結', () => {
    expect(entry({}, [])).toEqual({ state: 'ready', caseId: null });
  });

  it('已有委託管理案件：改顯示前往案件，不再是 ready', () => {
    expect(entry({}, [kase()])).toEqual({ state: 'ready', caseId: 'CASE1' });
  });

  it('終止的案件不算：仍然能擬約', () => {
    expect(entry({}, [kase({ state: 'aborted' })])).toEqual({ state: 'ready', caseId: null });
  });

  it('申請已完成：只有前往案件，沒有建立', () => {
    expect(entry({ status: 'completed' }, [kase({ state: 'active' })])).toEqual({ state: 'none', caseId: 'CASE1' });
    expect(entry({ status: 'completed' }, [])).toEqual({ state: 'none', caseId: null });
  });

  it('住宅包租申請沒有這顆按鈕', () => {
    expect(entry({ kind: 'master_lease' }, [])).toEqual({ state: 'none', caseId: null });
  });
});

describe('住宅包租申請逐租賃單位擬約', () => {
  const marks: PracticeRequestUnitMark[] = [];
  const units = [unit(1), unit(2), unit(3)];
  const entry = (cases: PracticeRequestCase[], canDraft = true, principal: PracticeRequestPrincipal = GRANTED, extra: Parameters<typeof request>[0] = {}) =>
    masterLeaseEntry({ request: request({ kind: 'master_lease', units, ...extra }), cases, marks, canDraft, principal });

  it('每個單位一列，各自連到新版資產詳情並開建立對話框，網址帶申請 ID（#948）', () => {
    const { state, rows } = entry([]);
    expect(state).toBe('ready');
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.caseId).toBeNull();
      expect(row.draftHref).toBe(`/properties/${row.propertyId}?tab=cases&create=master_lease&request=${REQUEST_ID}`);
    }
  });

  it('已有該單位的包租案件：那一列改顯示前往案件，其他單位仍能擬約', () => {
    const { rows } = entry([kase({ id: 'C2', case_kind: 'master_lease', property_id: units[1]!.property_id })]);
    expect(rows.map((r) => [r.caseId, r.draftHref !== null])).toEqual([
      [null, true],
      ['C2', false],
      [null, true],
    ]);
  });

  it('別的單位或別的種類的案件不影響這一列', () => {
    const { rows } = entry([kase({ case_kind: 'management' }), kase({ id: 'C3', case_kind: 'master_lease', property_id: 'OTHER' })]);
    expect(rows.every((r) => r.caseId === null)).toBe(true);
  });

  it('讀不到委託人、viewer、已失效：沒有任何擬約連結', () => {
    for (const result of [entry([], true, UNAVAILABLE), entry([], false, HIDDEN), entry([], true, GRANTED, { units: [] })]) {
      expect(result.rows.every((r) => r.draftHref === null)).toBe(true);
    }
    expect(entry([], true, UNAVAILABLE).state).toBe('principal_unavailable');
    expect(entry([], false, HIDDEN).state).toBe('no_permission');
  });

  it('委託管理申請沒有逐單位入口', () => {
    expect(masterLeaseEntry({ request: request({ kind: 'management', units }), cases: [], marks, canDraft: true, principal: GRANTED })).toEqual({ state: 'none', rows: [] });
  });
});

describe('擬約失敗的去向', () => {
  it('source_request_invalid 與 request_principal_unavailable：伺服端的固定訊息、回到申請、重新載入', () => {
    for (const code of ['source_request_invalid', 'request_principal_unavailable']) {
      expect(draftFailure(code, '讀不到申請的屋主資料，請屋主到申請頁完成告知的同意', REQUEST_ID)).toEqual({
        message: '讀不到申請的屋主資料，請屋主到申請頁完成告知的同意',
        reloads: true,
        next: { href: `/requests/${REQUEST_ID}`, label: '回到申請' },
      });
    }
  });

  it('其餘的碼沿用建案的下一步，不重新載入', () => {
    expect(draftFailure('practice_entity_not_verified', '貴公司尚未通過驗證', REQUEST_ID)).toEqual({
      message: '貴公司尚未通過驗證',
      reloads: false,
      next: { href: '/practice', label: '前往執業主體頁' },
    });
    expect(draftFailure('no_signable_manager', 'x', REQUEST_ID).next?.href).toBe('/practice');
    expect(draftFailure('property_not_verified', 'x', REQUEST_ID).next?.href).toBe('/properties');
    expect(draftFailure('host_org_not_allowed', 'x', REQUEST_ID).next?.href).toBe('/properties');
  });

  it('不認得的碼或沒有訊息：只有文字，沒有連結', () => {
    expect(draftFailure(undefined, undefined, REQUEST_ID)).toEqual({ message: '擬約失敗。請稍後再試。', reloads: false, next: null });
    expect(draftFailure('unknown', 'x', REQUEST_ID).next).toBeNull();
  });
});

describe('業者自己新增的分租單位（#1255）', () => {
  const added: PracticeRequestUnit = { ...unit(2), added_by_practice: true };

  it('不列在受託的租賃單位，也沒有擬約入口：伺服端只接受申請原本涵蓋的單位', () => {
    expect(unitRows([unit(1), added], []).map((r) => r.name)).toEqual(['地址 1']);
    const entry = masterLeaseEntry({ request: request({ kind: 'master_lease', units: [unit(1), added] }), cases: [], marks: [], canDraft: true, principal: GRANTED });
    expect(entry.rows.map((r) => r.propertyId)).toEqual([unit(1).property_id]);
    const letting = lettingEntry({ request: request({ kind: 'letting_mandate', units: [unit(1), added] }), cases: [], marks: [], canDraft: true, principal: GRANTED });
    expect(letting.rows.map((r) => r.propertyId)).toEqual([unit(1).property_id]);
  });
});

describe('業者申請詳情的動作（哪個角色、哪個狀態）', () => {
  const actions = (extra: Partial<Parameters<typeof practiceActions>[0]> = {}) => practiceActions({ status: 'accepted', isAdmin: true, canReissueLink: true, hasDraftEntry: false, ...extra });
  const NONE = { reissue: false, respond: false, draft: false, end: false };
  const ALL: MandateRequestStatus[] = ['pending_owner', 'pending_practice', 'accepted', 'declined', 'withdrawn', 'ended', 'completed', 'expired'];

  it('重新產生連結：只有待屋主確認，而且身分能重新產生', () => {
    expect(actions({ status: 'pending_owner' })).toEqual({ ...NONE, reissue: true });
    expect(actions({ status: 'pending_owner', isAdmin: false })).toEqual({ ...NONE, reissue: true });
    expect(actions({ status: 'pending_owner', canReissueLink: false })).toEqual(NONE);
    for (const status of ALL.filter((s) => s !== 'pending_owner')) expect(actions({ status }).reissue, status).toBe(false);
  });

  it('接受與不接受：只有待業者接受，而且是組織管理員', () => {
    expect(actions({ status: 'pending_practice' })).toEqual({ ...NONE, respond: true });
    expect(actions({ status: 'pending_practice', isAdmin: false })).toEqual(NONE);
    for (const status of ALL.filter((s) => s !== 'pending_practice')) expect(actions({ status }).respond, status).toBe(false);
  });

  it('已接受：管理員能結束，有擬約入口時一起顯示；非管理員只有擬約入口', () => {
    expect(actions()).toEqual({ ...NONE, end: true });
    expect(actions({ hasDraftEntry: true })).toEqual({ ...NONE, draft: true, end: true });
    expect(actions({ hasDraftEntry: true, isAdmin: false })).toEqual({ ...NONE, draft: true });
  });

  it('已完成而且有案件：只剩前往案件', () => {
    expect(actions({ status: 'completed', hasDraftEntry: true })).toEqual({ ...NONE, draft: true });
  });

  it('未接受、已收回、已結束、已失效：沒有動作', () => {
    for (const status of ['declined', 'withdrawn', 'ended', 'expired'] as const) expect(actions({ status }), status).toEqual(NONE);
  });

  it('重新產生連結與回覆優先，這時不顯示擬約入口', () => {
    expect(actions({ status: 'pending_owner', hasDraftEntry: true })).toEqual({ ...NONE, reissue: true });
    expect(actions({ status: 'pending_practice', hasDraftEntry: true })).toEqual({ ...NONE, respond: true });
  });
});

describe('委託管理申請有沒有擬約入口', () => {
  it('已有案件、能擬約、或讀不到委託人（按鈕停用）時有', () => {
    expect(hasManagementEntry({ state: 'none', caseId: 'CASE1' })).toBe(true);
    expect(hasManagementEntry({ state: 'ready', caseId: null })).toBe(true);
    expect(hasManagementEntry({ state: 'principal_unavailable', caseId: null })).toBe(true);
  });

  it('不是已接受、已失效、身分不能擬約時沒有', () => {
    for (const state of ['none', 'invalid', 'no_permission'] as const) expect(hasManagementEntry({ state, caseId: null }), state).toBe(false);
  });
});

describe('業者申請詳情的主要內容', () => {
  const at = '2026-11-12T02:00:00.000Z';

  it('接受之前是代填資料', () => {
    expect(practiceMainSections({ status: 'pending_owner', accepted_at: null, units: [] })).toEqual({ draft: true, units: false, parties: false });
  });

  it('已接受與已完成是租賃單位與委託人，看不到租賃單位時只有委託人', () => {
    expect(practiceMainSections({ status: 'accepted', accepted_at: at, units: [unit(1)] })).toEqual({ draft: false, units: true, parties: true });
    expect(practiceMainSections({ status: 'completed', accepted_at: at, units: [] })).toEqual({ draft: false, units: false, parties: true });
  });

  it('接受之後才結束或失效：沒有主要內容', () => {
    for (const status of ['ended', 'expired'] as const) expect(practiceMainSections({ status, accepted_at: at, units: [unit(1)] }), status).toEqual({ draft: false, units: false, parties: false });
  });
});
