import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runScanTimers } from '../jobs/scan-timers';
import { timerRegistry } from '../jobs/timers';
import { withTx } from '../pg/database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import { markProxyOwner } from './entry-test-kit';
import { custodies, day, inOrg, ownerSql, rawRows, runDailyTimers, seatsOf, seedManagedLease, seedNextMandate, seedPeople, setMandateTerm } from './handover-test-kit';

// 出事時停得下來、退得回去（#1594 預審必改 2，ADR-0124「部署、停下與退回」）。
// 這裡測的是 scripts/handover/ 的三段 SQL 與兩個開關，也就是 npm run db:handover 執行的同一份內容：
//   count.sql   只讀，印出現在執行換手會換幾件。部署前就能跑：只用 0570 之前就有的表與函式。
//   run.sql     把委託已經無效的既有案件交給屋主。新版程式上線、流量切換之後才執行，不在 migration 裡。
//   revert.sql  把因為委託結束而交給屋主、還沒結束的案件換回業者。要先關掉換手。
// 開關在 control.switches：handover:mandate_ended 關掉換手，timer:mandate_handover 關掉每日對帳的計時器，各自獨立。
// 連線是 PGlite，腳本的部分用 app_owner（和 migration 相同的身分）。

const sql = (name: string) => fs.readFileSync(path.join(process.cwd(), 'scripts/handover', name), 'utf8');
const migrations = () => fs.readdirSync(path.join(process.cwd(), 'db/migrations')).filter((n) => n.endsWith('.sql')).sort();

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

type Counts = Record<string, number>;
/** 執行一段腳本，回它留在連線設定裡的結果（只有件數）。失敗時收回交易，丟出原本的錯誤。 */
const script = (name: string): Promise<Counts> =>
  kit.asOwner(async (db) => {
    await db.exec('BEGIN');
    try {
      await db.exec(sql(name));
      await db.exec('COMMIT');
    } catch (error) {
      await db.exec('ROLLBACK');
      throw error;
    }
    const { rows } = await db.query<{ result: Counts }>(`SELECT current_setting('handover.result', true)::jsonb AS result`);
    return rows[0].result;
  });
const setSwitch = (name: string, enabled: boolean) =>
  kit.asOwner((db) =>
    db.query(`INSERT INTO control.switches (name, enabled) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`, [name, enabled]),
  );
const setState = (caseId: string, state: string) => ownerSql(kit, 'UPDATE org.cases SET state = $2 WHERE id = $1', [caseId, state]);
const handlers = async (caseId: string) => (await custodies(kit, caseId)).map((c) => [c.handler_org_id === kit.orgB ? '屋主' : '業者', c.basis]);
const handledAs = async (caseId: string) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    const { rows } = await db.query<{ handled_as: string | null; state: string }>('SELECT handled_as, state FROM org.cases WHERE id = $1', [caseId]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
    return rows[0];
  });
// 不經過 withTx 讀：withTx 的每個交易開始時會補完到期的換手，這裡要看的常常是「還沒有新版程式的交易碰過」的狀態
const noticesOf = (orgId: string, kind: string) => rawRows<{ title: string; body: string }>(kit, orgId, `SELECT title, body FROM org.notifications WHERE kind = $1 ORDER BY id`, [kind]);
/** 業者的管理員有沒有結束案件的出口。新版程式的交易。 */
const exitOpen = async (caseId: string) => (await inOrg<{ open: boolean }>(kit.orgA, 'SELECT registry.case_without_successor($1) AS open', [caseId], TEST_PARTY_ID))[0].open;
const endMandate = (caseId: string, state: 'terminated' | 'expired' = 'terminated') => setState(caseId, state);

describe('migration 不換手', () => {
  it('db/migrations 裡沒有任何一個檔在執行時呼叫換手：換手留給流量切換之後的腳本與排程', () => {
    for (const name of migrations()) {
      const text = fs.readFileSync(path.join(process.cwd(), 'db/migrations', name), 'utf8');
      // 函式本體（CREATE FUNCTION … $$ … $$）裡提到的不算，只看檔案執行時直接跑的 DO 區塊
      const doBlocks = [...text.matchAll(/^DO \$\$[\s\S]*?^\$\$;/gm)].map((m) => m[0]).join('\n');
      expect(doBlocks, name).not.toMatch(/hand_over_ended_mandate|reconcile_case_handlers|transfer_case/);
    }
  });

  it('只跑完 migration、還沒有新版程式的交易：委託已經無效的既有案件仍由業者經手，沒有通知。新版程式的第一個交易才補上', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit);
    await endMandate(mandate.caseId);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    expect(await noticesOf(kit.orgB, 'mandate.handed_over')).toEqual([]);
    // 流量切換之後：新版程式在這家業者開的第一個交易，不論做什麼
    await inOrg(kit.orgA, 'SELECT 1');
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
    expect(await noticesOf(kit.orgB, 'mandate.handed_over')).toHaveLength(1);
  });
});

