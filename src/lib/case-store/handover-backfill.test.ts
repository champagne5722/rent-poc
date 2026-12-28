import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTx } from '../pg/database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { markProxyOwner } from './entry-test-kit';
import { confirmMoveOut, custodies, day, goLive, inOrg, ownerSql, runDailyTimers, seatsOf, seedManagedLease, seedNextMandate, seedPeople, setMandateTerm } from './handover-test-kit';

// 上線後的補換手（scripts/handover/run.sql，npm run db:handover -- run，#1594）：委託已經無效的既有案件由屋主接手。
// 既有案件是換手上線之前留下的：委託管理案件直接標成已終止或已到期，沒有經過會換手的正式入口。
// 這一段不在 migration 裡（預審必改 2）：migration 在流量切換之前執行，舊版程式處理不了已經換手的案件。
// 腳本不是屋主能處理的前提（盲審必改 10）：沒有執行時，新版程式的第一個交易就會補上，測試在
// src/app/api/cases/handover-without-timer.route.test.ts。這裡測腳本這條整批的路，結果必須和那一條相同。

const read = (name: string) => fs.readFileSync(path.join(process.cwd(), 'db/migrations', name), 'utf8');
const section = (sql: string, name: string) => sql.split(`-- ${name}:start`)[1].split(`-- ${name}:end`)[0];
const migration = read('0572_mail_cases_before_handover.sql');
const handover = fs.readFileSync(path.join(process.cwd(), 'scripts/handover/run.sql'), 'utf8');

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

