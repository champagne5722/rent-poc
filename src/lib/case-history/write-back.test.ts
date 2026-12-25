import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordSettlement } from '@/lib/case-settlement';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { annexRowOf } from '@/lib/equipment';
import { createInspection, updateDraft } from '@/lib/inspection-records';
import type { Movable } from '@/lib/types';
import { newUlid } from '@/lib/pg/ulid';
import { openPgliteMovableEnv, type MovableEnv } from '@/lib/movables/movable-test-env';
import { listUnitCaseHistory } from './index';

// 結案時寫回資產的跨組織部分（#1038，migration 0401）。安全相關：
// - 代管租賃案件的退租點交，屋主提供的動產（provider owner）在屋主的組織，狀況要寫到那裡。結案時委託常常已經結束，寫回不靠委託有效。
// - 租賃單位的履歷：屋主看得到業務、期間與結束原因，看不到案件編號；無關的組織讀不到。

let env: MovableEnv;
beforeAll(async () => {
  env = await openPgliteMovableEnv();
});
afterAll(() => env?.close());

const annexOf = (movable: Movable) =>
  annexRowOf({ movableId: movable.id, provider: 'owner', kindName: movable.kind_name, model: movable.name, quantity: movable.quantity, nature: movable.category_nature });

/** 屋主的租賃單位、已生效的委託管理、代管租賃案件（附件列屋主的冷氣）。退租點交已確認，案件在結算中。 */
async function managedLeaseReadyToClose(options: { endMandateFirst: boolean }) {
  const unit = await env.ownerUnit();
  const requestId = await env.kit.seedRequest('accepted', [unit.unitId], { contractSent: true });
  const mandateCase = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'management' });
  const leaseCase = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'lease' });
  const [{ id: mandateContract }] = await env.ownerQuery<{ id: string }>('SELECT org.case_contract_id(org_id, id) AS id FROM org.cases WHERE id = $1', [mandateCase], env.practice.orgId);
  await env.ownerQuery(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [mandateContract], env.practice.orgId);
  await env.kit.setCaseState(env.practice.orgId, mandateCase, 'active');
  await env.kit.setRequestStatus(requestId, 'completed');

  const movable = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId });
  const contractId = newUlid();
  await env.ownerQuery(
    `INSERT INTO org.contracts (id, org_id, contract_type, status, fields, case_id) VALUES ($1, $2, 'lease', 'completed', $3::jsonb, $4)`,
    [contractId, env.practice.orgId, JSON.stringify({ equipmentAnnex: [annexOf(movable)] }), leaseCase],
    env.practice.orgId,
  );
  await env.ownerQuery(ATTACH_CONTRACT_SQL, [leaseCase, contractId], env.practice.orgId);
  await env.ownerQuery(`UPDATE org.cases SET state = 'move_out', term_start = '2026-01-01', term_end = '2027-12-31' WHERE id = $1`, [leaseCase], env.practice.orgId);
  const lessee = newUlid();
  await env.ownerQuery(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '李承租')`, [lessee, `${lessee.toLowerCase()}@example.com`]);
  await env.ownerQuery(
    `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'lessee', tstzrange(now() - interval '1 day', NULL, '[)'))`,
    [newUlid(), env.practice.orgId, leaseCase, lessee],
    env.practice.orgId,
  );

  await env.as(env.practice, async (tx) => {
    const created = await createInspection(tx, { caseId: leaseCase, kind: 'move_out', actorPartyId: env.practice.partyId });
    if (!created.ok) throw new Error(created.reason);
    const id = created.view.record.id;
    const updated = await updateDraft(tx, { caseId: leaseCase, recordId: id, patch: { inspectedOn: '2026-12-01', meters: { electricity: 1, gas: 1 }, rows: [{ rowNo: 0, condition: '損壞', note: '不冷' }] } });
    if (!updated.ok) throw new Error(updated.reason);
    await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, env.practice.partyId]);
    await tx.query(`SELECT set_config('app.party_id', $1, true)`, [lessee]); // 寫入者必須是承租人本人（0341）
    await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`, [newUlid(), env.practice.orgId, leaseCase, id, lessee]);
    await tx.query(`SELECT set_config('app.party_id', $1, true)`, [env.practice.partyId]);
    await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
  });
  if (options.endMandateFirst) await env.kit.setCaseState(env.practice.orgId, mandateCase, 'terminated');
  await env.kit.setCaseState(env.practice.orgId, leaseCase, 'settling');
  return { unit, leaseCase, movable };
}

const ownerConditionNote = async (movableId: string) =>
  (await env.ownerQuery<{ condition_note: string | null }>('SELECT condition_note FROM org.movables WHERE id = $1', [movableId], env.owner.orgId))[0].condition_note;

async function close(caseId: string) {
  const result = await env.as(env.practice, (tx) =>
    recordSettlement(tx, { caseId, method: 'external', settledOn: '2026-01-15', note: '已在系統外結清', evidence: null, actorPartyId: env.practice.partyId, path: 'host_org' }),
  );
  expect(result.ok).toBe(true);
}

