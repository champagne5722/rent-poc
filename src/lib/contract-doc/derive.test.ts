import { describe, expect, it, vi } from 'vitest';
import { boundTemplateOf, currentTemplate, unreviewedNotice } from '../template-registry';
import type { Contract, ContractEvent } from '../types';
import { contractDocOf, type ContractDocInput } from './derive';

// 只有「已審閱」那一題要換掉範本查詢，其餘照真實登錄
vi.mock('../template-registry', async (original) => {
  const actual = await original<typeof import('../template-registry')>();
  return { ...actual, boundTemplateOf: vi.fn(actual.boundTemplateOf) };
});

// 文件頁的推導（#914）：資料庫的合約、案件、成員、簽署任務與歷程，換成畫面要的形狀。純函式，不連資料庫。
// 對映的 11 處（#875 結案留言）：網址 id、文件名、狀態、當事人稱謂、簽署人角色、簽署狀態、簽署日、下一步、設備提供者、歷程事件、關聯文件。

// 測試用的 ULID：26 碼，前面補零，只用 Crockford base32 的字元。
const ulid = (tail: string) => `01HZ${tail.padStart(22, '0')}`;
const CONTRACT_ID = ulid('ABCDEF');
const CASE_ID = ulid('CASE01');

const leaseFields = {
  landlordName: '陳大明',
  landlordEmail: 'a@example.com',
  tenantName: '林小華',
  tenantEmail: 'b@example.com',
  propertyName: '大安區溫馨兩房',
  propertyAddress: '台北市大安區某路 1 號',
  propertyType: 'apartment',
  propertySize: 20,
  rent: 25000,
  deposit: 50000,
  startDate: '2027-01-01',
  endDate: '2027-12-31',
  payDay: 5,
  extra: '',
  // 範本 v6 起用現行的法定文件名；沒有綁範本的舊合約維持舊名（ADR-0005）
  templateVersion: 6,
  equipmentAnnex: [
    { movableId: ulid('MV0001'), provider: 'owner', name: '冷氣', quantity: 1, repair: 'landlord', note: '' },
    { movableId: ulid('MV0002'), provider: 'host', name: '洗衣機', quantity: 2, repair: 'landlord', note: '' },
  ],
};

function contract(overrides: Partial<Contract> = {}): Contract {
  return {
    id: CONTRACT_ID,
    property_id: null,
    status: 'draft',
    signature_fields: [],
    declined_reason: null,
    derived_from: null,
    review_delivered_on: null,
    review_delivered_at: null,
    created_at: '2026-12-01T02:00:00.000Z',
    updated_at: null,
    contract_type: 'lease',
    fields: leaseFields,
    ...overrides,
  } as Contract;
}

function input(overrides: Partial<ContractDocInput> = {}): ContractDocInput {
  return {
    contract: contract(),
    caseRecord: { id: CASE_ID, title: '台北市大安區某路 1 號', caseKind: 'lease', state: 'draft' },
    hostName: '好厝管理股份有限公司',
    members: [],
    events: [],
    progress: null,
    mandateItems: null,
    listing: null,
    documents: [],
    canWrite: true,
    canVoid: true,
    canSign: true,
    ...overrides,
  };
}

const event = (type: ContractEvent['type'], actor: ContractEvent['actor'], at: string, note: string | null = null): ContractEvent => ({
  id: `${at}-${type}`,
  contract_id: CONTRACT_ID,
  type,
  actor,
  note,
  created_at: at,
});

describe('contractDocOf：網址、標題與狀態', () => {
  it('網址 id 是合約的 ID，案件 ID 是案件的 ID，標題用法定文件名', () => {
    const doc = contractDocOf(input());
    expect(doc.id).toBe(CONTRACT_ID);
    expect(doc.caseId).toBe(CASE_ID);
    expect(doc.caseTitle).toBe('台北市大安區某路 1 號');
    expect(doc.documentName).toBe('住宅租賃契約書');
    expect(doc.host).toBe('好厝管理股份有限公司');
  });

  it('沒有綁範本版本的舊合約維持舊的文件名，不因改名而改變', () => {
    const { templateVersion, ...legacy } = leaseFields;
    void templateVersion;
    expect(contractDocOf(input({ contract: contract({ fields: legacy } as Partial<Contract>) })).documentName).toBe('住宅租賃契約');
  });

  it('五種合約類型各有法定文件名', () => {
    const names = (['lease', 'management', 'master_lease', 'sublease', 'letting_mandate'] as const).map((contract_type) =>
      contractDocOf(input({ contract: contract({ contract_type, fields: { ...leaseFields, templateVersion: 6 } } as Partial<Contract>), caseRecord: { id: CASE_ID, title: 't', caseKind: contract_type, state: 'draft' } })).documentName,
    );
    expect(names).toEqual(['住宅租賃契約書', '租賃住宅委託管理契約書', '住宅包租契約書', '住宅轉租契約書', '房屋委託租賃契約書']);
  });

  it('合約狀態用合約的狀態名稱，帶法定稱謂', () => {
    expect(contractDocOf(input()).statusLabel).toBe('草稿');
    expect(contractDocOf(input({ contract: contract({ status: 'awaiting_tenant' }) })).statusLabel).toBe('待承租人簽');
    expect(contractDocOf(input({ contract: contract({ status: 'completed' }) })).statusLabel).toBe('已完成');
    expect(contractDocOf(input({ contract: contract({ status: 'declined' }) })).statusLabel).toBe('已拒簽');
    expect(contractDocOf(input({ contract: contract({ status: 'voided' }) })).statusLabel).toBe('已撤回');
  });
});

