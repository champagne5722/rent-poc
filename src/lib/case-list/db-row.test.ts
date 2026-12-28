import { describe, expect, it } from 'vitest';
import { assetTitleOf, caseListRowOf, type DbCaseInput } from './db-row';

// 新版案件列表的列由資料庫的案件組成（#911）。這裡只測純函式：資料庫讀出的事實進去，列出來。
// 步驟、前提與進度仍由 case-model 推導，這裡證明接線沒有自己判斷。

const NOW = new Date('2026-12-18T04:00:00Z');

const base: DbCaseInput = {
  id: '01JCASE000000000000000000A',
  hostName: '安家租賃管理股份有限公司',
  isHost: true,
  caseKind: 'management',
  state: 'draft',
  businessType: null,
  title: '忠孝東路七段 1 號',
  termStart: null,
  termEnd: null,
  createdOn: '2026-12-10',
  targetCount: 1,
  coOwned: false,
  brokered: false,
  coOwnerConsentMet: null,
  members: [{ relation: 'mandator', name: '陳大明' }],
  prerequisites: [],
  documents: [],
};

describe('caseListRowOf', () => {
  it('共有人同意的完成狀態讀自資料庫（#484）：沒達到停在確認當事人，達到之後項目是已完成', () => {
    const seats = [{ relation: 'mandator' as const, name: '陳大明' }, { relation: 'mandatary' as const, name: '王小華' }];
    const consent = (row: ReturnType<typeof caseListRowOf>) => row.documents.find((d) => d.title === '共有人同意書');
    const waiting = caseListRowOf({ ...base, members: seats, coOwned: true, coOwnerConsentMet: false }, NOW);
    expect(waiting.step).toBe('parties');
    expect(consent(waiting)).toMatchObject({ status: 'todo' });
    const done = caseListRowOf({ ...base, members: seats, coOwned: true, coOwnerConsentMet: true }, NOW);
    expect(done.step).toBe('documents');
    expect(consent(done)).toMatchObject({ status: 'done' });
    // 業者讀不到所有權部：沒達到就代表需要共有人同意，照樣列出來
    expect(consent(caseListRowOf({ ...base, members: seats, coOwnerConsentMet: false }, NOW))).toMatchObject({ status: 'todo' });
    expect(consent(caseListRowOf({ ...base, members: seats, coOwnerConsentMet: true }, NOW))).toBeUndefined();
  });

  it('別組織主辦的案件：讀得到的前提照實顯示，讀不到的不當成被擋住（#484）', () => {
    const lease: DbCaseInput = { ...base, isHost: false, caseKind: 'lease', businessType: 'managed', members: [{ relation: 'lessor', name: '陳大明' }] };
    expect(caseListRowOf({ ...lease, prerequisites: [{ link: 'managed_under', effective: false }] }, NOW).blockedBy).toEqual(['委託管理案件']);
    expect(caseListRowOf({ ...lease, prerequisites: [{ link: 'managed_under', effective: true }] }, NOW).blockedBy).toEqual([]);
    expect(caseListRowOf(lease, NOW).blockedBy).toEqual([]);
  });

  it('草稿的委託管理案件：標題是資產名稱，步驟、進度由案件模型推導', () => {
    const row = caseListRowOf(base, NOW);
    expect(row).toMatchObject({ id: base.id, title: '忠孝東路七段 1 號', kind: 'management', state: 'draft', statusClass: 'not_started', host: base.hostName, termEnd: null });
    expect(row.step).toBe('parties');
    expect(row.blockedBy).toEqual([]);
    expect(row.progress.total).toBeGreaterThan(0);
    expect(row.progress.done).toBe(0);
  });

  it('沒有標的時停在建立；當事人席位都填好後進到準備合約與文件', () => {
    expect(caseListRowOf({ ...base, targetCount: 0 }, NOW).step).toBe('create');
    const seats = caseListRowOf({ ...base, members: [{ relation: 'mandator', name: '陳大明' }, { relation: 'mandatary', name: '王小華' }] }, NOW);
    expect(seats.step).toBe('documents');
  });

  it('合約簽署中：進度只算已完成的項目，狀態與步驟跟著案件', () => {
    const row = caseListRowOf(
      {
        ...base,
        state: 'signing',
        members: [{ relation: 'mandator', name: '陳大明' }, { relation: 'mandatary', name: '王小華' }],
        documents: [{ requirementKey: 'management.contract', completionMethod: 'online', state: 'signing', deliveredOn: '2026-12-10' }],
      },
      NOW,
    );
    expect(row).toMatchObject({ state: 'signing', statusClass: 'in_progress', step: 'signing' });
    const contract = row.documents.find((d) => d.title.includes('契約'));
    expect(contract?.status).toBe('signing');
    expect(row.progress.done).toBe(0);
  });

  it('合約完成算進進度', () => {
    const done = caseListRowOf({ ...base, state: 'signing', documents: [{ requirementKey: 'management.contract', completionMethod: 'online', state: 'completed', deliveredOn: null }] }, NOW);
    expect(done.progress.done).toBe(1);
  });

  it('租賃案件還沒有前提生效時：寫出被哪一件案件擋住', () => {
    const row = caseListRowOf({ ...base, caseKind: 'lease', businessType: 'managed', prerequisites: [{ link: 'managed_under', effective: false }] }, NOW);
    expect(row.blockedBy).toEqual(['委託管理案件']);
  });

  it('不是主辦組織的案件（屋主看到的）：讀不到前提，不判成被擋住', () => {
    const row = caseListRowOf({ ...base, caseKind: 'lease', businessType: 'managed', isHost: false, prerequisites: [] }, NOW);
    expect(row.blockedBy).toEqual([]);
  });

  it('對方當事人用業務定義的稱謂，期間與建立日期寫在基本資料', () => {
    const row = caseListRowOf({ ...base, caseKind: 'lease', businessType: 'self_managed', members: [{ relation: 'lessee', name: '林承租' }], termStart: '2026-01-01', termEnd: '2026-12-31' }, NOW);
    expect(row.facts).toEqual(
      expect.arrayContaining([
        { label: '主辦', value: base.hostName },
        { label: '承租人', value: '林承租' },
        { label: '期間', value: '2026-01-01 至 2026-12-31' },
        { label: '建立日期', value: '2026-12-10' },
      ]),
    );
    expect(row.termEnd).toBe('2026-12-31');
    expect(row.keywords).toContain('林承租');
    expect(row.keywords).toContain('租賃案件');
  });

  it('沒有權限看姓名與還沒填姓名：照樣列出對方當事人並寫明原因，但不放進搜尋的關鍵字（#1783）', () => {
    const shown = (name: string | null) => {
      const row = caseListRowOf({ ...base, members: [{ relation: 'mandator', name }] }, NOW);
      return [row.facts.find((f) => f.label === '委託人')?.value, row.keywords];
    };
    const [, keywords] = shown('');
    expect(shown(null)).toEqual(['沒有權限看姓名', keywords]);
    expect(shown('')).toEqual(['未填姓名', keywords]);
    expect(keywords).not.toMatch(/姓名/);
    expect(shown('王先生')).toEqual(['王先生', `${keywords} 王先生`]);
  });

  it('已放棄的案件是已結束，進度 0/0', () => {
    const row = caseListRowOf({ ...base, state: 'aborted' }, NOW);
    expect(row).toMatchObject({ statusClass: 'ended', step: 'ended', progress: { done: 0, total: 0 } });
  });

  it('資料庫的文件項目不認得的鍵，不讓整頁壞掉', () => {
    const row = caseListRowOf({ ...base, documents: [{ requirementKey: 'nope.contract', completionMethod: 'online', state: 'draft', deliveredOn: null }] }, NOW);
    expect(row.id).toBe(base.id);
  });
});