describe('部署前印出會換幾件（count.sql）', () => {
  it('只讀：不用 0570 之後才有的表、欄位與函式，所以還沒跑 migration 的資料庫也能執行', () => {
    const text = sql('count.sql');
    for (const later of ['handled_as', 'hand_over_ended_mandate', 'reconcile_case_handlers', 'mandate_on_day', 'signed_mandates', 'leases_under_mandate', 'control.switches', 'switch_on', 'transfer_case']) {
      expect(text, later).not.toContain(later);
    }
    expect(text).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE)\b/);
  });

  it('件數和實際執行換手的結果相同；不換手的各算在自己的原因', async () => {
    const granted = await seedPeople(kit);
    const more = async () => {
      const next = await (await import('./entry-test-kit')).grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: (await import('./handover-test-kit')).OWNER });
      return seedManagedLease(kit, { granted: next });
    };
    const [terminated, expired, overdue, valid, closed] = [await seedManagedLease(kit, { granted }), await more(), await more(), await more(), await more()];
    // 資料備好之後才讓委託結束，之後到執行腳本之前沒有新版程式的交易：等於舊版程式還在服務的期間（部署前）
    // 會換：已終止一件、已到期一件、期間已過還沒標成到期一件
    await endMandate(terminated.mandate.caseId);
    await endMandate(expired.mandate.caseId, 'expired');
    await setMandateTerm(kit, overdue.mandate.caseId, { start: day(-300), end: day(-2) });
    // 不換：委託仍有效（valid）、案件已結案
    await endMandate(closed.mandate.caseId);
    await setState(closed.leaseCaseId, 'closed');

    const before = await script('count.sql');
    expect(before).toEqual({ hand_over: 3, terminated: 1, expired: 1, term_passed: 1, proxy_owner: 0, no_owner_org: 0, lessor_not_mandator: 0, continues: 0 });
    // 只讀：什麼都沒換
    for (const lease of [terminated, expired, overdue, valid, closed]) expect(await handlers(lease.leaseCaseId)).toEqual([['業者', 'case_created']]);

    const ran = await script('run.sql');
    expect(ran).toEqual({ handed_over: before.hand_over });
    for (const lease of [terminated, expired, overdue]) expect((await handlers(lease.leaseCaseId)).at(-1)).toEqual(['屋主', 'mandate_ended']);
    for (const lease of [valid, closed]) expect(await handlers(lease.leaseCaseId)).toEqual([['業者', 'case_created']]);
    // 換完之後再數：沒有要換的了
    expect(await script('count.sql')).toMatchObject({ hand_over: 0 });
    expect(await script('run.sql')).toEqual({ handed_over: 0 });
  });

  it('屋主使用代辦帳號：算在代辦帳號，不算換手', async () => {
    const { mandate, leaseCaseId, granted } = await seedManagedLease(kit);
    await markProxyOwner(kit, granted.requestId);
    await endMandate(mandate.caseId);
    expect(await script('count.sql')).toMatchObject({ hand_over: 0, proxy_owner: 1 });
    expect(await script('run.sql')).toEqual({ handed_over: 0 });
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
  });

  it('同一家業者的新委託今天已經開始：算在接續，不算換手', async () => {
    const granted = await seedPeople(kit);
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { granted });
    await seedNextMandate(kit, granted, { start: day(0), end: day(300) });
    await endMandate(mandate.caseId);
    expect(await script('count.sql')).toMatchObject({ hand_over: 0, continues: 1 });
    expect(await script('run.sql')).toEqual({ handed_over: 0 });
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
  });
});

