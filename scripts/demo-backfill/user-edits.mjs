// 本機演練用（#1214、#1327）：使用者在示範站上改動一件示範案件，以及一筆示範刊登的照片。
// 林小姐自己替生效中的租賃案件建了入住點交草稿；王先生移除了自己那一筆示範刊登的一張照片（補資料換照片時，這一筆必須整筆不動）。
// DATABASE_URL 的身分是 app_rw，與網站相同，時間由資料庫取當下。
import { registerTsHooks } from '../ts-hooks.mjs';

registerTsHooks();
const { withTx } = await import('../../src/lib/pg/database.ts');
const { getPgPool } = await import('../../src/lib/pg/drivers.ts');
const { createInspection } = await import('../../src/lib/inspection-records/index.ts');
const { removeListingPhoto } = await import('../../src/lib/listings/photos.ts');
// 下面兩位都是查詢條件限定的管理員（m.role = 'admin'），所以脈絡的角色寫 admin：withTx 開交易時比對資料庫裡的角色
try {
  const owner = await withTx({ kind: 'control' }, async (tx) =>
    (await tx.query(`SELECT o.id AS org, u.party_id AS party FROM control.orgs o JOIN control.org_memberships m ON m.org_id = o.id AND m.role = 'admin' JOIN control.users u ON u.id = m.user_id WHERE o.name = '林小姐' ORDER BY m.created_at LIMIT 1`)).rows[0]);
  await withTx({ kind: 'org', orgId: owner.org, partyId: owner.party, role: 'admin' }, async (tx) => {
    const { rows } = await tx.query(`SELECT id FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'lease' AND state = 'active'`);
    if (rows.length !== 1) throw new Error('找不到要改動的案件');
    const done = await createInspection(tx, { caseId: rows[0].id, kind: 'move_in', actorPartyId: owner.party });
    if (!done.ok) throw new Error(`建立入住點交被擋下：${done.reason}`);
  });
  console.log('使用者改動了 1 件示範案件（自己建了入住點交）');
  const wang = await withTx({ kind: 'control' }, async (tx) =>
    (await tx.query(`SELECT o.id AS org, u.party_id AS party FROM control.orgs o JOIN control.org_memberships m ON m.org_id = o.id AND m.role = 'admin' JOIN control.users u ON u.id = m.user_id WHERE o.name = '王先生' ORDER BY m.created_at LIMIT 1`)).rows[0]);
  await withTx({ kind: 'org', orgId: wang.org, partyId: wang.party, role: 'admin' }, async (tx) => {
    const { rows } = await tx.query(`SELECT l.id AS listing, (SELECT id FROM org.listing_photos p WHERE p.listing_id = l.id ORDER BY position DESC, id DESC LIMIT 1) AS photo FROM org.listings l WHERE l.org_id = current_setting('app.org_id', true) AND l.status = 'published'`);
    if (rows.length !== 1 || !rows[0].photo) throw new Error('找不到要移除照片的示範刊登');
    // 只刪資料列。檔案由網站的路由在提交後刪，演練不需要
    if (!(await removeListingPhoto(tx, rows[0].listing, rows[0].photo))) throw new Error('移除照片被擋下');
  });
  console.log('使用者改動了 1 筆示範刊登（自己移除了一張照片）');
} finally {
  await getPgPool().end();
}