describe('contractDocOf：當事人', () => {
  it('稱謂取自業務定義的席位，名稱取自案件成員', () => {
    const doc = contractDocOf(
      input({
        members: [
          { relation: 'lessor', displayName: '陳大明' },
          { relation: 'lessee', displayName: '林小華' },
          { relation: 'co_lessee', displayName: '林小美' },
        ],
      }),
    );
    expect(doc.parties).toEqual([
      { relation: 'lessor', title: '出租人', names: ['陳大明'], note: null },
      { relation: 'lessee', title: '承租人', names: ['林小華', '林小美'], note: null },
    ]);
  });

  it('屋主那一方取自合約欄位（核對過的姓名），不取案件成員的帳號顯示名稱（#1286）', () => {
    const lease = contractDocOf(input({ members: [{ relation: 'lessor', displayName: 'lin' }, { relation: 'lessee', displayName: '林小華' }] }));
    expect(lease.parties.map((p) => [p.relation, p.names])).toEqual([['lessor', ['陳大明']], ['lessee', ['林小華']]]);
    const management = contractDocOf(
      input({
        contract: contract({ contract_type: 'management', fields: { mandatorName: '林雅華', mandataryName: '承辦乙', termStart: '2027-01-01', termEnd: '2027-12-31', feeMode: 'rent_percentage', feeValue: 8, extra: '', templateVersion: 6 } } as Partial<Contract>),
        caseRecord: { id: CASE_ID, title: 't', caseKind: 'management', state: 'draft' },
        members: [{ relation: 'mandator', displayName: 'lin' }],
      }),
    );
    expect(management.parties[0]).toEqual({ relation: 'mandator', title: '委託人', names: ['林雅華'], note: null });
  });

  it('案件成員還沒有這一方時，改用合約欄位裡的姓名；欄位也是空的就是沒有名稱', () => {
    const fromFields = contractDocOf(input());
    expect(fromFields.parties.map((p) => p.names)).toEqual([['陳大明'], ['林小華']]);
    const empty = contractDocOf(input({ contract: contract({ fields: { ...leaseFields, landlordName: '', tenantName: '' } } as Partial<Contract>) }));
    expect(empty.parties.map((p) => p.names)).toEqual([[], []]);
  });

  it('轉租與包租：欄位的甲方是出租的一方，依席位順序對上', () => {
    const doc = contractDocOf(
      input({
        contract: contract({ contract_type: 'sublease', fields: { ...leaseFields, landlordName: '包租公司', tenantName: '林小華' } } as Partial<Contract>),
        caseRecord: { id: CASE_ID, title: 't', caseKind: 'sublease', state: 'draft' },
        hostName: '包租公司',
      }),
    );
    expect(doc.parties.map((p) => [p.title, p.names])).toEqual([['包租業', ['包租公司']], ['承租人', ['林小華']]]);
  });

  it('包租：主辦業者是承租的一方，寫組織名稱；出租的一方取自合約欄位', () => {
    const doc = contractDocOf(
      input({
        contract: contract({ contract_type: 'master_lease', fields: { ...leaseFields, landlordName: '陳大明', tenantName: '承辦個人' } } as Partial<Contract>),
        caseRecord: { id: CASE_ID, title: 't', caseKind: 'master_lease', state: 'draft' },
        hostName: '好居包租公司',
      }),
    );
    expect(doc.parties.map((p) => [p.relation, p.names])).toEqual([['lessor', ['陳大明']], ['lessee', ['好居包租公司']]]);
  });

  it('主辦組織是哪一方，就寫組織名稱，不寫承辦的個人', () => {
    const doc = contractDocOf(
      input({
        contract: contract({ contract_type: 'management', fields: { mandatorName: '屋主甲', mandataryName: '承辦乙', termStart: '2027-01-01', termEnd: '2027-12-31', feeMode: 'rent_percentage', feeValue: 8, extra: '', templateVersion: 6 } } as Partial<Contract>),
        caseRecord: { id: CASE_ID, title: 't', caseKind: 'management', state: 'draft' },
        members: [
          { relation: 'mandator', displayName: '屋主甲' },
          { relation: 'mandatary', displayName: '承辦乙' },
        ],
      }),
    );
    expect(doc.parties).toEqual([
      { relation: 'mandator', title: '委託人', names: ['屋主甲'], note: null },
      { relation: 'mandatary', title: '受託人', names: ['好厝管理股份有限公司'], note: null },
    ]);
  });
});

