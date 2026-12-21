import type { CaseKind, CaseState } from '@/lib/case-model';
import type { CaseDetailItem, CaseDetailView } from '@/lib/case-detail/view';

// 案件詳情元件測試用的資料（#986）：測試自己的資料，不依賴示範資料或資料庫。
// 形狀與正式畫面相同（CaseDetailView）。資料庫版的推導與看得到的範圍，在 src/lib/case-detail 的測試檢查。

const ITEM: CaseDetailItem = {
  requirementKey: 'lease.contract',
  title: '住宅租賃契約書',
  required: true,
  status: 'todo',
  statusLabel: '待準備',
  next: '準備這份文件',
  tone: 'current',
  documentId: null,
};

export const item = (over: Partial<CaseDetailItem> = {}): CaseDetailItem => ({ ...ITEM, ...over });

const DONE = { status: 'done', statusLabel: '已完成', next: null, tone: 'done' } as const;

const CONTRACT_KEY: Record<CaseKind, { key: string; title: string }> = {
  lease: { key: 'lease.contract', title: '住宅租賃契約書' },
  management: { key: 'management.contract', title: '住宅委託管理契約書' },
  master_lease: { key: 'master_lease.contract', title: '住宅包租契約書' },
  sublease: { key: 'sublease.contract', title: '住宅轉租契約書' },
  letting_mandate: { key: 'letting_mandate.contract', title: '住宅委託租賃契約書' },
};

const CASE_NAME: Record<CaseKind, string> = { lease: '租賃案件', management: '委託管理案件', master_lease: '包租案件', sublease: '轉租案件', letting_mandate: '委託租賃案件' };
const STATE_LABEL: Record<CaseState, { label: string; tone: CaseDetailView['stateTone'] }> = {
  draft: { label: '草稿', tone: 'neutral' },
  signing: { label: '簽署中', tone: 'progress' },
  active: { label: '生效中', tone: 'success' },
  move_out: { label: '退租中', tone: 'progress' },
  settling: { label: '結算中', tone: 'progress' },
  closed: { label: '已結案', tone: 'neutral' },
  terminated: { label: '已終止', tone: 'neutral' },
  expired: { label: '已到期', tone: 'neutral' },
  aborted: { label: '已放棄', tone: 'neutral' },
};
const STEP: Record<CaseState, { step: CaseDetailView['step']; n: number; label: string }> = {
  draft: { step: 'documents', n: 3, label: '準備合約與文件' },
  signing: { step: 'signing', n: 4, label: '簽署' },
  active: { step: 'ongoing', n: 5, label: '進行中' },
  move_out: { step: 'ended', n: 6, label: '結束' },
  settling: { step: 'ended', n: 6, label: '結束' },
  closed: { step: 'ended', n: 6, label: '結束' },
  terminated: { step: 'ended', n: 6, label: '結束' },
  expired: { step: 'ended', n: 6, label: '結束' },
  aborted: { step: 'ended', n: 6, label: '結束' },
};

/** 一件案件的詳情：種類與狀態決定文字與文件項目，其餘用 over 覆寫。合約項目在草稿沒有文件頁，之後有。 */
export function caseDetail(kind: CaseKind = 'lease', state: CaseState = 'signing', over: Partial<CaseDetailView> = {}): CaseDetailView {
  const contract = CONTRACT_KEY[kind];
  const s = STATE_LABEL[state];
  const step = STEP[state];
  const id = `C-${kind}-${state}`;
  const contractItem: CaseDetailItem =
    state === 'draft'
      ? item({ requirementKey: contract.key, title: contract.title, status: 'todo', statusLabel: '待準備', next: '先填寫契約的交付日', tone: 'current', documentId: null })
      : state === 'signing'
        ? item({ requirementKey: contract.key, title: contract.title, status: 'signing', statusLabel: '簽署中', next: '等簽署完成', tone: 'current', documentId: id })
        : item({ requirementKey: contract.key, title: contract.title, ...DONE, documentId: id });
  const aborted = state === 'aborted';
  const signingItems = aborted ? [] : [item({ requirementKey: `${kind}.co_owner_consent`, title: '共有人同意書', ...DONE }), contractItem];
  const done = signingItems.filter((i) => i.status === 'done').length;
  const title = '臺北市測試區測試路 1 號 4 樓';
  const host = '甲管理公司';
  return {
    id,
    title,
    kind,
    caseName: CASE_NAME[kind],
    state,
    stateLabel: s.label,
    stateTone: s.tone,
    step: step.step,
    stepNumber: step.n,
    host,
    nextStep: aborted
      ? { headline: '案件已放棄', owner: null, tone: 'neutral' }
      : state === 'signing'
        ? { headline: `簽署${contract.title}`, owner: '承租人甲', tone: 'progress' }
        : state === 'active'
          ? { headline: '生效中，沒有待處理的項目', owner: null, tone: 'success' }
          : state === 'draft'
            ? { headline: '填寫契約的交付日', owner: host, tone: 'progress' }
            : { headline: '案件已結束', owner: null, tone: 'neutral' },
    prerequisites: [],
    progress: { done, total: signingItems.length },
    signingItems,
    otherItems: [],
    deadlines: [],
    facts: [
      { label: '狀態', value: s.label },
      { label: '步驟', value: `${step.label}（第 ${step.n}／6 步）` },
      { label: '案件種類', value: CASE_NAME[kind] },
      { label: '物件', value: title },
      { label: '主辦', value: host },
      { label: '到簽約的進度', value: signingItems.length > 0 ? `${done}/${signingItems.length}` : '沒有要算的項目' },
      { label: '建立時間', value: '2026-11-20' },
    ],
    scope: 'host',
    ...over,
  };
}

/** 簽署中的租賃案件：共有人同意書已完成，契約書簽署中且有文件頁。多數元件測試用它當底。 */
export const signingLease = (over: Partial<CaseDetailView> = {}): CaseDetailView =>
  caseDetail('lease', 'signing', { id: 'C-LEASE-SIGNING', signingItems: caseDetail('lease', 'signing').signingItems.map((i) => (i.documentId ? { ...i, documentId: 'C-LEASE-SIGNING' } : i)), ...over });

export const CASE_KINDS: readonly CaseKind[] = ['lease', 'management', 'master_lease', 'sublease', 'letting_mandate'];