describe('caseListRowOf：文件簽署狀態與起日（#953）', () => {
  const doc = (requirementKey: string, state: DbCaseInput['documents'][number]['state']): DbCaseInput['documents'][number] => ({ requirementKey, completionMethod: 'online', state, deliveredOn: null });

  it('帶案件的起日；沒有起日是 null', () => {
    expect(caseListRowOf({ ...base, termStart: '2026-01-01', termEnd: '2026-12-31' }, NOW).termStart).toBe('2026-01-01');
    expect(caseListRowOf({ ...base, termStart: null }, NOW).termStart).toBeNull();
  });

  it('主辦組織的列：每份有簽署標的的文件的原始簽署狀態都放上列（等簽的各種情況在資料庫轉換時已歸為簽署中）', () => {
    const row = caseListRowOf({ ...base, state: 'signing', documents: [doc('management.contract', 'signing')] }, NOW);
    expect(row.documentStates).toEqual(['signing']);
  });

  it('沒有簽署標的的項目不算任何狀態', () => {
    expect(caseListRowOf({ ...base, documents: [doc('management.contract', null)] }, NOW).documentStates).toEqual([]);
    expect(caseListRowOf(base, NOW).documentStates).toEqual([]);
  });

  it('共有人同意沒有簽署標的：同意已達門檻時，文件簽署狀態不含已完成，只有合約本身的狀態（#484）', () => {
    const lease: DbCaseInput = {
      ...base,
      caseKind: 'lease',
      businessType: 'self_managed',
      members: [{ relation: 'lessor', name: '陳大明' }, { relation: 'lessee', name: '王小華' }],
      coOwned: true,
      coOwnerConsentMet: true,
    };
    const withDraftContract = caseListRowOf({ ...lease, documents: [doc('lease.contract', 'draft')] }, NOW);
    expect(withDraftContract.documentStates).toEqual(['draft']);
    // 步驟與文件清單照舊：共有人同意仍顯示為已完成
    expect(withDraftContract.documents.find((d) => d.title === '共有人同意書')).toMatchObject({ status: 'done' });
    // 合約還沒有文件資料時，不放任何狀態
    expect(caseListRowOf(lease, NOW).documentStates).toEqual([]);
  });

  it('不認得的文件項目不放上列', () => {
    expect(caseListRowOf({ ...base, documents: [doc('nope.contract', 'draft')] }, NOW).documentStates).toEqual([]);
  });

  it('仲介成交讀自案件的條件（#1378）：經紀業者讀不到前提關係，仍算不動產說明書', () => {
    const lease: DbCaseInput = {
      ...base,
      isHost: false,
      caseKind: 'lease',
      state: 'active',
      businessType: 'self_managed',
      members: [{ relation: 'lessor', name: '陳大明' }, { relation: 'lessee', name: '王小華' }, { relation: 'broker', name: '李經紀' }],
      documents: [doc('lease.property_disclosure', 'completed'), doc('lease.contract', 'completed')],
    };
    const disclosure = (row: ReturnType<typeof caseListRowOf>) => row.documents.find((d) => d.title === '不動產說明書');
    const brokered = caseListRowOf({ ...lease, brokered: true }, NOW);
    expect(disclosure(brokered)).toMatchObject({ status: 'done' });
    expect(brokered.progress).toEqual({ done: 2, total: 2 });
    // 讀得到前提的人：有仲介成交的前提也算
    expect(disclosure(caseListRowOf({ ...lease, prerequisites: [{ link: 'brokered_under', effective: true }] }, NOW))).toMatchObject({ status: 'done' });
    expect(disclosure(caseListRowOf(lease, NOW))).toBeUndefined();
  });

  it('別組織主辦的列沒有文件資料：不放任何狀態', () => {
    const row = caseListRowOf({ ...base, isHost: false, documents: [doc('management.contract', 'completed')] }, NOW);
    expect(row.documentStates).toEqual([]);
  });
});