/** 上線：migration 0575 記下這時已經無效的委託，部署的最後一步執行補換手的腳本。 */
const run = async () => {
  await goLive(kit);
  await kit.asOwner((db) => db.exec(`BEGIN; ${handover}; COMMIT;`));
};
const setState = (caseId: string, state: string) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query('UPDATE org.cases SET state = $2 WHERE id = $1', [caseId, state]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
const handlers = async (caseId: string) => (await custodies(kit, caseId)).map((c) => (c.handler_org_id === kit.orgB ? '屋主' : '業者'));
/** 屋主切到接手的案件上讀。 */
const inOrgAsHandler = <T>(caseId: string, sql: string) =>
  withTx({ kind: 'org', orgId: kit.orgB, record: { kind: 'case', id: caseId } }, async (tx) => (await tx.query<T>(sql, [caseId])).rows);
const notices = async () => [...(await inOrg(kit.orgA, `SELECT id FROM org.notifications WHERE kind = 'mandate.handed_over' ORDER BY id`)), ...(await inOrg(kit.orgB, `SELECT id FROM org.notifications WHERE kind = 'mandate.handed_over' ORDER BY id`))];

it('第一筆換手之前先補信與派送列的案件：內容和 0535 逐字相同，而且在 migration 裡（換手在 migration 之後才執行）', () => {
  expect(section(migration, 'backfill')).toBe(section(read('0535_case_custody_hardening.sql'), 'backfill'));
  expect(migration).not.toContain('hand_over_ended_mandate(');
});

describe('委託已經無效的既有案件', () => {
  it.each([
    ['draft', 'terminated'],
    ['signing', 'expired'],
    ['active', 'terminated'],
    ['move_out', 'expired'],
    ['settling', 'terminated'],
  ])('租賃案件在 %s、委託已 %s：屋主當下能處理，起日是上線當下，不回溯；再執行一次結果相同', async (state, ended) => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { state });
    await setState(mandate.caseId, ended);
    expect(await handlers(leaseCaseId)).toEqual(['業者']);
    const before = Date.now();
    await run();

    const once = await custodies(kit, leaseCaseId);
    expect(once[1]).toMatchObject({ handler_org_id: kit.orgB, basis: 'mandate_ended', basis_id: mandate.caseId, ended_at: null });
    expect(once[1].started_at.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(await inOrg(kit.orgB, `SELECT org.lock_handled_case($1, $2) IS NOT NULL AS mine`, [kit.orgB, leaseCaseId])).toEqual([{ mine: true }]);
    const sent = await notices();
    expect(sent).toHaveLength(2);

    await run();
    await runDailyTimers();
    expect(await custodies(kit, leaseCaseId)).toEqual(once);
    expect(await notices()).toEqual(sent);
  });

  it.each(['委託仍有效', 'closed', 'aborted', '屋主是代辦帳號'])('不換手：%s', async (why) => {
    const { mandate, leaseCaseId, granted } = await seedManagedLease(kit);
    if (why === '屋主是代辦帳號') await markProxyOwner(kit, granted.requestId);
    if (why === 'closed' || why === 'aborted') await setState(leaseCaseId, why);
    if (why !== '委託仍有效') await setState(mandate.caseId, 'terminated');
    await run();
    expect(await handlers(leaseCaseId)).toEqual(['業者']);
    expect(await notices()).toEqual([]);
  });

  it('退租點交已經確認、點交證明正在簽：留在退租中，等它簽完', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit);
    const inspection = await confirmMoveOut(kit, leaseCaseId);
    const certificate = newUlid();
    await ownerSql(
      kit,
      `INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id)
       VALUES ($1, $2, $3, $4, 'move_out', '{}'::jsonb, repeat('a', 64), $5)`,
      [certificate, kit.orgA, leaseCaseId, inspection, TEST_PARTY_ID],
    );
    await ownerSql(kit, `UPDATE org.inspection_certificates SET state = 'signing', sent_at = now(), rule_id = 'test', rule_version = 1 WHERE id = $1`, [certificate]);
    await setState(mandate.caseId, 'terminated');
    await run();
    expect(await handlers(leaseCaseId)).toEqual(['業者', '屋主']);
    expect(await inOrgAsHandler(leaseCaseId, 'SELECT state FROM org.cases WHERE id = $1')).toEqual([{ state: 'move_out' }]);
  });

  it('退租點交已經確認、點交證明還沒送簽：補完當下就在結算中', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit);
    await confirmMoveOut(kit, leaseCaseId);
    await setState(mandate.caseId, 'terminated');
    await run();
    const [kase] = await inOrgAsHandler<{ state: string; version: number }>(leaseCaseId, 'SELECT state, state_version AS version FROM org.cases WHERE id = $1');
    expect(kase.state).toBe('settling');
    const events = await inOrgAsHandler(leaseCaseId, `SELECT type, from_state, to_state, actor_party_id FROM org.case_events WHERE case_id = $1 AND to_state = 'settling'`);
    expect(events).toEqual([{ type: 'move_out_inspection_completed', from_state: 'move_out', to_state: 'settling', actor_party_id: null }]);
    await run();
    await runDailyTimers();
    expect(await inOrgAsHandler(leaseCaseId, 'SELECT state, state_version AS version FROM org.cases WHERE id = $1')).toEqual([kase]);
  });

  it('期間已過、排程還沒標成到期的委託：當下交給屋主。之後排程標成到期，屋主不會再收到第二則通知', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-2) });
    const before = Date.now();
    await run();
    const once = await custodies(kit, leaseCaseId);
    expect(once.map((c) => c.handler_org_id === kit.orgB)).toEqual([false, true]);
    expect(once[1].started_at.getTime()).toBeGreaterThanOrEqual(before - 1000);
    await runDailyTimers();
    expect(await inOrg(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [mandate.caseId])).toEqual([{ state: 'expired' }]);
    expect(await custodies(kit, leaseCaseId)).toEqual(once);
    expect(await inOrg(kit.orgB, `SELECT kind FROM org.notifications WHERE kind LIKE 'mandate.%'`)).toEqual([{ kind: 'mandate.handed_over' }]);
  });

  it('受託人的席位在上線前就關了：之後同一家業者的新委託開始，換回時席位恢復，而且只有一個', async () => {
    const granted = await seedPeople(kit);
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { granted });
    // 換手上線之前的收尾：委託結束時只關閉受託人
    await setState(mandate.caseId, 'terminated');
    await ownerSql(kit, `UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now() - interval '10 days', '[)') WHERE case_id = $1 AND relation = 'mandatary'`, [leaseCaseId]);
    await run();
    expect(await seatsOf(kit, leaseCaseId)).toEqual([]);

    const next = await seedNextMandate(kit, granted, { start: day(1), end: day(300) });
    await setMandateTerm(kit, next.caseId, { start: day(0), end: day(300) });
    await runDailyTimers();
    expect(await handlers(leaseCaseId)).toEqual(['業者', '屋主', '業者']);
    expect(await seatsOf(kit, leaseCaseId)).toEqual([{ party_id: TEST_PARTY_ID, relation: 'mandatary' }]);
  });
});
