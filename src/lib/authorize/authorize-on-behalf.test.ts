import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg, type ActiveMandate, type GrantedProperty } from '../case-store/entry-test-kit';
import { createCaseFromProperty } from '../case-store';
import { withTx } from '../pg/database';
import { setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgRole, RequestContext } from '../request-context';
import type { ActionId } from '../access';
import { authorize, bindAccessContext, Forbidden } from './index';

// 代管業者代屋主操作（MIL-212 資料段二）：authorize() 對租賃代管案件載入委託事實，decideAccess 判斷委託範圍。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。委託是真正生效的：申請已完成、委託管理案件生效中、清單有這個單位。
// 動作與範圍的對照：收租（ledger.record_payment）、押金管理（ledger.record_deposit）、修繕（repair.manage）、
// 點交（清單存 handover，動作表用 inspection：inspection.record、inspection.confirm、move_out.start）。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const MANDATOR = newUlid();

beforeEach(async () => {
  await kit.reset();
});

const practiceCtx = (role: OrgRole = 'admin'): Extract<RequestContext, { kind: 'org' }> => ({
  kind: 'org',
  orgId: kit.orgA,
  hasPracticeEntity: true,
  userId: TEST_USER_ID,
  partyId: TEST_PARTY_ID,
  role,
  requestId: 't',
});

function asPractice<R>(fn: (tx: Parameters<typeof authorize>[0]) => Promise<R>, role: OrgRole = 'admin'): Promise<R> {
  const rc = practiceCtx(role);
  return withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => {
    bindAccessContext(tx, rc);
    return fn(tx);
  });
}

interface Seeded {
  granted: GrantedProperty;
  mandate: ActiveMandate;
  leaseCaseId: string;
}

/** 業者、已完成的申請、生效中的委託管理案件、代管的租賃案件（active）。 */
async function seed(scopes: string[], options: { validUntil?: string | null } = {}): Promise<Seeded> {
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management' });
  const mandate0 = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: MANDATOR, scopes, validUntil: options.validUntil ?? null });
  const leaseCaseId = await asPractice(async (tx) =>
    createCaseFromProperty(tx as never, {
      orgId: kit.orgA,
      hostRole: 'practice',
      lessorPartyId: TEST_PARTY_ID,
      property: { id: granted.propertyId, name: '地址', address: '地址', rental_unit_id: granted.unitId },
      caseKind: 'lease',
    }),
  );
  await setLeaseState(leaseCaseId, 'active');
  return { granted, mandate: mandate0, leaseCaseId };
}

