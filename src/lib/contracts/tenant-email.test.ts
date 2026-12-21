import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachContract, listCaseMembers, replaceTenantMemberEmail } from '../case-store';
import { onContractSentForCase } from '../case-store/contract-subscription';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { Contract, ContractFields } from '../types';
import { createContract, getContract } from './index';
import { withCorrectedTenantEmail } from './tenant-email';

// 草稿的乙方帶入更正後的 email（#1268）。呼叫端只給合約，案件由函式自己查。
// 各入口（存檔、記錄交付日、預覽、讀取、送簽）的行為在 src/app/api/cases/case-tenant-switch.route.test.ts。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const FIELDS = { landlordName: '林房東', landlordEmail: 'landlord@example.com', tenantName: '王租客', tenantEmail: 'before@example.com', startDate: '2026-09-01', endDate: '2027-08-31', rent: 21000 } as unknown as ContractFields;
const draftOf = async (tx: OrgTx, caseId: string | null): Promise<Contract> =>
  (await getContract(tx, await createContract(tx, { property_id: null, contract_type: 'lease', fields: FIELDS, case_id: caseId })))!;

/** 送簽給 before@example.com 之後，在案件更正成 after@example.com。 */
async function correctedCase(): Promise<string> {
  const caseId = newUlid();
  await inA(async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title) VALUES ($1, $2, 'draft', 'self_managed', 'lease', '測試案件')`, [caseId, kit.orgA]);
    const sent = await draftOf(tx, caseId);
    await attachContract(tx, caseId, sent.id);
    await onContractSentForCase(tx, sent);
    const member = (await listCaseMembers(tx, caseId)).find((m) => m.relation === 'lessee')!;
    expect(await replaceTenantMemberEmail(tx, caseId, member.id, { email: 'after@example.com' })).toMatchObject({ ok: true });
  });
  return caseId;
}

describe('withCorrectedTenantEmail', () => {
  it('草稿：由合約找到案件，只換乙方的 email', async () => {
    const caseId = await correctedCase();
    await inA(async (tx) => {
      const draft = await draftOf(tx, caseId);
      expect(await withCorrectedTenantEmail(tx, draft)).toEqual({ ...draft, fields: { ...draft.fields, tenantEmail: 'after@example.com' } });
    });
  });

  it('已送簽的合約、沒有案件的草稿：回傳原本的那一份', async () => {
    const caseId = await correctedCase();
    await inA(async (tx) => {
      const sent = { ...(await draftOf(tx, caseId)), status: 'awaiting_tenant' } as Contract;
      expect(await withCorrectedTenantEmail(tx, sent)).toBe(sent);
      const loose = await draftOf(tx, null);
      expect(await withCorrectedTenantEmail(tx, loose)).toBe(loose);
    });
  });
});
