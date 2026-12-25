import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindTemplate } from '../clause-library';
import { createContract, getContract, setDraftSigningMethod } from '../contracts';
import { deliverContractAs } from '../contracts/review-delivery-test-kit';
import { checkContractSend, loadSendFacts, type SendFacts } from '../contracts/send-check';
import { createVerifiedProperty } from '../ownership/test-kit';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import type { ContractFields, SignatureField } from '../types';
import { draftSendState, localDraftReasons, mergeDraftBlockers } from './send-blockers';

// 對照測試（#1167）：同一份資料，畫面的判斷（send-blockers）與送簽前檢查（send-check）。
// 畫面說「可以送簽」時，送簽前檢查必須是零擋下；畫面列出的缺項必須包含檢查列出的每一項。

const NOW = new Date('2026-11-09T12:00:00+08:00');
const BOXES: SignatureField[] = [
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

type Method = 'online' | 'paper' | null;

async function factsOf(fields: object, { deliver = true, signatureFields = BOXES, method = 'online' }: { deliver?: boolean; signatureFields?: SignatureField[]; method?: Method } = {}): Promise<SendFacts> {
  const propertyId = await createVerifiedProperty(kit);
  const id = await inA((tx) => createContract(tx, { property_id: propertyId, fields: { ...bindTemplate(), ...fields } as ContractFields, signature_fields: signatureFields }));
  if (method) await inA((tx) => setDraftSigningMethod(tx, id, method));
  if (deliver) await deliverContractAs(kit.orgA, id);
  return inA(async (tx) => loadSendFacts(tx, (await getContract(tx, id))!));
}

const OVERLAP = { case_kind: 'lease', rule: 'same_unit', occupied_by: 'whole_unit', unit_label: null, start: '2026-12-01', end: '2027-03-31' } as const;

async function screenAndCheck(facts: SendFacts) {
  const method = facts.contract.signing_method ?? null;
  const check = await checkContractSend(facts, null, NOW);
  const local = localDraftReasons({ contract: facts.contract, mandateItems: null, method, pages: null, now: NOW });
  const { items } = mergeDraftBlockers({ contract: facts.contract, mandateItems: null, caseId: facts.caseId, check, local });
  const state = draftSendState({ items, check, fresh: true });
  return { check, items, state };
}

describe('畫面的送簽判斷與送簽前檢查對照', () => {
  it('填齊、簽名框齊、已記錄交付日：畫面說可以送簽，檢查零擋下', async () => {
    const { check, state, items } = await screenAndCheck(await factsOf(READY));
    expect(state).toBe('sendable');
    expect(check.reasons).toEqual([]);
    expect(items).toEqual([]);
  });

  it.each([
    ['欄位沒填', () => factsOf({ ...READY, rent: null, tenantName: '' })],
    ['沒有簽名框', () => factsOf(READY, { signatureFields: [] })],
    ['審閱期沒記錄交付日', () => factsOf(READY, { deliver: false })],
    ['不動產說明書沒完成', async () => ({ ...(await factsOf(READY)), disclosurePending: true })],
    ['期間重疊', async () => ({ ...(await factsOf(READY)), termOverlap: OVERLAP })],
  ])('%s：畫面不說可以送簽，檢查列出的每一項畫面都有', async (_name, make) => {
    const { check, state, items } = await screenAndCheck(await make());
    expect(check.sendable).toBe(false);
    expect(state).toBe('blocked');
    for (const r of check.reasons) expect(items.map((i) => i.text)).toContain(r.message);
  });

  it('只要畫面說可以送簽，檢查就是零擋下（所有情境）', async () => {
    const makers = [() => factsOf(READY), () => factsOf({ ...READY, rent: null }), () => factsOf(READY, { signatureFields: [] }), () => factsOf(READY, { deliver: false })];
    for (const make of makers) {
      const { check, state } = await screenAndCheck(await make());
      if (state === 'sendable') expect(check.reasons).toEqual([]);
    }
  });

  it.each([null, 'online', 'paper'] as const)('簽署方式 %s（#1137）：缺漏的草稿，畫面的清單和檢查同一批原因，沒有多也沒有少', async (method) => {
    const facts = await factsOf({ ...READY, rent: null }, { deliver: false, signatureFields: [], method });
    const { check, items } = await screenAndCheck({ ...facts, termOverlap: OVERLAP });
    expect(items.map((i) => i.text)).toEqual(check.reasons.map((r) => r.message));
  });

  it('還沒選簽署方式、其他都填好：畫面不說可以送簽，只差選簽署方式', async () => {
    const { items, state } = await screenAndCheck(await factsOf(READY, { method: null }));
    expect(state).toBe('blocked');
    expect(items.map((i) => i.text)).toEqual(['選簽署方式']);
  });
});