describe('結案時寫回屋主的動產狀況（provider owner）', () => {
  it.each([
    ['委託還有效', false],
    ['委託已經結束', true],
  ])('%s：退租點交的狀況寫到屋主組織的那件動產', async (_label, endMandateFirst) => {
    const { leaseCase, movable } = await managedLeaseReadyToClose({ endMandateFirst });
    expect(await ownerConditionNote(movable.id)).toBeNull();
    await close(leaseCase);
    expect(await ownerConditionNote(movable.id)).toBe('損壞：不冷');
  });

  it('結算中還沒結案時不寫', async () => {
    const { movable } = await managedLeaseReadyToClose({ endMandateFirst: false });
    expect(await ownerConditionNote(movable.id)).toBeNull();
  });
});

describe('租賃單位的履歷（registry.rental_unit_history_for）', () => {
  it('屋主看得到業務、期間與結束原因，沒有案件編號；業者看得到自己的案件；無關的組織讀不到', async () => {
    const { unit, leaseCase } = await managedLeaseReadyToClose({ endMandateFirst: true });
    await close(leaseCase);

    const ownerView = await env.as(env.owner, (tx) => listUnitCaseHistory(tx, unit.unitId));
    expect(ownerView).toEqual([
      {
        caseId: null,
        own: false,
        caseKind: 'lease',
        periodStart: '2026-01-01',
        periodEnd: '2027-12-31',
        endedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        endReason: 'unspecified',
        endReasonText: null,
      },
    ]);
    expect(JSON.stringify(ownerView)).not.toContain(leaseCase);
    expect(JSON.stringify(ownerView)).not.toContain(env.practice.orgId);

    const practiceView = await env.as(env.practice, (tx) => listUnitCaseHistory(tx, unit.unitId));
    expect(practiceView).toMatchObject([{ caseId: leaseCase, own: true }]);

    expect(await env.as(env.stranger, (tx) => listUnitCaseHistory(tx, unit.unitId))).toEqual([]);
  });

  // #1470、ADR-0112 決議 8：屋主不是轉租契約的當事人，業者在轉租案件填的原因文字不給屋主。
  // 直接寫履歷表（資料表擁有者），讓每一種業務各有一筆「業者主辦、原因文字有值」的履歷，驗證讀取函式的判斷。
  describe('結束原因文字：屋主不是當事人的案件不給', () => {
    const KINDS = ['lease', 'master_lease', 'sublease', 'management', 'letting_mandate'] as const;
    const seedHistory = async (unitId: string, kind: string, text: string, caseOrgId = env.practice.orgId) => {
      await env.ownerQuery(
        `INSERT INTO registry.rental_unit_history (id, rental_unit_id, case_org_id, case_id, case_kind, period_start, period_end, ended_on, end_reason, end_reason_text)
         VALUES ($1, $2, $3, $4, $5, '2026-01-01', '2026-06-30', '2026-07-01', 'early_termination', $6)`,
        [newUlid(), unitId, caseOrgId, newUlid(), kind, text],
      );
    };

    it('屋主讀履歷：轉租案件那一筆沒有原因文字，其餘欄位照舊；屋主是當事人的四種業務原因文字照舊', async () => {
      const unit = await env.ownerUnit();
      for (const kind of KINDS) await seedHistory(unit.unitId, kind, `原因-${kind}`);

      const view = await env.as(env.owner, (tx) => listUnitCaseHistory(tx, unit.unitId));
      expect(view).toHaveLength(5);
      const byKind = Object.fromEntries(view.map((e) => [e.caseKind, e]));
      expect(byKind.sublease).toMatchObject({ own: false, caseId: null, periodStart: '2026-01-01', periodEnd: '2026-06-30', endedOn: '2026-07-01', endReason: 'early_termination', endReasonText: null });
      for (const kind of ['lease', 'master_lease', 'management', 'letting_mandate'] as const) expect(byKind[kind].endReasonText, kind).toBe(`原因-${kind}`);
      expect(JSON.stringify(view)).not.toContain('原因-sublease');
    });

    it('主辦組織讀自己案件的履歷：轉租案件的原因文字照舊', async () => {
      const unit = await env.ownerUnit();
      await seedHistory(unit.unitId, 'sublease', '次承租人提前退租');
      const view = await env.as(env.practice, (tx) => listUnitCaseHistory(tx, unit.unitId));
      expect(view).toMatchObject([{ own: true, caseKind: 'sublease', endReasonText: '次承租人提前退租' }]);
    });

    it('屋主自己主辦的轉租案件（own）原因文字照舊', async () => {
      const unit = await env.ownerUnit();
      await seedHistory(unit.unitId, 'sublease', '屋主自己填的', env.owner.orgId);
      const view = await env.as(env.owner, (tx) => listUnitCaseHistory(tx, unit.unitId));
      expect(view).toMatchObject([{ own: true, caseKind: 'sublease', endReasonText: '屋主自己填的' }]);
    });
  });

  it('app_rw 不能直接讀寫履歷表', async () => {
    await expect(env.as(env.owner, (tx) => tx.query('SELECT * FROM registry.rental_unit_history'))).rejects.toThrow(/permission denied/);
  });
});
