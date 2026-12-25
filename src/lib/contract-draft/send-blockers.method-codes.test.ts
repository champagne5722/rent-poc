import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindTemplate, LEASE_TEMPLATE_V7 } from '../clause-library';
import { createContract, getContract, setDraftSigningMethod } from '../contracts';
import { deliverContractAs } from '../contracts/review-delivery-test-kit';
import { evaluateContractSend, loadSendFacts, sendCheckReasons, type SendFacts } from '../contracts/send-check';
import { createVerifiedProperty } from '../ownership/test-kit';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import { createSeedPracticeRegistry, type PracticeRegistryResolution } from '../practice-registry';
import { loadSendInputs, prepareContractSend } from '../practitioner-assignment/send';
import { defaultStatusAnnex } from '../status-annex';
import type { Contract, ContractFields, SignatureField } from '../types';
import { ONLINE_ONLY_CODES, PAPER_ONLY_CODES, mergeDraftBlockers } from './send-blockers';
import { initialFieldsFor } from '../contract-types';
import { FILLED_MASTER_ANNEXES } from '../master-lease-annex/filled.fixture';

// 對照測試（#1137）：畫面把「只屬於一種簽署方式」的原因碼列成兩份清單（send-blockers.ts），剛改選、檢查還沒更新時用它過濾。
// 檢查本身不看這兩份清單，所以用實際的檢查產生原因：同一份資料分別用線上與紙本檢查，只出現在其中一邊的原因碼，
// 必須和兩份清單完全一致。檢查新增、改名或改變哪一種方式才列某項時，這個測試會失敗，提醒同步清單。

const NOW = new Date('2026-11-09T12:00:00+08:00');
const AT = '2026-11-09T12:00:00+08:00';
const BOXES: SignatureField[] = [
  { id: 'b', signer: 'party_b', slot: 'lease.self_managed.party_b', page: 1, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'a', signer: 'party_a', slot: 'lease.self_managed.party_a', page: 1, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
];
const READY = { landlordName: '王大明', landlordEmail: 'landlord@example.com', tenantName: '李小華', tenantEmail: 'tenant@example.com', startDate: '2026-12-01', endDate: '2027-11-30', rent: 20000 };

// 紙本「沒有需要確認的對方」不容易靠資料布置出來（規則表的席位決定），讓這一項的簽署人清單可以替換成空的
const override = vi.hoisted(() => ({ emptySigners: false }));
vi.mock('../practitioner-assignment/send', async (importOriginal) => {
  const original = await importOriginal<typeof import('../practitioner-assignment/send')>();
  return {
    ...original,
    prepareContractSend: async (...args: Parameters<typeof original.prepareContractSend>) => {
      const prepared = await original.prepareContractSend(...args);
      return override.emptySigners && prepared.ok ? { ...prepared, signers: [] } : prepared;
    },
  };
});

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());
afterEach(() => {
  override.emptySigners = false;
  vi.unstubAllEnvs();
});

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

async function contractOf(fields: object, signatureFields: SignatureField[], deliveredDaysAgo: number | null): Promise<string> {
  const propertyId = await createVerifiedProperty(kit);
  const id = await inA((tx) => createContract(tx, { property_id: propertyId, fields: { ...bindTemplate(), ...fields } as ContractFields, signature_fields: signatureFields }));
  await inA((tx) => setDraftSigningMethod(tx, id, 'online'));
  if (deliveredDaysAgo !== null) await deliverContractAs(kit.orgA, id, deliveredDaysAgo === 0 ? undefined : `2026-11-0${9 - deliveredDaysAgo}`);
  return id;
}

const factsOf = (id: string): Promise<SendFacts> => inA(async (tx) => loadSendFacts(tx, (await getContract(tx, id))!));
const codesOf = (reasons: readonly { code: string }[]) => new Set(reasons.map((r) => r.code));

/** 同一份資料用兩種方式檢查，回只出現在其中一邊的原因碼。 */
function onlyOneSide(online: Set<string>, paper: Set<string>) {
  return { online: [...online].filter((c) => !paper.has(c)), paper: [...paper].filter((c) => !online.has(c)) };
}