describe('contractDocOf：簽署進度與下一步', () => {
  const signers = (...rows: Array<[role: 'party_a' | 'party_b' | 'practitioner', name: string, status: 'pending' | 'signed' | 'declined', signedAt: string | null]>) =>
    ({ status: 'in_progress' as const, signers: rows.map(([role, name, status, signedAt]) => ({ role, name, email: `${name}@example.com`, status, signedAt })) });

  it('草稿沒有簽署進度，下一步是送簽，由主辦組織做', () => {
    const doc = contractDocOf(input());
    expect(doc.signing).toEqual([]);
    expect(doc.nextStep).toEqual({ headline: '草稿，還沒送簽', owner: '好厝管理股份有限公司', tone: 'neutral' });
  });

  it('已完成但讀不到簽署任務（沒有回填的舊合約）時，照簽署順序列出步驟，不寫還沒送簽', () => {
    const doc = contractDocOf(input({ contract: contract({ status: 'completed' }), progress: null }));
    expect(doc.signing.length).toBeGreaterThan(0);
    expect(doc.signing.every((s) => s.status === 'signed')).toBe(true);
    expect(doc.signing.map((s) => s.role)).toEqual(['承租人', '出租人']);
    expect(JSON.stringify(doc)).not.toContain('還沒送簽');
  });

  it('簽署人用法定稱謂，已簽的帶台北日期，輪到的人是下一步', () => {
    const doc = contractDocOf(
      input({
        contract: contract({ status: 'awaiting_tenant' }),
        progress: signers(
          ['party_a', '陳大明', 'signed', '2026-12-14T16:30:00.000Z'],
          ['party_b', '林小華', 'pending', null],
          ['practitioner', '王經理', 'pending', null],
        ),
      }),
    );
    expect(doc.signing).toEqual([
      { order: 1, role: '出租人', name: '陳大明', note: null, status: 'signed', statusLabel: '已簽署', signedOn: '2026-12-15' },
      { order: 2, role: '承租人', name: '林小華', note: null, status: 'current', statusLabel: '輪到簽署', signedOn: null },
      { order: 3, role: '執業人員', name: '王經理', note: null, status: 'waiting', statusLabel: '等待前面的人', signedOn: null },
    ]);
    expect(doc.nextStep).toEqual({ headline: '等承租人簽署', owner: '林小華', tone: 'progress' });
  });

  it('拒簽的簽署人標為已拒簽，下一步寫原因', () => {
    const doc = contractDocOf(
      input({
        contract: contract({ status: 'declined', declined_reason: '租金打錯' }),
        progress: { status: 'declined', signers: [{ role: 'party_a', name: '陳大明', email: 'a@example.com', status: 'signed', signedAt: '2026-12-14T01:00:00.000Z' }, { role: 'party_b', name: '林小華', email: 'b@example.com', status: 'declined', signedAt: null }] },
      }),
    );
    expect(doc.signing.map((s) => [s.role, s.status, s.statusLabel])).toEqual([
      ['出租人', 'signed', '已簽署'],
      ['承租人', 'declined', '已拒簽'],
    ]);
    expect(doc.nextStep).toEqual({ headline: '承租人已拒簽：租金打錯', owner: '好厝管理股份有限公司', tone: 'error' });
  });

  it('完成與撤回的下一步', () => {
    expect(contractDocOf(input({ contract: contract({ status: 'completed' }) })).nextStep).toEqual({ headline: '已完成，所有簽署人都已簽署', owner: null, tone: 'success' });
    expect(contractDocOf(input({ contract: contract({ status: 'voided' }) })).nextStep).toEqual({ headline: '已撤回，要修改請複製為新草稿', owner: '好厝管理股份有限公司', tone: 'warning' });
  });

  it('簽署紀錄檔：完成後才可下載', () => {
    expect(contractDocOf(input()).signingRecord).toEqual({ downloadable: false, label: '簽署完成後才有簽署紀錄檔' });
    expect(contractDocOf(input({ contract: contract({ status: 'completed' }) })).signingRecord).toEqual({ downloadable: true, label: '簽署已完成，簽署紀錄檔在合約詳情下載' });
  });
});

