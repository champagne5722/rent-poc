import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindTemplate } from '../clause-library';
import { createContract, getContract } from '../contracts';
import { deliverContractAs } from './review-delivery-test-kit';
import { withTx } from '../pg/database';
import { createVerifiedProperty } from '../ownership/test-kit';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import type { Contract, ContractFields, SignatureField } from '../types';
import { evaluateContractSend, loadSendFacts, sendCheckReasons, type SendEvaluation, type SendFacts } from './send-check';

// 送簽前檢查的同一份判斷（#1116）。合約層的每一種擋下條件至少一個案例；送簽前檢查（send-preconditions）的各原因碼
// 另有自己的測試，這裡只驗它們併入清單。送簽 API 與檢查 API 的一致在 route 測試（contracts.send-check.route.test.ts 等）。
// 難以用 route 布置的事實（期間重疊、仲介成交說明書未完成）直接改 facts，判斷本身與資料怎麼讀無關。

const NOW = new Date('2026-11-09T12:00:00+08:00');
const SIGNATURE_FIELDS: SignatureField[] = [
  { id: 'b', signer: 'party_b', slot: 'lease.self_managed.party_b', page: 1, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'a', signer: 'party_a', slot: 'lease.self_managed.party_a', page: 1, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
];
const READY = { landlordName: '王大明', landlordEmail: 'landlord@example.com', tenantName: '李小華', tenantEmail: 'tenant@example.com', startDate: '2026-12-01', endDate: '2027-11-30', rent: 20000 };

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());
afterEach(() => vi.unstubAllEnvs());

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

async function factsOf(fields: object = READY, { deliver = true, signatureFields = SIGNATURE_FIELDS } = {}): Promise<SendFacts> {
  const propertyId = await createVerifiedProperty(kit);
  const id = await inA((tx) => createContract(tx, { property_id: propertyId, fields: { ...bindTemplate(), ...fields } as ContractFields, signature_fields: signatureFields }));
  if (deliver) await deliverContractAs(kit.orgA, id);
  return inA(async (tx) => loadSendFacts(tx, (await getContract(tx, id))!));
}

const codes = (e: SendEvaluation) => sendCheckReasons(e).map((r) => r.code);
const firstResponse = (e: SendEvaluation) => {
  if (e.ok) throw new Error('預期被擋下');
  return e.blocks[0].response;
};

describe('evaluateContractSend', () => {
  it('全部通過：ok，帶送簽要用的簽署人', async () => {
    const e = await evaluateContractSend(await factsOf(), 'online', NOW);
    expect(e.ok).toBe(true);
    expect(codes(e)).toEqual([]);
  });

  it('不是草稿：只有 not_draft，409', async () => {
    const facts = await factsOf();
    const e = await evaluateContractSend({ ...facts, contract: { ...facts.contract, status: 'awaiting_tenant' } as Contract }, 'online', NOW);
    expect(codes(e)).toEqual(['not_draft']);
    expect(firstResponse(e)).toMatchObject({ kind: 'refused', status: 409, extra: { code: 'not_draft' } });
  });

  it('仲介成交、不動產說明書還沒完成：disclosure_required，409', async () => {
    const facts = await factsOf();
    const e = await evaluateContractSend({ ...facts, disclosurePending: true }, 'online', NOW);
    expect(codes(e)).toEqual(['disclosure_required']);
    expect(firstResponse(e)).toMatchObject({ status: 409, extra: { code: 'disclosure_required' } });
  });

  it('欄位缺漏：一個欄位一項 fields_missing，送簽回同一個代碼與「請先完成欄位」', async () => {
    const e = await evaluateContractSend(await factsOf({ ...READY, rent: null, tenantName: '' }), 'online', NOW);
    const reasons = sendCheckReasons(e).filter((r) => r.code === 'fields_missing');
    expect(reasons.map((r) => r.field)).toEqual(expect.arrayContaining(['承租人姓名', '租金']));
    expect(reasons.every((r) => r.message.endsWith('還沒填'))).toBe(true);
    expect(firstResponse(e)).toMatchObject({ kind: 'refused', status: 400, extra: { code: 'fields_missing' } });
    expect((firstResponse(e) as { message: string }).message).toMatch(/^請先完成欄位：/);
  });

  it('期間重疊：term_overlap，租約的說明寫包租並存，409', async () => {
    const facts = await factsOf();
    const e = await evaluateContractSend({ ...facts, termAvailable: false }, 'online', NOW);
    expect(codes(e)).toEqual(['term_overlap']);
    expect(sendCheckReasons(e)[0].message).toContain('包租');
    expect(firstResponse(e)).toMatchObject({ status: 409, extra: { code: 'term_overlap' } });
  });

  it('審閱期沒交付：review_not_delivered；紙本不擋', async () => {
    const facts = await factsOf(READY, { deliver: false });
    expect(codes(await evaluateContractSend(facts, 'online', NOW))).toEqual(['review_not_delivered']);
    expect((await evaluateContractSend(facts, 'paper', NOW)).ok).toBe(true);
  });

  it('正式金鑰下範本沒審閱：template_not_reviewed 併入原因清單，送簽回 reasons', async () => {
    vi.stubEnv('DOTTEDSIGN_VERIFY_SIGNERS', '1');
    const e = await evaluateContractSend(await factsOf(), 'online', NOW);
    expect(codes(e)).toContain('template_not_reviewed');
    expect(firstResponse(e)).toMatchObject({ kind: 'reasons', status: 400 });
  });

  it('分流條件有誤：routing_invalid；紙本另列 paper_not_supported', async () => {
    const facts = await factsOf();
    const broken: SendFacts = {
      ...facts,
      contract: { ...facts.contract, fields: { ...facts.contract.fields, routing: { caseKind: 'nonsense' } } } as unknown as Contract,
      inputs: { ...facts.inputs, routing: { ok: false, code: 'invalid_routing', reason: '分流條件不完整' } },
    };
    expect(codes(await evaluateContractSend(broken, 'online', NOW))).toContain('routing_invalid');
    expect(codes(await evaluateContractSend(broken, 'paper', NOW))).toEqual(expect.arrayContaining(['routing_invalid', 'paper_not_supported']));
  });

  it('線上送簽時席位沒有簽署區域：每個席位一項 signature_field_missing，和其他原因一起列；紙本不擋', async () => {
    const facts = await factsOf({ ...READY, rent: null }, { signatureFields: [] });
    const online = await evaluateContractSend(facts, 'online', NOW);
    const missing = sendCheckReasons(online).filter((r) => r.code === 'signature_field_missing');
    expect(missing.map((r) => r.message)).toEqual(['請至少為承租人設定一個簽署區域', '請至少為出租人設定一個簽署區域']);
    expect(codes(online)).toContain('fields_missing');
    expect(codes(await evaluateContractSend(facts, 'paper', NOW))).not.toContain('signature_field_missing');
  });

  it('全部列出，不在第一項就停：說明書、欄位、期間、審閱期一起列，順序就是送簽回應的優先順序', async () => {
    const facts = await factsOf({ ...READY, rent: null }, { deliver: false });
    const e = await evaluateContractSend({ ...facts, disclosurePending: true, termAvailable: false }, 'online', NOW);
    expect(codes(e)).toEqual(['disclosure_required', 'fields_missing', 'term_overlap', 'review_not_delivered']);
    expect(firstResponse(e)).toMatchObject({ extra: { code: 'disclosure_required' } });
  });
});