describe('只屬於一種簽署方式的原因碼，和送簽檢查實際產生的一致（#1137）', () => {
  const seenOnline = new Set<string>();
  const seenPaper = new Set<string>();
  const record = (diff: { online: string[]; paper: string[] }) => {
    diff.online.forEach((c) => seenOnline.add(c));
    diff.paper.forEach((c) => seenPaper.add(c));
  };

  it('簽名框、審閱期（沒交付）、代辦帳號：線上才列', async () => {
    const id = await contractOf({ ...READY, landlordEmail: 'owner-abc@proxy.invalid' }, [], null);
    const facts = await factsOf(id);
    const online = codesOf(sendCheckReasons(await evaluateContractSend(facts, 'online', NOW)));
    const paper = codesOf(sendCheckReasons(await evaluateContractSend(facts, 'paper', NOW)));
    const diff = onlyOneSide(online, paper);
    expect(diff.online).toEqual(expect.arrayContaining(['signature_field_missing', 'review_not_delivered', 'proxy_owner_online_sign_unavailable']));
    record(diff);
  });

  it('審閱期（交付了但還沒滿）：線上才列', async () => {
    const facts = await factsOf(await contractOf(READY, BOXES, 1));
    const diff = onlyOneSide(codesOf(sendCheckReasons(await evaluateContractSend(facts, 'online', NOW))), codesOf(sendCheckReasons(await evaluateContractSend(facts, 'paper', NOW))));
    expect(diff.online).toContain('review_period_open');
    record(diff);
  });

  it('現況確認附件頁沒有簽名框：線上才列', async () => {
    const SLOT = 'lease.master_lease.practitioner';
    const body = [
      { id: 'b', signer: 'party_b', slot: 'lease.master_lease.party_b', page: 1, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
      { id: 'p', signer: 'practitioner', slot: SLOT, page: 1, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
      { id: 'a', signer: 'party_a', slot: 'lease.master_lease.party_a', page: 1, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
    ] as SignatureField[];
    const annex = defaultStatusAnnex();
    const id = await contractOf(
      { routing: { caseKind: 'sublease', brokerMediated: false }, landlordName: '王建國', landlordEmail: 'wang.jianguo@beichen.example.com', tenantName: '王租客', tenantEmail: 'tenant@example.com', propertyName: '測試物件', propertyAddress: '台北市中正區測試路 1 號', propertyType: '整層住家', propertySize: 25, equipmentAnnex: [], rent: 25000, deposit: 50000, startDate: '2027-01-01', endDate: '2027-12-31', payDay: 5, extra: '', statusAnnex: { ...annex, rows: annex.rows.map((r) => ({ ...r, status: 'normal' as const })) } },
      body,
      0,
    );
    const seed: PracticeRegistryResolution = { available: true, registry: createSeedPracticeRegistry({ today: () => '2026-11-09' }) };
    const { contract, inputs } = await inA(async (tx) => ({ contract: (await getContract(tx, id))!, inputs: await loadSendInputs(tx, id) }));
    const pages = { pageCount: 3, signaturePage: 1, statusAnnexPage: 2 };
    const online = await prepareContractSend(contract, inputs, seed, AT, { pages, method: 'online' });
    const paper = await prepareContractSend(contract, inputs, seed, AT, { pages, method: 'paper' });
    const codes = (p: typeof online) => codesOf(p.ok ? [] : p.reasons);
    const diff = onlyOneSide(codes(online), codes(paper));
    expect(diff.online).toContain('status_annex_signature_missing');
    record(diff);
  });

  it('存著的簽名框落在不存在的頁上、簽署人不是這份合約的席位：線上才列（#1521）', async () => {
    const stale = [
      ...BOXES,
      { id: 'gone', signer: 'party_b', slot: 'lease.self_managed.party_b', page: 99, x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
      { id: 'orphan', signer: 'practitioner', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
    ] as SignatureField[];
    const facts = await factsOf(await contractOf(READY, stale, 0));
    const diff = onlyOneSide(codesOf(sendCheckReasons(await evaluateContractSend(facts, 'online', NOW))), codesOf(sendCheckReasons(await evaluateContractSend(facts, 'paper', NOW))));
    expect(diff.online).toEqual(expect.arrayContaining(['signature_field_off_page', 'signature_field_unknown_seat']));
    record(diff);
  });

  it('簽名框不在簽署頁（住宅租賃契約 v7）：線上才列（#1492）', async () => {
    const facts = await factsOf(await contractOf({ ...READY, ...bindTemplate([], { template: LEASE_TEMPLATE_V7 }) }, BOXES.map((b) => ({ ...b, page: 0 })), 0));
    const diff = onlyOneSide(codesOf(sendCheckReasons(await evaluateContractSend(facts, 'online', NOW))), codesOf(sendCheckReasons(await evaluateContractSend(facts, 'paper', NOW))));
    expect(diff.online).toEqual(['signature_page_field_missing']);
    record(diff);
  });

  it('分流條件不支援紙本：紙本才列 paper_not_supported', async () => {
    const facts = await factsOf(await contractOf(READY, BOXES, 0));
    const broken: SendFacts = {
      ...facts,
      contract: { ...facts.contract, fields: { ...facts.contract.fields, routing: { caseKind: 'nonsense' } } } as unknown as Contract,
      inputs: { ...facts.inputs, routing: { ok: false, code: 'invalid_routing', reason: '分流條件不完整' } },
    };
    const diff = onlyOneSide(codesOf(sendCheckReasons(await evaluateContractSend(broken, 'online', NOW))), codesOf(sendCheckReasons(await evaluateContractSend(broken, 'paper', NOW))));
    expect(diff.paper).toContain('paper_not_supported');
    record(diff);
  });

  it('簽署人裡沒有需要確認的對方：紙本才列 paper_no_counterparty', async () => {
    const facts = await factsOf(await contractOf(READY, BOXES, 0));
    override.emptySigners = true;
    const online = codesOf(sendCheckReasons(await evaluateContractSend(facts, 'online', NOW)));
    const paper = codesOf(sendCheckReasons(await evaluateContractSend(facts, 'paper', NOW)));
    const diff = onlyOneSide(online, paper);
    expect(diff.paper).toContain('paper_no_counterparty');
    record(diff);
  });

  it('兩份清單和實際只出現在一邊的原因碼完全相同', () => {
    expect([...seenOnline].sort()).toEqual([...ONLINE_ONLY_CODES].sort());
    expect([...seenPaper].sort()).toEqual([...PAPER_ONLY_CODES].sort());
  });
});

describe('包租契約書範本 v5 的立約日只屬於紙本（#1315）', () => {
  it('原因碼兩種方式都是 fields_missing；剛從紙本改選線上、檢查還沒更新時，「送簽前還差」立刻不列立約日', async () => {
    const propertyId = await createVerifiedProperty(kit);
    const fields = {
      ...(initialFieldsFor('master_lease', { property: { id: propertyId, name: '整戶', address: '台北市大安區某路 1 號', type: '整層住家', size: 20, default_rent: 30000, note: '' } } as never) as object),
      ...READY,
      ...FILLED_MASTER_ANNEXES,
      contractDate: '',
    };
    expect(fields).toMatchObject({ templateVersion: 5 });
    const id = await inA((tx) => createContract(tx, { property_id: propertyId, contract_type: 'master_lease', fields: fields as ContractFields, signature_fields: [] }));
    await inA((tx) => setDraftSigningMethod(tx, id, 'paper'));
    const facts = await factsOf(id);
    const paper = sendCheckReasons(await evaluateContractSend(facts, 'paper', NOW));
    const online = sendCheckReasons(await evaluateContractSend(facts, 'online', NOW));
    expect(paper).toContainEqual(expect.objectContaining({ code: 'fields_missing', field: '立約日' }));
    expect(online.map((r) => r.field)).not.toContain('立約日');

    // 檢查還停在紙本，畫面已改選線上
    const nowOnline = { ...facts.contract, signing_method: 'online' } as Contract;
    const merged = mergeDraftBlockers({ contract: nowOnline, mandateItems: null, caseId: null, check: { reasons: paper, method: 'paper' }, local: [] });
    expect(merged.items.map((i) => i.text)).not.toContain('立約日還沒填');
    // 仍是紙本時照列
    const stillPaper = mergeDraftBlockers({ contract: facts.contract, mandateItems: null, caseId: null, check: { reasons: paper, method: 'paper' }, local: [] });
    expect(stillPaper.items.map((i) => i.text)).toContain('立約日還沒填');
  });

  it('附件二的立約日擋下也一樣：改選線上時不列', () => {
    const contract = { id: 'C1', contract_type: 'master_lease', status: 'draft', signing_method: 'online', signature_fields: [], review_delivered_on: null, fields: { ...FILLED_MASTER_ANNEXES, templateId: 'master-lease-agreement', templateVersion: 5, contractDate: '' } } as unknown as Contract;
    const reasons = [{ code: 'consent_not_sendable', message: '請先填包租契約書的立約日' }] as never;
    expect(mergeDraftBlockers({ contract, mandateItems: null, caseId: null, check: { reasons, method: 'paper' }, local: [] }).items).toEqual([]);
  });
});
