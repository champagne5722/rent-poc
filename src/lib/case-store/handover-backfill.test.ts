import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { markProxyOwner } from './entry-test-kit';
import { custodies, inOrg, runDailyTimers, seedManagedLease } from './handover-test-kit';

// 上線時的補寫（migration 0572，#1594）：委託已經無效的既有案件由屋主接手。
// 既有案件是換手上線之前留下的：委託管理案件直接標成已終止或已到期，沒有經過會換手的正式入口。

const read = (name: string) => fs.readFileSync(path.join(process.cwd(), 'db/migrations', name), 'utf8');
const section = (sql: string, name: string) => sql.split(`-- ${name}:start`)[1].split(`-- ${name}:end`)[0];
const migration = read('0572_hand_over_ended_mandates.sql');
const handover = section(migration, 'handover');

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const run = () => kit.asOwner((db) => db.exec(`BEGIN; ${handover}; COMMIT;`));
const setState = (caseId: string, state: string) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query('UPDATE org.cases SET state = $2 WHERE id = $1', [caseId, state]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
const handlers = async (caseId: string) => (await custodies(kit, caseId)).map((c) => (c.handler_org_id === kit.orgB ? '屋主' : '業者'));
const notices = async () => [...(await inOrg(kit.orgA, `SELECT id FROM org.notifications ORDER BY id`)), ...(await inOrg(kit.orgB, `SELECT id FROM org.notifications ORDER BY id`))];

it('換手之前先補信與派送列的案件：內容和 0535 逐字相同，而且排在換手前面', () => {
  expect(section(migration, 'backfill')).toBe(section(read('0535_case_custody_hardening.sql'), 'backfill'));
  expect(migration.indexOf('-- backfill:end')).toBeLessThan(migration.indexOf('-- handover:start'));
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

  it('不換手的：已結案、已放棄、委託仍有效、屋主是代辦帳號', async () => {
    const { mandate, leaseCaseId, granted } = await seedManagedLease(kit);
    await run();
    expect(await handlers(leaseCaseId), '委託仍有效').toEqual(['業者']);
    await setState(mandate.caseId, 'terminated');
    for (const state of ['closed', 'aborted']) {
      await setState(leaseCaseId, state);
      await run();
      expect(await handlers(leaseCaseId), state).toEqual(['業者']);
    }
    await setState(leaseCaseId, 'active');
    await markProxyOwner(kit, granted.requestId);
    await run();
    expect(await handlers(leaseCaseId), '代辦帳號').toEqual(['業者']);
    expect(await notices()).toEqual([]);
  });
});