describe('contractDocOf：合約條件', () => {
  const factsOf = (doc: ReturnType<typeof contractDocOf>) => Object.fromEntries(doc.facts.map((f) => [f.label, f.value]));

  it('租賃類：月租金、押金與租期', () => {
    const facts = factsOf(contractDocOf(input()));
    expect(facts).toMatchObject({ 狀態: '草稿', 主辦: '好厝管理股份有限公司', 月租金: 'NT$ 25,000', 押金: 'NT$ 50,000', 租期: '2027-01-01 至 2027-12-31' });
    expect(facts['案件種類']).toBe('租賃案件（草稿）');
  });

  it('委託管理：報酬依約定的形式，委託期間', () => {
    const doc = contractDocOf(
      input({
        contract: contract({ contract_type: 'management', fields: { mandatorName: '', mandataryName: '', termStart: '2027-01-01', termEnd: '2027-12-31', feeMode: 'rent_percentage', feeValue: 8, extra: '', templateVersion: 6 } } as Partial<Contract>),
        caseRecord: { id: CASE_ID, title: 't', caseKind: 'management', state: 'draft' },
      }),
    );
    expect(factsOf(doc)).toMatchObject({ 管理費: '租金的 8%', 委託期間: '2027-01-01 至 2027-12-31' });
  });

  it('還沒填的條件不列', () => {
    const doc = contractDocOf(input({ contract: contract({ fields: { ...leaseFields, rent: null, deposit: null, startDate: '', endDate: '' } } as Partial<Contract>) }));
    expect(doc.facts.map((f) => f.label)).toEqual(['狀態', '案件種類', '主辦']);
  });
});

describe('contractDocOf：設備附件、委託標的、關聯文件與歷程', () => {
  it('設備附件指到動產，提供者只在畫面顯示', () => {
    const doc = contractDocOf(input());
    expect(doc.equipment).toEqual([
      { movableId: 'MV0001', kind: '冷氣', name: '冷氣', provider: 'owner', providerLabel: '產權擁有方' },
      { movableId: 'MV0002', kind: '洗衣機', name: '洗衣機 ×2', provider: 'host', providerLabel: '主辦組織：好厝管理股份有限公司' },
    ]);
  });

  it('沒有設備附件是 null，不寫成空清單', () => {
    expect(contractDocOf(input({ contract: contract({ fields: { ...leaseFields, equipmentAnnex: [] } } as Partial<Contract>) })).equipment).toBeNull();
    expect(contractDocOf(input({ contract: contract({ fields: { ...leaseFields, equipmentAnnex: undefined } } as Partial<Contract>) })).equipment).toBeNull();
  });

  it('委託管理的委託標的清單：每個租賃單位的委託範圍', () => {
    const doc = contractDocOf(
      input({
        contract: contract({ contract_type: 'management', fields: { mandatorName: '', mandataryName: '', termStart: '', termEnd: '', feeMode: null, feeValue: null, extra: '' } } as Partial<Contract>),
        caseRecord: { id: CASE_ID, title: 't', caseKind: 'management', state: 'draft' },
        mandateItems: [{ propertyId: 'p1', propertyName: '忠孝大樓 3 樓', propertyAddress: '台北市某路 2 號', scopes: ['rent_collection', 'repair'] }],
      }),
    );
    expect(doc.targets).toEqual([{ unit: '忠孝大樓 3 樓', scope: ['收租', '修繕'] }]);
    expect(contractDocOf(input()).targets).toBeNull();
  });

  it('衍生自前一份合約時寫出前一份的編號末 6 碼', () => {
    expect(contractDocOf(input()).derivedFrom).toBeNull();
    expect(contractDocOf(input({ contract: contract({ derived_from: ulid('PREV01') }) })).derivedFrom).toBe('撤回後複製而來，前一份合約編號 PREV01');
  });

  it('從刊登的詢問擬出來的合約，連到那筆刊登', () => {
    expect(contractDocOf(input()).listingId).toBeNull();
    const doc = contractDocOf(input({ listing: { id: ulid('LST001'), status: 'published' } }));
    expect(doc.listingId).toBe(ulid('LST001'));
    expect(doc.listing).toBe('刊登中');
    expect(doc.listingPublished).toBe(true);
    const unlisted = contractDocOf(input({ listing: { id: ulid('LST001'), status: 'unlisted' } }));
    expect(unlisted.listing).toBe('已下架');
    expect(unlisted.listingPublished).toBe(false);
  });

  it('關聯文件：案件底下的其他簽署文件與狀態', () => {
    const doc = contractDocOf(input({ documents: [{ type: 'property_disclosure', status: 'signing' }, { type: 'sublease_consent', status: 'completed' }] }));
    expect(doc.linkedDocuments).toEqual([
      { title: '不動產說明書', statusLabel: '簽署中' },
      { title: '轉租同意確認書（附件二）', statusLabel: '已完成' },
    ]);
  });

  it('歷程依發生順序，日期是台北日期，拒簽附原因', () => {
    const doc = contractDocOf(
      input({
        events: [
          event('created', 'landlord', '2026-12-01T02:00:00.000Z'),
          event('sent', 'landlord', '2026-12-14T16:30:00.000Z'),
          event('declined', 'party_b', '2026-12-16T01:00:00.000Z', '租金打錯'),
        ],
      }),
    );
    expect(doc.history.map(({ on, label, note }) => ({ on, label, note }))).toEqual([
      { on: '2026-12-01', label: '建立合約', note: null },
      { on: '2026-12-15', label: '送簽', note: null },
      { on: '2026-12-16', label: '拒簽', note: '租金打錯' },
    ]);
  });

  it('歷程每一列有台北時間的時分與行為者稱謂；撤回的原因是備註（#943）', () => {
    const doc = contractDocOf(
      input({
        contract: contract({ status: 'voided' }),
        events: [{ ...event('voided', 'landlord', '2026-12-16T01:05:00.000Z'), note: '撤回原因：金額打錯' }],
      }),
    );
    expect(doc.history).toEqual([{ on: '2026-12-16', time: '09:05', label: '撤回', actor: '出租人', note: '撤回原因：金額打錯' }]);
  });

  it('衍生鏈：草稿帶前身的合約 ID；已撤回的來源帶衍生的新草稿；沒有衍生關聯的兩者都空（#943）', () => {
    const derived = contractDocOf(input({ contract: contract({ derived_from: '01HZ0000000000000000SRC001' }) }));
    expect(derived.derivedFromId).toBe('01HZ0000000000000000SRC001');
    const source = contractDocOf(input({ contract: contract({ status: 'voided' }), derivedContracts: [{ id: '01HZ0000000000000000NEW001', status: 'draft' }] }));
    expect(source.derivedContracts).toEqual([{ id: '01HZ0000000000000000NEW001', statusLabel: '草稿' }]);
    const none = contractDocOf(input({ contract: contract({ status: 'voided' }) }));
    expect([none.derivedFromId, none.derivedContracts]).toEqual([null, []]);
  });
});