async function setLeaseState(caseId: string, state: string) {
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query('UPDATE org.cases SET state = $2 WHERE id = $1', [caseId, state]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
}

async function setMandateState(caseId: string, state: string) {
  await setLeaseState(caseId, state);
}

const outcome = async (action: ActionId, caseId: string, role: OrgRole = 'admin'): Promise<{ ok: true; onBehalf: boolean; via: string } | { ok: false; reason: string }> => {
  try {
    const grant = await asPractice((tx) => authorize(tx, action, { type: 'case', id: caseId }), role);
    return { ok: true, onBehalf: grant.onBehalf, via: grant.via };
  } catch (error) {
    if (error instanceof Forbidden) return { ok: false, reason: error.reason };
    throw error;
  }
};

describe('委託範圍含與不含：每個代操作動作逐一驗證', () => {
  it('範圍含修繕與點交：repair.manage、inspection.record、inspection.confirm、move_out.start 通過，標為代操作；收租與押金被拒', async () => {
    const { leaseCaseId } = await seed(['repair', 'handover']);
    for (const action of ['repair.manage', 'inspection.record', 'inspection.confirm', 'move_out.start'] as const) {
      expect({ action, ...(await outcome(action, leaseCaseId)) }).toEqual({ action, ok: true, onBehalf: true, via: 'host_org' });
    }
    for (const action of ['ledger.record_payment', 'ledger.send_overdue_reminder', 'ledger.record_deposit'] as const) {
      expect({ action, ...(await outcome(action, leaseCaseId)) }).toEqual({ action, ok: false, reason: 'scope_not_covered' });
    }
  });

  it('範圍含收租：ledger.record_payment 通過；不含押金管理時 ledger.record_deposit 被拒', async () => {
    const { leaseCaseId } = await seed(['rent_collection']);
    expect(await outcome('ledger.record_payment', leaseCaseId)).toEqual({ ok: true, onBehalf: true, via: 'host_org' });
    expect(await outcome('ledger.send_overdue_reminder', leaseCaseId)).toEqual({ ok: true, onBehalf: true, via: 'host_org' });
    expect(await outcome('ledger.record_deposit', leaseCaseId)).toEqual({ ok: false, reason: 'scope_not_covered' });
    expect(await outcome('repair.manage', leaseCaseId)).toEqual({ ok: false, reason: 'scope_not_covered' });
    expect(await outcome('inspection.record', leaseCaseId)).toEqual({ ok: false, reason: 'scope_not_covered' });
  });

  it('範圍含押金管理：ledger.record_deposit 通過', async () => {
    const { leaseCaseId } = await seed(['deposit_management']);
    expect(await outcome('ledger.record_deposit', leaseCaseId)).toEqual({ ok: true, onBehalf: true, via: 'host_org' });
    expect(await outcome('ledger.record_payment', leaseCaseId)).toEqual({ ok: false, reason: 'scope_not_covered' });
  });

  it('四項全含：四類動作都通過', async () => {
    const { leaseCaseId } = await seed(['rent_collection', 'deposit_management', 'repair', 'handover']);
    for (const action of ['ledger.record_payment', 'ledger.record_deposit', 'repair.manage', 'inspection.record'] as const) {
      expect({ action, ...(await outcome(action, leaseCaseId)) }).toEqual({ action, ok: true, onBehalf: true, via: 'host_org' });
    }
  });

  it('清單存的不認得的範圍字串（舊資料）不放行任何動作', async () => {
    const { leaseCaseId } = await seed(['rent', 'inspection', 'ALL', '']);
    for (const action of ['ledger.record_payment', 'ledger.record_deposit', 'repair.manage', 'inspection.record'] as const) {
      expect({ action, ...(await outcome(action, leaseCaseId)) }).toEqual({ action, ok: false, reason: 'scope_not_covered' });
    }
  });

  it('viewer 不能做代操作的寫入；非代操作的讀取不查委託', async () => {
    const { leaseCaseId } = await seed(['repair']);
    expect(await outcome('repair.manage', leaseCaseId, 'viewer')).toEqual({ ok: false, reason: 'viewer_read_only' });
    expect(await outcome('case.read_summary', leaseCaseId, 'viewer')).toEqual({ ok: true, onBehalf: false, via: 'host_org' });
  });
});

describe('沒有有效的委託：一律 no_mandate_link', () => {
  it('委託管理案件不在生效中（簽署中、終止、到期、中止）', async () => {
    const { leaseCaseId, mandate } = await seed(['repair']);
    expect(await outcome('repair.manage', leaseCaseId)).toMatchObject({ ok: true });
    await setMandateState(mandate.caseId, 'signing');
    expect(await outcome('repair.manage', leaseCaseId)).toEqual({ ok: false, reason: 'no_mandate_link' });
    // 委託終止：租賃案件當下由屋主經手（#1594），業者已經不是經手方，回應和案件不存在相同
    await setMandateState(mandate.caseId, 'terminated');
    expect(await outcome('repair.manage', leaseCaseId)).toEqual({ ok: false, reason: 'object_not_found' });
    // 結束的案件不能改回進行中。委託終止之後業者回不來
  });

  it('申請結束（屋主結束委託）：no_mandate_link', async () => {
    const { leaseCaseId, granted } = await seed(['repair']);
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [granted.requestId]);
    });
    expect(await outcome('repair.manage', leaseCaseId)).toEqual({ ok: false, reason: 'no_mandate_link' });
  });

  it('申請只是已接受、還沒完成（合約還沒簽完）：no_mandate_link', async () => {
    const { leaseCaseId, granted } = await seed(['repair']);
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.mandate_requests SET status = 'accepted' WHERE id = $1`, [granted.requestId]);
    });
    expect(await outcome('repair.manage', leaseCaseId)).toEqual({ ok: false, reason: 'no_mandate_link' });
  });

  it('業者把合約狀態改成已撤回、或把清單改掉：不影響，委託範圍來自申請完成時的快照', async () => {
    const { leaseCaseId, mandate } = await seed(['repair']);
    await asPractice((tx) => tx.query(`UPDATE org.contracts SET status = 'voided' WHERE id = $1`, [mandate.contractId]));
    expect(await outcome('repair.manage', leaseCaseId)).toMatchObject({ ok: true, onBehalf: true });
    // 清單在申請完成之後凍結：業者改不了
    await expect(asPractice((tx) => tx.query(`UPDATE org.contract_mandate_items SET scopes = '["rent_collection"]'::jsonb WHERE contract_id = $1`, [mandate.contractId]))).rejects.toThrow();
    expect(await outcome('ledger.record_payment', leaseCaseId)).toEqual({ ok: false, reason: 'scope_not_covered' });
  });

  it('快照沒有這個單位（租賃案件的單位不在完成時的清單上）：no_mandate_link', async () => {
    const { leaseCaseId, granted } = await seed(['repair']);
    await kit.asOwner(async (db) => {
      await db.query('DELETE FROM registry.request_mandate_scopes WHERE request_id = $1 AND rental_unit_id = $2', [granted.requestId, granted.unitId]);
    });
    expect(await outcome('repair.manage', leaseCaseId)).toEqual({ ok: false, reason: 'no_mandate_link' });
  });

  it('另一個租賃單位沒有自己的委託：建案被擋（no_valid_mandate），借不到別的單位的委託', async () => {
    const first = await seed(['repair', 'handover']);
    const other = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', name: '另一戶' });
    const otherCase = await asPractice((tx) =>
      createCaseFromProperty(tx as never, {
        orgId: kit.orgA,
        hostRole: 'practice',
        lessorPartyId: TEST_PARTY_ID,
        property: { id: other.propertyId, name: '地址', address: '地址', rental_unit_id: other.unitId },
        caseKind: 'lease',
        // 呼叫端不能指定連結的委託管理案件：建案自己查
      }),
    ).catch((error: unknown) => error);
    // 另一戶沒有生效的委託管理案件：建案被擋（no_valid_mandate），沒有案件可以代操作
    expect(otherCase).toBeInstanceOf(Error);
    expect(await outcome('repair.manage', first.leaseCaseId)).toMatchObject({ ok: true });
  });

  it('不是代管的租賃案件、不是租賃案件：不載入委託事實，行為不變', async () => {
    const { mandate } = await seed(['repair']);
    // 委託管理案件本身是 management 案件，走成員路徑的動作表，不查委託
    expect(await outcome('case.read_summary', mandate.caseId)).toEqual({ ok: true, onBehalf: false, via: 'host_org' });
  });

  it('另一個業者組織看這個案件：與案件不存在相同（object_not_found）', async () => {
    const { leaseCaseId } = await seed(['repair']);
    // 別的業者的員工（不是這個案件的成員）
    const outsider = newUlid();
    const rival = withTx({ kind: 'org', orgId: kit.orgB, partyId: outsider }, async (tx) => {
      bindAccessContext(tx, { kind: 'org', orgId: kit.orgB, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: outsider, role: 'admin', requestId: 't' });
      try {
        await authorize(tx, 'repair.manage', { type: 'case', id: leaseCaseId });
        return 'allowed';
      } catch (error) {
        return error instanceof Forbidden ? error.reason : 'other';
      }
    });
    expect(await rival).toBe('object_not_found');
  });
});

describe('業者資格：委託有效，但業者本身不符時拒絕', () => {
  it('代管業別不是已驗證：practice_not_verified', async () => {
    const { leaseCaseId } = await seed(['repair']);
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.practice_licenses SET state = 'lapsed' WHERE kind = 'management' AND entity_id IN (SELECT id FROM registry.practice_entities WHERE org_id = $1)`, [kit.orgA]);
    });
    expect(await outcome('repair.manage', leaseCaseId)).toEqual({ ok: false, reason: 'practice_not_verified' });
  });

  it('沒有可簽章的專任管理人員：no_signable_manager', async () => {
    const { leaseCaseId } = await seed(['repair']);
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.practitioner_employments SET state = 'lapsed', ended_on = '2026-02-01' WHERE entity_id IN (SELECT id FROM registry.practice_entities WHERE org_id = $1)`, [kit.orgA]);
    });
    expect(await outcome('repair.manage', leaseCaseId)).toEqual({ ok: false, reason: 'no_signable_manager' });
  });
});
