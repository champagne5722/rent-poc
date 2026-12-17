import { describe, expect, it } from 'vitest';
import { caseModel, deriveSigningProgress, type CaseFacts, type DocumentFacts, type DocumentItem, type DocumentSubjectFacts } from './index';

// 文件項目的狀態、被擋住、生效與骨幹步驟（ADR-0112 決議 2 到 7，ADR-0094 決議 5）。

const NOW = new Date('2026-12-17T10:00:00+08:00');

const draft = (requirementKey: string, over: Partial<DocumentFacts['subject']> = {}): DocumentFacts => ({
  requirementKey,
  completionMethod: 'online',
  subject: { state: 'draft', contentReady: true, deliveredOn: null, ...over },
});
const inState = (requirementKey: string, state: 'signing' | 'completed' | 'declined' | 'voided'): DocumentFacts => draft(requirementKey, { state });

const SELF_LEASE: CaseFacts = {
  caseKind: 'lease',
  state: 'draft',
  conditions: { businessType: 'self_managed', brokered: false, coOwned: false },
  targetCount: 1,
  filledSeats: ['lessor', 'lessee'],
  authorityConfirmed: true,
  prerequisites: [],
  documents: [],
};
const MANAGED_LEASE: CaseFacts = {
  ...SELF_LEASE,
  conditions: { ...SELF_LEASE.conditions, businessType: 'managed' },
  prerequisites: [{ link: 'managed_under', effective: true }],
};
const BROKERED_LEASE: CaseFacts = {
  ...SELF_LEASE,
  conditions: { ...SELF_LEASE.conditions, brokered: true },
  prerequisites: [{ link: 'brokered_under', effective: true }],
};
const MASTER_LEASE: CaseFacts = { ...SELF_LEASE, caseKind: 'master_lease', conditions: { businessType: null, brokered: false, coOwned: false } };
const SUBLEASE: CaseFacts = { ...MASTER_LEASE, caseKind: 'sublease', prerequisites: [{ link: 'sublet_under', effective: true }] };

const itemOf = (facts: CaseFacts, key: string, now = NOW) => caseModel.deriveDocumentItems(facts, now).find((i) => i.requirementKey === key);

describe('文件項目的七種狀態', () => {
  it('還沒有草稿：待準備', () => {
    expect(itemOf(SELF_LEASE, 'lease.contract')).toMatchObject({ status: 'todo', reason: null, title: '住宅租賃契約書' });
  });

  it('草稿的內容還沒填完：待準備', () => {
    expect(itemOf({ ...SELF_LEASE, documents: [draft('lease.contract', { contentReady: false })] }, 'lease.contract')?.status).toBe('todo');
  });

  it('內容填完但沒有交付日：待準備，原因是還沒交付', () => {
    expect(itemOf({ ...SELF_LEASE, documents: [draft('lease.contract')] }, 'lease.contract')).toMatchObject({ status: 'todo', reason: { type: 'not_delivered' } });
  });

  it('12/14 交付的契約，12/17 是審閱期中，12/18 的 0 點起待送簽', () => {
    const facts = { ...SELF_LEASE, documents: [draft('lease.contract', { deliveredOn: '2026-12-14' })] };
    expect(itemOf(facts, 'lease.contract')).toMatchObject({ status: 'in_review', reason: { type: 'signable_on', date: '2026-12-18' } });
    expect(itemOf(facts, 'lease.contract', new Date('2026-12-17T23:59:59+08:00'))?.status).toBe('in_review');
    expect(itemOf(facts, 'lease.contract', new Date('2026-12-18T00:00:00+08:00'))).toMatchObject({ status: 'ready', reason: null });
  });

  it('包租契約沒有審閱期：內容填完就待送簽', () => {
    expect(itemOf({ ...MASTER_LEASE, documents: [draft('master_lease.contract')] }, 'master_lease.contract')?.status).toBe('ready');
  });

  it('紙本簽署不受線上送簽的審閱期限制', () => {
    const paper: DocumentFacts = { ...draft('lease.contract'), completionMethod: 'paper' };
    expect(itemOf({ ...SELF_LEASE, documents: [paper] }, 'lease.contract')?.status).toBe('ready');
  });

  it('簽署中與已完成', () => {
    expect(itemOf({ ...SELF_LEASE, state: 'signing', documents: [inState('lease.contract', 'signing')] }, 'lease.contract')?.status).toBe('signing');
    expect(itemOf({ ...SELF_LEASE, state: 'active', documents: [inState('lease.contract', 'completed')] }, 'lease.contract')?.status).toBe('done');
  });

  it.each(['declined', 'voided'] as const)('上一份是 %s：回到待準備，並帶原因', (state) => {
    expect(itemOf({ ...SELF_LEASE, documents: [inState('lease.contract', state)] }, 'lease.contract')).toMatchObject({ status: 'todo', reason: { type: 'redo', outcome: state } });
  });

  it('條件改變後用不到的項目：不適用', () => {
    const facts = { ...SELF_LEASE, documents: [draft('lease.property_disclosure')] };
    expect(itemOf(facts, 'lease.property_disclosure')).toMatchObject({ status: 'not_applicable', reason: { type: 'condition_off' } });
  });

  it('案件已放棄：沒完成的項目不適用', () => {
    expect(itemOf({ ...SELF_LEASE, state: 'aborted' }, 'lease.contract')).toMatchObject({ status: 'not_applicable', reason: { type: 'case_aborted' } });
  });

  it('不屬於這種業務的項目是資料錯誤', () => {
    expect(() => caseModel.deriveDocumentItems({ ...SELF_LEASE, documents: [draft('sublease.contract')] }, NOW)).toThrow(RangeError);
  });
});

