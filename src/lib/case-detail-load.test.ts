import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from './case-detail-load';

// 案件詳情載入（#832）：同一個交易只有一條連線，一次只能執行一個查詢。
// 同時對同一條連線發出多個查詢時，pg 會顯示「Calling client.query() when the client is already executing a query」的棄用警告
// （Next 的開發工具記成「1 Issue」，pg@9 起會直接失敗）。這裡用替身記錄交易上同時進行的查詢數，必須是 1。

const state = vi.hoisted(() => ({ inFlight: 0, maxInFlight: 0, calls: 0 }));
/** 模擬一次查詢：進行中的數量加一，讓出一次事件迴圈，再減一。 */
const query = async <T>(value: T): Promise<T> => {
  state.calls += 1;
  state.inFlight += 1;
  state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
  await new Promise((resolve) => setTimeout(resolve, 0));
  state.inFlight -= 1;
  return value;
};

const ORG = '01HZ00000000000000000000OR';
const CASE_ID = '01HZ0000000000000000000001';

vi.mock('./current-request-context', () => ({ requestContext: async () => ({ kind: 'org', orgId: '01HZ00000000000000000000OR' }) }));
vi.mock('./request-context', () => ({ toDbContext: (rc: unknown) => rc }));
vi.mock('./pg/database', () => ({ withTx: async (_ctx: unknown, fn: (tx: object) => Promise<unknown>) => fn({}) }));
vi.mock('./authorize', () => ({
  Forbidden: class Forbidden extends Error {},
  bindAccessContext: () => undefined,
  authorize: () => query(undefined),
  checkAccess: () => query({ allowed: true }),
}));
vi.mock('./case-store', () => ({
  getCase: () => query({ id: '01HZ0000000000000000000001', orgId: '01HZ00000000000000000000OR', handlerOrgId: '01HZ00000000000000000000OR', caseKind: 'lease', state: 'active', businessType: 'self_managed' }),
  getOrgName: () => query('業者'),
  listCaseMembers: () => query([]),
  listCurrentPartyRelations: () => query([]),
  listContractsOfCase: () => query([]),
  listCaseEvents: () => query([]),
  loadCaseSnapshot: () => query({ state: 'active', documents: [] }),
  hasValidMandate: () => query(true),
  masterLeaseReleasable: () => query(false),
  withCaseMemberTx: async () => undefined,
}));
vi.mock('./case-end-source', () => ({ readCaseEndSource: () => query(null) }));
vi.mock('./case-documents/view', () => ({ loadCaseDocumentViews: () => query([]), loadBrokeringView: () => query(null) }));
vi.mock('./sublease-owner-notice/external-record', () => ({ getRecordedNoticeDateForOwner: async () => null }));

beforeEach(() => {
  state.inFlight = 0;
  state.maxInFlight = 0;
  state.calls = 0;
});

describe('loadCaseDetail', () => {
  it('同一個交易一次只執行一個查詢', async () => {
    const result = await loadCaseDetail(CASE_ID);
    expect(result.kind).toBe('ok');
    // 確認替身真的被呼叫到（授權、案件、組織、成員、合約、事件與六項權限）
    expect(state.calls).toBeGreaterThanOrEqual(12);
    expect(state.maxInFlight).toBe(1);
  });

  it('回傳的內容照原樣：權限旗標來自各自的檢查', async () => {
    const result = await loadCaseDetail(CASE_ID);
    expect(result).toMatchObject({ kind: 'ok', isHost: true, orgName: '業者', canManageMembers: true, canTerminate: true, canSendOwnerNotice: true, canRecordOwnerNotice: true });
    void ORG;
  });
});
