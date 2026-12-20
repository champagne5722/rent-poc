import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindTemplate } from '../clause-library';
import { createContract, getContract } from '../contracts';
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

async function factsOf(fields: object, { deliver = true, signatureFields = BOXES } = {}): Promise<SendFacts> {
  const propertyId = await createVerifiedProperty(kit);
  const id = await inA((tx) => createContract(tx, { property_id: propertyId, fields: { ...bindTemplate(), ...fields } as ContractFields, signature_fields: signatureFields }));
  if (deliver) await deliverContractAs(kit.orgA, id);
  return inA(async (tx) => loadSendFacts(tx, (await getContract(tx, id))!));
}

async function screenAndCheck(facts: SendFacts) {
  const check = await checkContractSend(facts, 'online', NOW);
  const local = localDraftReasons({ contract: facts.contract, mandateItems: null, method: 'online', pages: null, now: NOW });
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
    ['期間重疊', async () => ({ ...(await factsOf(READY)), termAvailable: false })],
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
});
