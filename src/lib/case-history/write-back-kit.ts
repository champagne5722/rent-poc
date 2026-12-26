import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { annexRowOf } from '@/lib/equipment';
import { createInspection, updateDraft } from '@/lib/inspection-records';
import type { MovableEnv } from '@/lib/movables/movable-test-env';
import { newUlid } from '@/lib/pg/ulid';
import type { EquipmentProvider, Movable } from '@/lib/types';

// 結案寫回動產狀況的測試資料。只給測試用。

const annexOf = (movable: Movable, provider: EquipmentProvider) =>
  annexRowOf({ movableId: movable.id, provider, kindName: movable.kind_name, model: movable.name, quantity: movable.quantity, nature: movable.category_nature });

/** 屋主的租賃單位、已生效的委託管理、代管租賃案件（附件列屋主的冷氣，與業者自己的冰箱）。退租點交已確認，案件在結算中。 */
export async function managedLeaseReadyToClose(env: MovableEnv, options: { endMandateFirst: boolean }) {
  const unit = await env.ownerUnit();
  const requestId = await env.kit.seedRequest('accepted', [unit.unitId], { contractSent: true });
  const mandateCase = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'management' });
  const leaseCase = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'lease' });
  const [{ id: mandateContract }] = await env.ownerQuery<{ id: string }>('SELECT org.case_contract_id(org_id, id) AS id FROM org.cases WHERE id = $1', [mandateCase], env.practice.orgId);
  await env.ownerQuery(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [mandateContract], env.practice.orgId);
  await env.kit.setCaseState(env.practice.orgId, mandateCase, 'active');
  await env.kit.setRequestStatus(requestId, 'completed');

  const movable = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId });
  // 業者登錄同一個租賃單位，才放得了自己的動產
  await env.ownerQuery(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '代管物件', '地址')`, [newUlid(), env.practice.orgId, unit.unitId], env.practice.orgId);
  const hostMovable = await env.register(env.practice, '冰箱', { rentalUnitId: unit.unitId });
  const contractId = newUlid();
  await env.ownerQuery(
    `INSERT INTO org.contracts (id, org_id, contract_type, status, fields, case_id) VALUES ($1, $2, 'lease', 'completed', $3::jsonb, $4)`,
    [contractId, env.practice.orgId, JSON.stringify({ equipmentAnnex: [annexOf(movable, 'owner'), annexOf(hostMovable, 'host')] }), leaseCase],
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
    const updated = await updateDraft(tx, { caseId: leaseCase, recordId: id, patch: { inspectedOn: '2026-12-01', meters: { electricity: 1, gas: 1 }, rows: [{ rowNo: 0, condition: '損壞', note: '不冷' }, { rowNo: 1, condition: '刮傷', note: '' }] } });
    if (!updated.ok) throw new Error(updated.reason);
    await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, env.practice.partyId]);
    await tx.query(`SELECT set_config('app.party_id', $1, true)`, [lessee]); // 寫入者必須是承租人本人（0341）
    await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`, [newUlid(), env.practice.orgId, leaseCase, id, lessee]);
    await tx.query(`SELECT set_config('app.party_id', $1, true)`, [env.practice.partyId]);
    await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
  });
  if (options.endMandateFirst) await env.kit.setCaseState(env.practice.orgId, mandateCase, 'terminated');
  await env.kit.setCaseState(env.practice.orgId, leaseCase, 'settling');
  return { unit, leaseCase, movable, hostMovable };
}