describe('開關：換手（handover:mandate_ended）', () => {
  it('關掉之後：腳本、委託結束的收尾、每日對帳與交易開始時的補換手都不換手；打開之後第一個交易就補上，起日是打開的時間', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit);
    await setSwitch('handover:mandate_ended', false);
    await endMandate(mandate.caseId);
    expect(await script('run.sql')).toEqual({ handed_over: 0 });
    await runDailyTimers();
    await inOrg(kit.orgB, 'SELECT 1');
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    expect(await noticesOf(kit.orgB, 'mandate.handed_over')).toEqual([]);

    const reopened = Date.now();
    await setSwitch('handover:mandate_ended', true);
    await inOrg(kit.orgB, 'SELECT 1');
    const rows = await custodies(kit, leaseCaseId);
    expect(rows.map((c) => c.basis)).toEqual(['case_created', 'mandate_ended']);
    expect(rows[1].started_at.getTime()).toBeGreaterThanOrEqual(reopened - 1000);
  });

  it('關掉的期間：業者的管理員沒有結束案件的出口。案件列為待處理，業者與屋主各收到一則通知，不重複；打開之後交給屋主', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit);
    await setSwitch('handover:mandate_ended', false);
    await endMandate(mandate.caseId);
    expect(await exitOpen(leaseCaseId)).toBe(false);
    await runDailyTimers();
    expect(await exitOpen(leaseCaseId)).toBe(false);
    const [toPractice, toOwner] = [await noticesOf(kit.orgA, 'mandate.pending_handover_disabled'), await noticesOf(kit.orgB, 'mandate.pending_handover_disabled')];
    expect([toPractice.length, toOwner.length]).toEqual([1, 1]);
    expect(toPractice[0].body).toContain('1 件');
    expect(toPractice[0].body).toContain('不能由你結束');
    expect(toOwner[0].body).toContain('恢復之後會自動交給你');
    expect(JSON.stringify([toPractice, toOwner])).not.toMatch(/@|承租人乙|地址/);

    await setSwitch('handover:mandate_ended', true);
    expect(await exitOpen(leaseCaseId)).toBe(false);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
    expect(await noticesOf(kit.orgB, 'mandate.handed_over')).toHaveLength(1);
  });

  it('關掉換手不影響換回：同一家業者的新委託開始時，屋主經手的案件照常換回業者', async () => {
    const granted = await seedPeople(kit);
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { granted });
    await endMandate(mandate.caseId);
    await script('run.sql');
    await setSwitch('handover:mandate_ended', false);
    const next = await seedNextMandate(kit, granted, { start: day(1), end: day(300) });
    await setMandateTerm(kit, next.caseId, { start: day(0), end: day(300) });
    await runDailyTimers();
    expect((await handlers(leaseCaseId)).at(-1)).toEqual(['業者', 'mandate_started']);
  });
});

describe('開關：每日對帳的計時器（timer:mandate_handover）', () => {
  it('關掉之後這個計時器不執行，其他計時器照常；換手不靠它，照樣發生；打開之後同一天補跑', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit);
    await endMandate(mandate.caseId);
    await setSwitch('timer:mandate_handover', false);
    const stopped = await runScanTimers(timerRegistry, { today: day(0), limit: 500 });
    expect(stopped.failures).toEqual([]);
    expect(stopped.disabled).toEqual(['mandate_handover']);
    expect(await inOrg(kit.orgA, `SELECT 1 AS n FROM control.timer_fires WHERE timer = 'mandate_handover'`)).toEqual([]);

    // 換手的開關是另一個，也不靠這個計時器：其他計時器在這家業者開的交易已經把換手補上
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
    expect(await script('run.sql')).toEqual({ handed_over: 0 });

    await setSwitch('timer:mandate_handover', true);
    const resumed = await runScanTimers(timerRegistry, { today: day(0), limit: 500 });
    expect(resumed.disabled).toEqual([]);
    expect(await inOrg(kit.orgA, `SELECT count(*)::int AS n FROM control.timer_fires WHERE timer = 'mandate_handover'`)).toEqual([{ n: 1 }]);
  });

  it('網站的連線只能讀開關，不能改', async () => {
    await expect(withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`INSERT INTO control.switches (name, enabled) VALUES ('handover:mandate_ended', false)`))).rejects.toThrow(/permission denied|權限/);
    expect(await inOrg(kit.orgA, `SELECT control.switch_on('handover:mandate_ended') AS on`)).toEqual([{ on: true }]);
  });
});

