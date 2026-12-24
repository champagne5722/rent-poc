import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { copyContractAsDraft, createContract, getContract, saveDraft } from './contracts';
import { withTx } from './pg/database';
import { setupRouteDb, type RouteDb } from './pg/route-test-kit';
import type { OrgTx } from './pg/with-tx';
// 這裡測的是 v6 以下的條文與快照機制。新草稿綁 v6（template-registry 的 NEW_DRAFT_VERSION_CAP，#1335），v7 的條文另在 lease-notice/ 測
import {
  DEFAULT_TEMPLATE_V6 as DEFAULT_TEMPLATE,
  OPTIONAL_CLAUSES,
  bindTemplate,
  clauseSnapshots,
  findClause,
  upgradeNotice,
  upgradedTemplateBinding,
} from './clause-library';
import { buildContractClauses } from './contract-clauses';
import { upgradeDraftFields } from './contract-wizard';
import type { LeaseContract, LeaseContractFields, ContractStatus, OptionalClause } from './types';

// 快照落地測試（ADR-0005 §版本化＋建約即快照）：條款存進合約資料後，
// 平台條款庫怎麼改版都不能回頭改動既有合約與草稿。合約在 PostgreSQL（PGlite），fields 是 jsonb。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const load = async (id: string): Promise<LeaseContract> => (await inA((tx) => getContract(tx, id))) as LeaseContract;
const setStatus = (id: string, status: ContractStatus) =>
  inA((tx) => tx.query('UPDATE org.contracts SET status = $2 WHERE id = $1', [id, status]));

// 假裝平台把「寵物飼養」改版了
const BUMPED_LIBRARY: OptionalClause[] = OPTIONAL_CLAUSES.map((clause) =>
  clause.id === 'pet' ? { ...clause, version: clause.version + 1, body: '（改版後的寵物條款條文）' } : { ...clause }
);
const BUMPED_TEMPLATE = { ...DEFAULT_TEMPLATE, version: DEFAULT_TEMPLATE.version + 1 };
const BUMPED = { template: BUMPED_TEMPLATE, library: BUMPED_LIBRARY };

function contractFields(patch: Partial<LeaseContractFields> = {}): LeaseContractFields {
  return {
    landlordName: '王大明',
    landlordEmail: 'landlord@example.com',
    tenantName: '陳小美',
    tenantEmail: 'tenant@example.com',
    propertyName: '大安區溫馨兩房',
    propertyAddress: '台北市大安區和平東路二段 100 號 3 樓',
    propertyType: '整層住家',
    propertySize: 25,
    equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }],
    rent: 28000,
    deposit: 56000,
    startDate: '2026-09-01',
    endDate: '2027-08-31',
    payDay: 5,
    extra: '',
    ...bindTemplate(['pet'], { template: DEFAULT_TEMPLATE }),
    ...patch,
  };
}

async function seedDraft(fields: LeaseContractFields = contractFields()): Promise<LeaseContract> {
  const id = await inA((tx) => createContract(tx, { property_id: null, fields }));
  return load(id);
}

/** 模擬 PUT /api/contracts/[id] 的草稿保存 */
async function saveDraftFields(id: string, fields: LeaseContractFields): Promise<LeaseContract> {
  await inA((tx) => saveDraft(tx, id, { fields, signature_fields: [] }));
  return load(id);
}

describe('建約時的範本綁定與條款快照', () => {
  it('合約存的是完整條文，不是條款 id', async () => {
    const contract = await seedDraft();
    expect(contract.fields.templateId).toBe(DEFAULT_TEMPLATE.id);
    expect(contract.fields.templateVersion).toBe(DEFAULT_TEMPLATE.version);
    expect(clauseSnapshots(contract.fields)).toEqual([{ ...findClause('pet')! }]);
  });

  it('平台條款改版不動既有草稿的快照，只是多了升版提示', async () => {
    const contract = await seedDraft();
    const reloaded = await load(contract.id);
    expect(clauseSnapshots(reloaded.fields)[0].body).toBe(findClause('pet')!.body);
    expect(clauseSnapshots(reloaded.fields)[0].version).toBe(findClause('pet')!.version);

    const notice = upgradeNotice(reloaded.fields, BUMPED);
    expect(notice.hasUpgrade).toBe(true);
    expect(notice.clauses.map((c) => c.id)).toEqual(['pet']);
  });

  it('平台條款改版不影響已送簽合約產出的條文', async () => {
    const contract = await seedDraft();
    await setStatus(contract.id, 'awaiting_tenant');
    const sent = await load(contract.id);
    const clauses = buildContractClauses(sent.fields);
    // 範本 v5 起第一條是契約審閱期（MIL-242），所以勾選的條款是第九條
    expect(clauses[8]).toEqual({ title: '第九條　寵物飼養', body: findClause('pet')!.body });
    expect(clauses[8].body).not.toContain('改版後');
  });

  it('沒勾任何條款的合約條款區是十條（範本 v5 第一條是契約審閱期，MIL-242）', async () => {
    const contract = await seedDraft(contractFields(bindTemplate([], { template: DEFAULT_TEMPLATE })));
    expect(buildContractClauses(contract.fields)).toHaveLength(10);
  });
});