describe('被擋住', () => {
  it('當事人還沒確認完：契約能先準備，但不得送簽（ADR-0094 決議 5）', () => {
    const contract = draft('lease.contract', { deliveredOn: '2026-12-01' });
    const facts: CaseFacts = { ...SELF_LEASE, documents: [contract], authorityConfirmed: false };
    expect(itemOf(facts, 'lease.contract')).toMatchObject({ status: 'blocked', reason: { type: 'parties_not_confirmed' } });
    const coOwned = { ...SELF_LEASE, conditions: { ...SELF_LEASE.conditions, coOwned: true } };
    expect(itemOf({ ...coOwned, documents: [contract] }, 'lease.contract')?.status).toBe('blocked');
    expect(itemOf({ ...coOwned, documents: [contract, inState('lease.co_owner_consent', 'completed')] }, 'lease.contract')?.status).toBe('ready');
    expect(itemOf({ ...coOwned, documents: [draft('lease.co_owner_consent')] }, 'lease.co_owner_consent')?.status).toBe('ready');
  });

  it('前提案件還沒生效：案件與全部項目都被擋住', () => {
    const facts: CaseFacts = { ...MANAGED_LEASE, prerequisites: [{ link: 'managed_under', effective: false }] };
    expect(caseModel.deriveBlockers(facts)).toEqual([{ link: 'managed_under', caseKind: 'management', linked: true }]);
    expect(itemOf(facts, 'lease.contract')).toMatchObject({ status: 'blocked', reason: { type: 'prerequisite', links: ['managed_under'] } });
  });

  it('沒有連到前提案件也算被擋住', () => {
    expect(caseModel.deriveBlockers({ ...SUBLEASE, prerequisites: [] })).toEqual([{ link: 'sublet_under', caseKind: 'master_lease', linked: false }]);
  });

  it('前提已生效、沒有前提、案件已生效：都沒有被擋住', () => {
    expect(caseModel.deriveBlockers(MANAGED_LEASE)).toEqual([]);
    expect(caseModel.deriveBlockers(SELF_LEASE)).toEqual([]);
    expect(caseModel.deriveBlockers({ ...SUBLEASE, state: 'active', prerequisites: [{ link: 'sublet_under', effective: false }] })).toEqual([]);
  });

  it('已經送簽的項目不因前提結束而改成被擋住', () => {
    const facts: CaseFacts = { ...SUBLEASE, state: 'signing', prerequisites: [{ link: 'sublet_under', effective: false }], documents: [inState('sublease.contract', 'signing')] };
    expect(itemOf(facts, 'sublease.contract')?.status).toBe('signing');
  });

  it('說明書還沒完成：租賃契約書能先準備，但不得送簽（ADR-0112 決議 6）', () => {
    const contract = draft('lease.contract', { deliveredOn: '2026-12-01' });
    const before = { ...BROKERED_LEASE, documents: [inState('lease.property_disclosure', 'signing'), contract] };
    expect(itemOf(before, 'lease.contract')).toMatchObject({ status: 'blocked', reason: { type: 'document', requirementKey: 'lease.property_disclosure' } });
    const after = { ...BROKERED_LEASE, documents: [inState('lease.property_disclosure', 'completed'), contract] };
    expect(itemOf(after, 'lease.contract')?.status).toBe('ready');
    expect(itemOf({ ...BROKERED_LEASE, documents: [] }, 'lease.contract')?.status).toBe('todo');
  });

  it('通知出租人要等轉租案件生效', () => {
    expect(itemOf(SUBLEASE, 'sublease.lessor_notice')).toMatchObject({ status: 'blocked', reason: { type: 'case_not_active' } });
    expect(itemOf({ ...SUBLEASE, state: 'active' }, 'sublease.lessor_notice')?.status).toBe('todo');
    const sent: DocumentFacts = { ...inState('sublease.lessor_notice', 'completed'), completionMethod: 'auto' };
    expect(itemOf({ ...SUBLEASE, state: 'active', documents: [sent] }, 'sublease.lessor_notice')?.status).toBe('done');
  });
});