describe('contractDocOf：送簽之後不提供改寫', () => {
  it('輸出只有一個動作欄位 actions（#941），沒有編輯、刪除、退回草稿的欄位，簽署中的 actions 也沒有改寫入口', () => {
    const doc = contractDocOf(input({ contract: contract({ status: 'awaiting_tenant' }) })) as unknown as Record<string, unknown>;
    expect(Object.keys(doc).filter((k) => /action|edit|delete|revert|redraft/i.test(k))).toEqual(['actions']);
    expect(doc.actions).not.toContain('edit');
    expect(doc.actions).not.toContain('delete');
  });
});

describe('contractDocOf：附件（#862）', () => {
  const masterLease = (templateVersion: number, contract_type: Contract['contract_type'] = 'master_lease') =>
    contractDocOf(input({ contract: contract({ contract_type, fields: { ...leaseFields, templateVersion } } as Partial<Contract>), caseRecord: { id: CASE_ID, title: 't', caseKind: contract_type, state: 'draft' } }));

  it('包租契約書範本 v4 以上有附件一與附件三，順序照官方', () => {
    expect(masterLease(4).attachments).toEqual([
      { kind: 'condition', label: '附件一　租賃標的現況確認書' },
      { kind: 'repair', label: '附件三　出租人負擔修繕費用之項目及範圍確認書' },
    ]);
  });

  it('包租契約書 v3 以下與其他合約類型沒有附件', () => {
    expect(masterLease(3).attachments).toBeNull();
    expect(masterLease(6, 'lease').attachments).toBeNull();
    expect(masterLease(6, 'sublease').attachments).toBeNull();
  });
});