describe('換回業者（revert.sql）', () => {
  it('換手還開著時拒絕執行：不關掉的話，每日對帳會再交給屋主', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit);
    await endMandate(mandate.caseId);
    await script('run.sql');
    await expect(script('revert.sql')).rejects.toThrow(/先關掉換手/);
    expect((await handlers(leaseCaseId)).at(-1)).toEqual(['屋主', 'mandate_ended']);
  });

  it('還沒結束的案件換回業者：經手紀錄多一筆，照代管規則，受託人的席位恢復，兩邊各一則通知；再執行一次不多寫', async () => {
    const granted = await seedPeople(kit);
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { granted });
    await endMandate(mandate.caseId);
    await script('run.sql');
    expect(await handledAs(leaseCaseId)).toMatchObject({ handled_as: 'self_managed' });
    expect(await seatsOf(kit, leaseCaseId)).toEqual([]);

    await setSwitch('handover:mandate_ended', false);
    expect(await script('revert.sql')).toEqual({ reverted: 1 });
    const after = await custodies(kit, leaseCaseId);
    expect(after.map((c) => [c.handler_org_id === kit.orgB ? '屋主' : '業者', c.basis])).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended'], ['業者', 'handover_reverted']]);
    expect(after[2]).toMatchObject({ basis_id: mandate.caseId, ended_at: null });
    expect(after[1].ended_at).toEqual(after[2].started_at);
    expect(await handledAs(leaseCaseId)).toMatchObject({ handled_as: null });
    expect(await seatsOf(kit, leaseCaseId)).toEqual([{ party_id: TEST_PARTY_ID, relation: 'mandatary' }]);
    // 業者讀得到案件，屋主不再是經手方
    expect(await inOrg(kit.orgA, 'SELECT org.lock_handled_case($1, $2) IS NOT NULL AS mine', [kit.orgA, leaseCaseId])).toEqual([{ mine: true }]);
    expect(await inOrg(kit.orgB, 'SELECT org.lock_handled_case($1, $2) IS NOT NULL AS mine', [kit.orgB, leaseCaseId])).toEqual([{ mine: false }]);
    // 通知只寫件數，不說業者能代屋主操作：委託已經結束
    const [toOwner] = await noticesOf(kit.orgB, 'mandate.handover_reverted');
    const [toPractice] = await noticesOf(kit.orgA, 'mandate.handover_reverted');
    expect(toOwner.body).toContain('1 件');
    expect(toPractice.body).toContain('委託已經結束');
    expect(JSON.stringify([toOwner, toPractice])).not.toMatch(/@|承租人乙|地址/);

    expect(await script('revert.sql')).toEqual({ reverted: 0 });
    expect(await custodies(kit, leaseCaseId)).toEqual(after);
    expect(await noticesOf(kit.orgB, 'mandate.handover_reverted')).toHaveLength(1);
  });

  it('已經結案的不動；換回之後業者的管理員仍然沒有結束案件的出口；重新打開換手，再交給屋主', async () => {
    const granted = await seedPeople(kit);
    const open = await seedManagedLease(kit, { granted });
    await endMandate(open.mandate.caseId);
    await script('run.sql');
    const { grantPropertyToPractice } = await import('./entry-test-kit');
    const { OWNER } = await import('./handover-test-kit');
    const closed = await seedManagedLease(kit, { granted: await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER }) });
    await endMandate(closed.mandate.caseId);
    await script('run.sql');
    await setState(closed.leaseCaseId, 'closed');

    await setSwitch('handover:mandate_ended', false);
    expect(await script('revert.sql')).toEqual({ reverted: 1 });
    expect((await handlers(closed.leaseCaseId)).at(-1)).toEqual(['屋主', 'mandate_ended']);
    expect(await exitOpen(open.leaseCaseId)).toBe(false);
    // 換回時已經各通知過一則，不再另寫待處理的通知
    expect(await noticesOf(kit.orgA, 'mandate.pending_handover_disabled')).toEqual([]);

    await setSwitch('handover:mandate_ended', true);
    await runDailyTimers();
    expect((await handlers(open.leaseCaseId)).map((h) => h[1])).toEqual(['case_created', 'mandate_ended', 'handover_reverted', 'mandate_ended']);
    expect(await handledAs(open.leaseCaseId)).toMatchObject({ handled_as: 'self_managed' });
  });

  it('網站的連線不能呼叫換回的函式', async () => {
    await expect(withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query('SELECT registry.revert_mandate_handover(now())'))).rejects.toThrow(/permission denied|權限/);
  });
});

describe('通知：同一件委託第二批補交的案件', () => {
  it('第一批換手之後，同一件委託底下又有案件補交：屋主與業者各再收到一則，寫這一批的件數；沒有新的案件時不多寫', async () => {
    const granted = await seedPeople(kit);
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { granted });
    await endMandate(mandate.caseId);
    expect(await script('run.sql')).toEqual({ handed_over: 1 });
    expect(await noticesOf(kit.orgB, 'mandate.handed_over')).toHaveLength(1);
    expect(await noticesOf(kit.orgA, 'mandate.handed_over')).toHaveLength(1);

    // 第二批：同一件委託底下、換手之後又回到業者手上的案件（換回之後重新打開換手），由每日對帳補交
    await setSwitch('handover:mandate_ended', false);
    expect(await script('revert.sql')).toEqual({ reverted: 1 });
    await setSwitch('handover:mandate_ended', true);
    await runDailyTimers();
    expect((await handlers(leaseCaseId)).at(-1)).toEqual(['屋主', 'mandate_ended']);
    const toOwner = await noticesOf(kit.orgB, 'mandate.handed_over');
    expect(toOwner).toHaveLength(2);
    expect(toOwner[1].body).toContain('1 件');
    expect(await noticesOf(kit.orgA, 'mandate.handed_over')).toHaveLength(2);

    // 沒有新的案件時，重複執行不多寫
    await runDailyTimers(day(1));
    expect(await script('run.sql')).toEqual({ handed_over: 0 });
    expect(await noticesOf(kit.orgB, 'mandate.handed_over')).toHaveLength(2);
    expect(await noticesOf(kit.orgA, 'mandate.handed_over')).toHaveLength(2);
  });
});