describe('案件能否生效（ADR-0112 決議 4）', () => {
  it('包租契約書完成、轉租同意還沒完成：不能生效', () => {
    const facts: CaseFacts = { ...MASTER_LEASE, state: 'signing', documents: [inState('master_lease.contract', 'completed'), inState('master_lease.sublease_consent', 'signing')] };
    expect(caseModel.checkActivation(facts)).toEqual({ canActivate: false, outstanding: ['master_lease.sublease_consent'] });
  });

  it('兩個必要項目都完成：能生效', () => {
    const facts: CaseFacts = { ...MASTER_LEASE, state: 'signing', documents: [inState('master_lease.contract', 'completed'), inState('master_lease.sublease_consent', 'completed')] };
    expect(caseModel.checkActivation(facts)).toEqual({ canActivate: true, outstanding: [] });
  });

  it('非必要項目不擋生效', () => {
    expect(caseModel.checkActivation({ ...SUBLEASE, state: 'signing', documents: [inState('sublease.contract', 'completed')] }).canActivate).toBe(true);
  });

  it('只有簽署中的案件能生效', () => {
    expect(caseModel.checkActivation({ ...SELF_LEASE, state: 'aborted', documents: [inState('lease.contract', 'completed')] }).canActivate).toBe(false);
  });

  it('仲介成交與共有的必要項目也要完成', () => {
    const facts: CaseFacts = { ...BROKERED_LEASE, state: 'signing', conditions: { ...BROKERED_LEASE.conditions, coOwned: true }, documents: [inState('lease.contract', 'completed')] };
    expect(caseModel.checkActivation(facts).outstanding).toEqual(['lease.co_owner_consent', 'lease.property_disclosure']);
  });
});

describe('草稿與簽署中怎麼分（ADR-0112 決議 4）', () => {
  const master = (contract: DocumentSubjectFacts['state'], consent: DocumentSubjectFacts['state'], state: CaseFacts['state'] = 'signing') =>
    caseModel.deriveContractingState({ ...MASTER_LEASE, state, documents: [draft('master_lease.contract', { state: contract }), draft('master_lease.sublease_consent', { state: consent })] });

  it('第一個必要項目送簽時，草稿進入簽署中', () => {
    expect(master('draft', 'draft', 'draft')).toBe('draft');
    expect(master('signing', 'draft', 'draft')).toBe('signing');
  });

  it('一份被拒簽或撤回，另一份還在簽或已完成：留在簽署中', () => {
    expect(master('signing', 'declined')).toBe('signing');
    expect(master('completed', 'declined')).toBe('signing');
    expect(master('voided', 'completed')).toBe('signing');
  });

  it('沒有任何必要項目在簽或已完成：回到草稿', () => {
    expect(master('declined', 'voided')).toBe('draft');
    expect(master('declined', 'draft')).toBe('draft');
  });

  it.each(['signing', 'completed'] as const)('共有人同意書 %s，不讓案件進入簽署中', (state) => {
    const facts: CaseFacts = { ...SELF_LEASE, conditions: { ...SELF_LEASE.conditions, coOwned: true }, documents: [inState('lease.co_owner_consent', state)] };
    expect(caseModel.deriveContractingState(facts)).toBe('draft');
    expect(caseModel.deriveContractingState({ ...facts, state: 'signing', documents: [...facts.documents, inState('lease.contract', 'declined')] })).toBe('draft');
  });

  it('全部完成仍回簽署中，生效由 checkActivation 判斷', () => {
    expect(master('completed', 'completed')).toBe('signing');
  });

  it.each(['active', 'closed', 'aborted'] as const)('已經 %s 的案件不變', (state) => {
    expect(master('completed', 'completed', state)).toBe(state);
  });
});