describe('contractDocOf：操作區（#941）', () => {
  const actions = (over: Partial<ContractDocInput>) => contractDocOf(input(over)).actions;

  it('草稿、已拒簽、已撤回、已完成各出現該狀態接得上的操作', () => {
    // 草稿有繼續編輯（#949）
    expect(actions({})).toEqual(['edit', 'preview_pdf']);
    expect(actions({ contract: contract({ status: 'declined' }) })).toEqual(['copy', 'preview_pdf']);
    expect(actions({ contract: contract({ status: 'voided' }) })).toEqual(['copy', 'preview_pdf']);
    expect(actions({ contract: contract({ status: 'completed' }) })).toEqual(['signed_pdf', 'audit_trail', 'preview_pdf']);
  });

  it('簽署中沒有簽署進度（讀不到簽署任務）時，只有撤回與預覽 PDF，沒有重寄與簽署連結', () => {
    expect(actions({ contract: contract({ status: 'awaiting_tenant' }) })).toEqual(['void', 'preview_pdf']);
  });

  const signingProgress = {
    status: 'in_progress' as const,
    signers: [
      { role: 'party_b' as const, name: '王小明', email: 'wang@example.com', status: 'pending' as const, signedAt: null },
      { role: 'party_a' as const, name: '李房東', email: 'li@example.com', status: 'pending' as const, signedAt: null },
    ],
  };
  const signing = (over: Partial<ContractDocInput> = {}) =>
    contractDocOf(input({ contract: contract({ status: 'awaiting_tenant' }), progress: signingProgress, ...over }));

  it('簽署中、有目前簽署人、有寫入權限：重寄與取得簽署連結出現，並帶目前簽署人的姓名與 email（#944）', () => {
    const doc = signing();
    expect(doc.actions).toEqual(['void', 'resend', 'sign_link', 'preview_pdf']);
    expect(doc.currentSigner).toEqual({ name: '王小明', email: 'wang@example.com' });
  });

  it('紙本簽署不出現', () => {
    const doc = signing({ contract: contract({ status: 'awaiting_tenant', signing_method: 'paper' }) });
    expect(doc.actions).toEqual(['void', 'preview_pdf']);
    expect(doc.currentSigner).toBeNull();
  });

  it('沒有寫入權限：不出現，頁面資料也不帶簽署人的 email', () => {
    const doc = signing({ canWrite: false, canVoid: false, canSign: false });
    expect(doc.actions).toEqual(['preview_pdf']);
    expect(doc.currentSigner).toBeNull();
    expect(JSON.stringify(doc)).not.toContain('wang@example.com');
  });

  it('只有撤回的權限（委託結束之後，#1668）：只有撤回，簽署人的 email 不下發', () => {
    const doc = signing({ canWrite: false, canVoid: true, canSign: false });
    expect(doc.actions).toEqual(['void', 'preview_pdf']);
    expect(doc.currentSigner).toBeNull();
    expect(JSON.stringify(doc)).not.toContain('wang@example.com');
  });

  it('有寫入權限但沒有 contract.resend 與 contract.sign_link 的權限：兩個操作與簽署人 email 都不下發', () => {
    const doc = signing({ canWrite: true, canSign: false });
    expect(doc.actions).toEqual(['void', 'preview_pdf']);
    expect(doc.currentSigner).toBeNull();
    expect(JSON.stringify(doc)).not.toContain('wang@example.com');
  });

  it('簽署已結束的狀態沒有 currentSigner', () => {
    expect(signing({ contract: contract({ status: 'completed' }) }).currentSigner).toBeNull();
  });

  it('沒有寫入權限時看不到寫入操作，讀取操作照舊', () => {
    expect(actions({ canWrite: false })).toEqual(['preview_pdf']);
    expect(actions({ contract: contract({ status: 'completed' }), canWrite: false })).toEqual(['signed_pdf', 'audit_trail', 'preview_pdf']);
  });
});

describe('補抓已簽文件（#942）', () => {
  const done = (over: Partial<ContractDocInput> = {}) => contractDocOf(input({ contract: contract({ status: 'completed' }), ...over }));
  it('已完成、檔案有缺、有補抓權限：actions 帶補抓', () => {
    expect(done({ canRefetch: true, filesMissing: true }).actions).toEqual(['signed_pdf', 'audit_trail', 'refetch_files', 'preview_pdf']);
  });
  it('檔案都在或沒有補抓權限：不帶補抓', () => {
    expect(done({ canRefetch: true, filesMissing: false }).actions).not.toContain('refetch_files');
    expect(done({ canRefetch: false, filesMissing: true }).actions).not.toContain('refetch_files');
    expect(done().actions).not.toContain('refetch_files');
  });
  it('簽署中的合約即使旗標為真也沒有已簽 PDF 與補抓', () => {
    const doc = contractDocOf(input({ contract: contract({ status: 'awaiting_tenant' }), canRefetch: true, filesMissing: true }));
    expect(doc.actions).not.toContain('signed_pdf');
    expect(doc.actions).not.toContain('refetch_files');
  });
  it('紙本簽署的已完成合約沒有 簽署紀錄檔 下載', () => {
    expect(done({ contract: contract({ status: 'completed', signing_method: 'paper' }) }).actions).toEqual(['signed_pdf', 'preview_pdf']);
  });
  it('紙本送出後的合約帶紙本旗標（#1085）：簽署中與已完成是真；線上簽署與草稿不是', () => {
    expect(done({ contract: contract({ status: 'completed', signing_method: 'paper' }) }).paper).toBe(true);
    expect(contractDocOf(input({ contract: contract({ status: 'awaiting_tenant', signing_method: 'paper' }) })).paper).toBe(true);
    expect(done().paper).toBe(false);
    expect(contractDocOf(input({ contract: contract({ status: 'draft', signing_method: 'paper' }) })).paper).toBe(false);
  });
});