describe('複製為新草稿', () => {
  it('沿用來源合約的快照，不會被平台當下的版本蓋掉', async () => {
    const source = await seedDraft();
    await setStatus(source.id, 'voided');

    const copy = await load((await inA((tx) => copyContractAsDraft(tx, source.id)))!);
    expect(copy.fields.templateVersion).toBe(source.fields.templateVersion);
    expect(clauseSnapshots(copy.fields)).toEqual(clauseSnapshots(source.fields));
    expect(upgradeNotice(copy.fields, BUMPED).hasUpgrade).toBe(true);
  });
});

describe('草稿升版重建', () => {
  it('升版後只有這份草稿重新快照，其他合約不受影響', async () => {
    const other = await seedDraft();
    const draft = await seedDraft();

    const upgraded = await saveDraftFields(draft.id, {
      ...draft.fields,
      ...upgradedTemplateBinding(draft.fields, BUMPED),
    });
    expect(upgraded.fields.templateVersion).toBe(BUMPED_TEMPLATE.version);
    expect(clauseSnapshots(upgraded.fields)[0].body).toBe('（改版後的寵物條款條文）');
    expect(upgradeNotice(upgraded.fields, BUMPED).hasUpgrade).toBe(false);

    const untouched = await load(other.id);
    expect(clauseSnapshots(untouched.fields)[0].body).toBe(findClause('pet')!.body);
  });

  it('升版不強制：不升版的草稿照樣可以留著提示往下走', async () => {
    const draft = await seedDraft();
    const status: ContractStatus = (await load(draft.id)).status;
    expect(status).toBe('draft');
    expect(upgradeNotice(draft.fields, BUMPED).hasUpgrade).toBe(true);
    expect(clauseSnapshots(draft.fields)[0].version).toBe(findClause('pet')!.version);
  });
});

// 範本 v1 → v2（MIL-29、ADR-0008）：第一次真的用到 ADR-0005 的草稿升版提示流程。
describe('範本 v1 草稿升到 v2', () => {
  /** 綁範本 v1 的草稿，設備列在本文 */
  function v1Fields(): LeaseContractFields {
    return contractFields({
      templateVersion: 1,
      equipmentAnnex: [
        { movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' },
        { movableId: '01MVB0000000000000PE6K28Z4', provider: 'host', name: '洗衣機', quantity: 1, repair: 'landlord', note: '' },
      ],
    });
  }

  it('v1 草稿看得到範本升版提示', async () => {
    const draft = await seedDraft(v1Fields());
    const notice = upgradeNotice(draft.fields, { template: DEFAULT_TEMPLATE });
    expect(notice.hasUpgrade).toBe(true);
    expect(notice.template).toEqual({ from: 1, to: DEFAULT_TEMPLATE.version });
  });

  it('不升版的 v1 草稿條文照舊在本文列舉設備', async () => {
    const draft = await seedDraft(v1Fields());
    const equipmentClause = buildContractClauses(draft.fields)[4];
    expect(equipmentClause.title).toBe('第五條　附屬設備');
    expect(equipmentClause.body).toContain('本房屋現有附屬設備如下：冷氣 ×2、洗衣機');
  });

  it('升版重建後綁 v2、設備附件列不變、條文改為引用附件', async () => {
    const other = await seedDraft(v1Fields());
    const draft = await seedDraft(v1Fields());

    const upgraded = await saveDraftFields(draft.id, upgradeDraftFields(draft.fields));
    expect(upgraded.fields.templateVersion).toBe(DEFAULT_TEMPLATE.version);
    expect(upgraded.fields.equipmentAnnex).toEqual([
      { movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' },
      { movableId: '01MVB0000000000000PE6K28Z4', provider: 'host', name: '洗衣機', quantity: 1, repair: 'landlord', note: '' },
    ]);
    expect(buildContractClauses(upgraded.fields)[5].body).toContain('詳如附件');
    expect(upgradeNotice(upgraded.fields, { template: DEFAULT_TEMPLATE }).hasUpgrade).toBe(false);

    // 其他 v1 合約不受影響
    const untouched = await load(other.id);
    expect(untouched.fields.templateVersion).toBe(1);
    expect(buildContractClauses(untouched.fields)[4].body).toContain('本房屋現有附屬設備如下');
  });
});