describe('骨幹步驟（ADR-0094 決議 5）', () => {
  it('沒有標的：建立', () => {
    expect(caseModel.deriveSpineStep({ ...SELF_LEASE, targetCount: 0 })).toBe('create');
  });

  it.each([
    ['承租人還沒填', { filledSeats: ['lessor'] }],
    ['出面的人還沒有授權文件', { authorityConfirmed: false }],
    ['共有人的同意還沒達到門檻', { conditions: { ...SELF_LEASE.conditions, coOwned: true }, documents: [inState('lease.co_owner_consent', 'signing')] }],
  ] satisfies [string, Partial<CaseFacts>][])('%s：確認當事人', (_name, over) => {
    expect(caseModel.deriveSpineStep({ ...SELF_LEASE, ...over })).toBe('parties');
  });

  it('當事人都確認、共有人同意已達門檻：準備合約與文件', () => {
    expect(caseModel.deriveSpineStep(SELF_LEASE)).toBe('documents');
    const coOwned: CaseFacts = { ...SELF_LEASE, conditions: { ...SELF_LEASE.conditions, coOwned: true }, documents: [inState('lease.co_owner_consent', 'completed')] };
    expect(caseModel.deriveSpineStep(coOwned)).toBe('documents');
  });

  it('還沒指派簽章的經紀人，不擋確認當事人', () => {
    expect(caseModel.deriveSpineStep(BROKERED_LEASE)).toBe('documents');
  });

  it.each([
    ['signing', 'signing'],
    ['active', 'ongoing'],
    ['move_out', 'ended'],
    ['settling', 'ended'],
    ['closed', 'ended'],
    ['aborted', 'ended'],
  ] as const)('租賃案件的 %s 在 %s', (state, step) => {
    expect(caseModel.deriveSpineStep({ ...SELF_LEASE, state })).toBe(step);
  });

  it.each(['move_out', 'settling', 'closed'] as const)('包租案件的 %s 在結束', (state) => {
    expect(caseModel.deriveSpineStep({ ...MASTER_LEASE, state })).toBe('ended');
  });
});

describe('前提是否已生效', () => {
  const at = (state: CaseFacts['state'], termEnd: string | null, kind = 'master_lease') =>
    caseModel.isCaseInForce({ caseKind: kind, state, termEnd }, NOW);

  it('生效中而且還在期間內才算，迄日當天仍有效', () => {
    expect(at('active', '2026-12-17')).toBe(true);
    expect(at('active', '2026-12-16')).toBe(false);
    expect(at('signing', '2027-12-31')).toBe(false);
    expect(at('terminated', '2027-12-31', 'management')).toBe(false);
    expect(at('move_out', '2027-12-31')).toBe(false);
  });

  it('沒有迄日：委託管理仍有效，包租與委託租賃視為無效', () => {
    expect(at('active', null, 'management')).toBe(true);
    expect(at('active', null, 'master_lease')).toBe(false);
    expect(at('active', null, 'letting_mandate')).toBe(false);
  });
});

describe('到簽約的進度 n/m（ADR-0113 決議 6）', () => {
  const item = (over: Partial<DocumentItem>): DocumentItem => ({
    requirementKey: 'k', documentType: 'contract', title: 't', step: 'documents', required: true, status: 'todo', reason: null, ...over,
  });

  it('只算生效前必須完成的項目：選填、生效後才做與不適用的項目不算', () => {
    const items = [
      item({ status: 'done' }),
      item({ step: 'parties', status: 'done' }),
      item({ status: 'signing' }),
      item({ required: false, status: 'done' }),
      item({ step: 'ongoing', status: 'todo' }),
      item({ status: 'not_applicable' }),
    ];
    expect(deriveSigningProgress(items)).toEqual({ done: 2, total: 3 });
  });

  it('沒有項目時是 0/0', () => {
    expect(deriveSigningProgress([])).toEqual({ done: 0, total: 0 });
  });
});