describe('contractDocOf：草稿的送簽前判斷（#945、#1116）', () => {
  // 判斷是送簽前檢查（lib/contracts/send-check）的結果，由載入函式傳入；這裡測它怎麼決定送簽按鈕與缺項
  const ready = { contract: contract(), sendCheck: { reasons: [], caseId: CASE_ID } };

  it('送簽前檢查沒有原因、有寫入權限：操作有送簽，帶簽署順序給確認視窗，沒有缺項', () => {
    const doc = contractDocOf(input(ready));
    expect(doc.actions).toEqual(['edit', 'send', 'preview_pdf']);
    expect(doc.sendPlan?.blockers).toEqual([]);
    expect(doc.sendPlan?.signers.map((s) => `${s.order}.${s.role}.${s.name}`)).toEqual(['1.承租人.林小華', '2.出租人.陳大明']);
  });

  it('送簽前檢查有原因：沒有送簽，原因列在 sendPlan，讓畫面寫出還差哪幾項（含要讀資料庫才知道的出租權源）', () => {
    const sendCheck = { reasons: [{ code: 'fields_missing' as const, message: '租金還沒填', field: '租金' }, { code: 'property_not_verified' as const, message: '物件尚未通過平台的文件核對' }], caseId: CASE_ID };
    const doc = contractDocOf(input({ ...ready, sendCheck }));
    expect(doc.actions).toEqual(['edit', 'preview_pdf']);
    expect(doc.sendPlan?.blockers).toEqual(['租金還沒填', '物件尚未通過平台的文件核對']);
  });

  it('沒有送簽前檢查的結果：不給送簽，不讓人按了才被擋下', () => {
    const doc = contractDocOf(input({ contract: contract() }));
    expect(doc.actions).not.toContain('send');
    expect(doc.sendPlan ?? null).toBeNull();
  });

  it('沒有寫入權限的人：沒有送簽，也不帶 sendPlan（簽署人姓名與缺項不給唯讀的人）', () => {
    const doc = contractDocOf(input({ ...ready, canWrite: false }));
    expect(doc.actions).toEqual(['preview_pdf']);
    expect(doc.sendPlan ?? null).toBeNull();
  });

  it('送簽之後的合約沒有 sendPlan', () => {
    expect(contractDocOf(input({ contract: contract({ status: 'awaiting_tenant' }) })).sendPlan ?? null).toBeNull();
  });
});

describe('contractDocOf：法務審閱標示（#1195）', () => {
  const NAMES = { lease: '住宅租賃契約書', management: '住宅租賃委託管理契約書', master_lease: '住宅包租契約書', sublease: '住宅轉租契約書', letting_mandate: '房屋委託租賃契約書' } as const;
  const bound = (type: Contract['contract_type'], templateId: string | undefined, templateVersion: number | undefined) =>
    contract({ contract_type: type, fields: { ...leaseFields, templateId, templateVersion } as unknown as Contract['fields'] } as unknown as Partial<Contract>);
  const latest = (type: Contract['contract_type']) => currentTemplate(type)!;

  it.each(Object.keys(NAMES) as (keyof typeof NAMES)[])('%s：綁定的範本未經法務審閱時顯示，文字和 PDF 同一個函式', (type) => {
    const t = latest(type);
    const doc = contractDocOf(input({ contract: bound(type, t.id, t.version) }));
    expect(doc.legalNotice).toBe(unreviewedNotice(t));
    expect(doc.legalNotice).toContain('未經法務審閱，不得用於正式簽約');
  });

  it('包租契約書範本 v4 的句子帶範本名稱與版本', () => {
    expect(contractDocOf(input({ contract: bound('master_lease', 'master-lease-agreement', 4) })).legalNotice).toBe('住宅包租契約書範本 v4 未經法務審閱，不得用於正式簽約');
  });

  it('綁定的範本查不到（沒綁、或版本不在登錄）：顯示通用句', () => {
    const generic = '本文件的範本未經法務審閱，不得用於正式簽約';
    expect(contractDocOf(input({ contract: bound('lease', undefined, undefined) })).legalNotice).toBe(generic);
    expect(contractDocOf(input({ contract: bound('master_lease', 'master-lease-agreement', 999) })).legalNotice).toBe(generic);
  });

  it('範本已審閱：不顯示', () => {
    const reviewed = { ...latest('lease'), legalReviewed: true };
    vi.mocked(boundTemplateOf).mockReturnValueOnce(reviewed);
    expect(contractDocOf(input()).legalNotice).toBeNull();
  });
});

