// 本機演練用（#1214）：使用者在示範站上改動一件示範案件。林小姐自己替生效中的租賃案件建了入住點交草稿。
// DATABASE_URL 的身分是 app_rw，與網站相同，時間由資料庫取當下。
import { registerTsHooks } from '../ts-hooks.mjs';

registerTsHooks();
const { withTx } = await import('../../src/lib/pg/database.ts');
const { getPgPool } = await import('../../src/lib/pg/drivers.ts');
const { createInspection } = await import('../../src/lib/inspection-records/index.ts');
try {
  const owner = await withTx({ kind: 'control' }, async (tx) =>
    (await tx.query(`SELECT o.id AS org, u.party_id AS party FROM control.orgs o JOIN control.org_memberships m ON m.org_id = o.id AND m.role = 'admin' JOIN control.users u ON u.id = m.user_id WHERE o.name = '林小姐' ORDER BY m.created_at LIMIT 1`)).rows[0]);
  await withTx({ kind: 'org', orgId: owner.org, partyId: owner.party }, async (tx) => {
    const { rows } = await tx.query(`SELECT id FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'lease' AND state = 'active'`);
    if (rows.length !== 1) throw new Error('找不到要改動的案件');
    const done = await createInspection(tx, { caseId: rows[0].id, kind: 'move_in', actorPartyId: owner.party });
    if (!done.ok) throw new Error(`建立入住點交被擋下：${done.reason}`);
  });
  console.log('使用者改動了 1 件示範案件（自己建了入住點交）');
} finally {
  await getPgPool().end();
}