describe('assetTitleOf', () => {
  it('名稱與地址相同時只寫一次；不同時照原樣', () => {
    expect(assetTitleOf('臺北市文山區興隆路二段 88 號（臺北市文山區興隆路二段 88 號）')).toBe('臺北市文山區興隆路二段 88 號');
    expect(assetTitleOf('我家（臺北市文山區興隆路二段 88 號）')).toBe('我家（臺北市文山區興隆路二段 88 號）');
    expect(assetTitleOf('只有名稱')).toBe('只有名稱');
    // 地址本身含全形括號
    expect(assetTitleOf('甲路（示範）1 號（甲路（示範）1 號）')).toBe('甲路（示範）1 號');
  });
  it('一份案件含多個租賃單位時，標題尾巴的「等 N 個租賃單位」拿掉，和示範資料的物件寫法一致（#911）', () => {
    expect(assetTitleOf('甲路（示範）1 號（甲路（示範）1 號）等 4 個租賃單位')).toBe('甲路（示範）1 號');
    expect(assetTitleOf('我家（甲路 1 號）等 2 個租賃單位')).toBe('我家（甲路 1 號）');
  });
  it('列的標題用它', () => {
    expect(caseListRowOf({ ...base, title: '甲路 1 號（甲路 1 號）' }, NOW).title).toBe('甲路 1 號');
  });
});