describe('contractDocOf：包租契約書的簽約日（#1315）', () => {
  const masterFields = { ...leaseFields, templateVersion: 5, contractDate: '2026-12-20' };
  const masterInput = (over: Partial<Contract>, progress: ContractDocInput['progress'] = null) =>
    input({ contract: contract({ contract_type: 'master_lease', status: 'completed', fields: masterFields, ...over } as Partial<Contract>), caseRecord: { id: CASE_ID, title: 't', caseKind: 'master_lease', state: 'active' }, progress });
  const signed = (role: 'party_a' | 'party_b' | 'practitioner', signedAt: string, concurrentRoles?: Array<'party_a' | 'party_b'>) => ({ role, name: role, email: `${role}@example.com`, status: 'signed' as const, signedAt, ...(concurrentRoles ? { concurrentRoles } : {}) });
  const factOf = (doc: ReturnType<typeof contractDocOf>) => doc.facts.find((f) => f.label === '簽約日')?.value ?? null;

  it('線上：簽約日是租賃雙方都簽完的那一天（台北日期），不是業者填的立約日；執業人員較晚簽不影響', () => {
    const doc = contractDocOf(
      masterInput(
        { signing_method: 'online' },
        { status: 'completed', signers: [signed('party_a', '2026-12-21T02:00:00.000Z'), signed('party_b', '2026-12-22T16:30:00.000Z'), signed('practitioner', '2026-12-25T02:00:00.000Z')] },
      ),
    );
    expect(doc.contractDate).toBe('2026-12-23');
    expect(factOf(doc)).toBe('2026-12-23');
  });

  it('線上：兼任出租人的執業人員簽署算出租人簽署', () => {
    const doc = contractDocOf(masterInput({ signing_method: 'online' }, { status: 'completed', signers: [signed('practitioner', '2026-12-21T02:00:00.000Z', ['party_a']), signed('party_b', '2026-12-20T02:00:00.000Z')] }));
    expect(doc.contractDate).toBe('2026-12-21');
  });

  it('線上：一方有兩位簽署人時，等兩位都簽完；有一位還沒簽就不寫', () => {
    const done = contractDocOf(masterInput({ signing_method: 'online' }, { status: 'completed', signers: [signed('party_a', '2026-12-20T02:00:00.000Z'), signed('party_a', '2026-12-24T02:00:00.000Z'), signed('party_b', '2026-12-21T02:00:00.000Z')] }));
    expect(done.contractDate).toBe('2026-12-24');
    const pending = contractDocOf(masterInput({ signing_method: 'online' }, { status: 'completed', signers: [signed('party_a', '2026-12-20T02:00:00.000Z'), { ...signed('party_a', ''), status: 'pending' as const, signedAt: null }, signed('party_b', '2026-12-21T02:00:00.000Z')] }));
    expect(pending.contractDate).toBeNull();
  });

  it('線上：讀不到雙方的簽署日時不寫', () => {
    expect(contractDocOf(masterInput({ signing_method: 'online' }, null)).contractDate).toBeNull();
    expect(factOf(contractDocOf(masterInput({ signing_method: 'online' }, null)))).toBeNull();
  });

  it('紙本：簽約日是業者填的立約日', () => {
    expect(contractDocOf(masterInput({ signing_method: 'paper' })).contractDate).toBe('2026-12-20');
  });

  it('範本 v4：契約書印的是立約日，畫面也寫它', () => {
    expect(contractDocOf(masterInput({ signing_method: 'online', fields: { ...masterFields, templateVersion: 4 } } as Partial<Contract>)).contractDate).toBe('2026-12-20');
  });

  it('還沒簽完、其他合約類型：不寫', () => {
    expect(contractDocOf(masterInput({ status: 'awaiting_tenant', signing_method: 'paper' })).contractDate).toBeNull();
    expect(contractDocOf(input({ contract: contract({ status: 'completed' }) })).contractDate).toBeNull();
  });
});
