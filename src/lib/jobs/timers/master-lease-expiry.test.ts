import { LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { newUlid } from '../../pg/ulid';
import type { OrgTx } from '../../pg/with-tx';
import { runScanTimers } from '../scan-timers';
import { MASTER_LEASE_EXPIRY_NOTICE_KIND, masterLeaseExpiryTimer, subleaseListText } from './master-lease-expiry';
import { createTimerRegistry } from './registry';

// 包租到期與退租的通知（MIL-211 資料段二甲）。接縫是 runScanTimers：註冊、掃描、冪等、寫站內通知。
// 連線是 PGlite 的 app_rw。今天的日期由測試傳入，不依賴真實日期。包租的最後一天固定是 2029-12-31。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);
const registry = () => {
  const r = createTimerRegistry();
  r.register(masterLeaseExpiryTimer);
  return r;
};
const scan = (today: string) => runScanTimers(registry(), { today, limit: 100 });

const LEASE_END = '2029-12-31';

async function seedMaster(options: { orgId?: string; state?: string; leaseEnd?: string | null } = {}): Promise<string> {
  const orgId = options.orgId ?? kit.orgA;
  const id = newUlid();
  await inOrg(orgId, (tx) =>
    tx.query(
      `INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title, term_end)
       VALUES ($1, $2, $3, NULL, 'master_lease', '安居包租案件', $4)`,
      [id, orgId, options.state ?? 'active', options.leaseEnd === undefined ? LEASE_END : options.leaseEnd],
    ),
  );
  return id;
}

async function seedSublease(masterId: string, title: string, state = 'active', orgId = kit.orgA): Promise<string> {
  const id = newUlid();
  await inOrg(orgId, async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title) VALUES ($1, $2, $3, NULL, 'sublease', $4)`, [id, orgId, state, title]);
    await tx.query(LINK_CASE_SQL, [id, 'sublet_under', masterId]);
  });
  return id;
}

const notices = (orgId: string) =>
  inOrg(orgId, async (tx) => (await tx.query<{ title: string; body: string; link_path: string; kind: string; recipient_party_id: string | null }>(`SELECT title, body, link_path, kind, recipient_party_id FROM org.notifications ORDER BY created_at, id`)).rows);

describe('master_lease_expiry：到期前 30 日與到期隔天', () => {
  it('到期前 31 日：不通知。第 30 日起通知一次，重跑與補跑不重複', async () => {
    const masterId = await seedMaster();
    expect(await scan('2029-11-30')).toMatchObject({ fired: 0, failed: 0 });
    expect(await notices(kit.orgA)).toEqual([]);

    expect(await scan('2029-12-01')).toMatchObject({ fired: 1, failed: 0 });
    const [n] = await notices(kit.orgA);
    expect(n).toMatchObject({ kind: MASTER_LEASE_EXPIRY_NOTICE_KIND, title: '包租合約即將到期', link_path: `/cases/${masterId}`, recipient_party_id: null });
    expect(n.body).toContain('包租合約的租期到 2029-12-31 為止，當日仍有效');
    // 重跑與補跑（隔幾天才掃到、仍在 30 日區間內）仍是同一把冪等鍵
    expect(await scan('2029-12-01')).toMatchObject({ fired: 0, skipped: 1 });
    expect(await scan('2029-12-20')).toMatchObject({ fired: 0, skipped: 1 });
    expect(await notices(kit.orgA)).toHaveLength(1);
  });

  it('沒有到期前 60 日的提醒：第 60 日到第 31 日都不通知', async () => {
    await seedMaster();
    for (const day of ['2029-11-01', '2029-11-15', '2029-11-30']) {
      expect(await scan(day)).toMatchObject({ fired: 0, failed: 0 });
    }
    expect(await notices(kit.orgA)).toEqual([]);
  });

  it('到期當天不再多一則；到期隔天通知已到期，不寫自動終止', async () => {
    await seedMaster();
    expect(await scan('2029-12-01')).toMatchObject({ fired: 1 });
    expect(await scan('2029-12-31')).toMatchObject({ fired: 0, skipped: 1 });
    expect(await notices(kit.orgA)).toHaveLength(1);

    expect(await scan('2030-01-01')).toMatchObject({ fired: 1 });
    const all = await notices(kit.orgA);
    expect(all).toHaveLength(2);
    expect(all[1].title).toBe('包租合約已到期');
    expect(all[1].body).toContain('租期已在 2029-12-31 屆滿');
    expect(all[1].body).toContain('不能再建立新的轉租案件，也不能再送簽轉租合約');
    expect(all[1].body).toContain('不會被自動終止');
    expect(await scan('2030-03-01')).toMatchObject({ fired: 0 });
  });

  it('包租案件到期前 30 日內才生效：只有一則「即將到期」', async () => {
    await seedMaster();
    expect(await scan('2029-12-10')).toMatchObject({ fired: 1 });
    expect(await notices(kit.orgA)).toHaveLength(1);
  });

  it('列出底下進行中的轉租案件，已結案與別的包租案件的不列', async () => {
    const masterId = await seedMaster();
    const otherMaster = await seedMaster();
    await seedSublease(masterId, '和平東路 3 樓 A 室', 'active');
    await seedSublease(masterId, '和平東路 3 樓 B 室', 'signing');
    await seedSublease(masterId, '已結案的房間', 'closed');
    await seedSublease(otherMaster, '別的包租案件的房間', 'active');
    await scan('2030-01-01');
    const [n] = await notices(kit.orgA);
    const forThis = n.link_path === `/cases/${masterId}` ? n : (await notices(kit.orgA)).find((x) => x.link_path === `/cases/${masterId}`)!;
    expect(forThis.body).toContain('進行中的轉租案件共 2 件：和平東路 3 樓 A 室、和平東路 3 樓 B 室。');
    expect(forThis.body).not.toContain('已結案的房間');
    expect(forThis.body).not.toContain('別的包租案件的房間');
  });

  it('沒有進行中的轉租案件：寫「目前沒有」', async () => {
    await seedMaster();
    await scan('2030-01-01');
    expect((await notices(kit.orgA))[0].body).toContain('目前沒有進行中的轉租案件');
  });

  it('只通知、不改任何狀態：包租案件與轉租案件的狀態、租期都不變', async () => {
    const masterId = await seedMaster();
    const subId = await seedSublease(masterId, '房間', 'signing');
    const before = await inOrg(kit.orgA, async (tx) => (await tx.query('SELECT id, state, term_end, state_version, org.case_contract_id(org_id, id) FROM org.cases ORDER BY id')).rows);
    await scan('2030-01-01');
    await scan('2030-06-01');
    const after = await inOrg(kit.orgA, async (tx) => (await tx.query('SELECT id, state, term_end, state_version, org.case_contract_id(org_id, id) FROM org.cases ORDER BY id')).rows);
    expect(after).toEqual(before);
    expect(after.map((r) => (r as { id: string }).id).sort()).toEqual([masterId, subId].sort());
  });

  it('沒有 term_end、已結案或中止、不是包租案件、別的組織：不通知主辦組織以外的人', async () => {
    await seedMaster({ leaseEnd: null });
    await seedMaster({ state: 'closed' });
    await seedMaster({ state: 'aborted' });
    await seedMaster({ state: 'draft' });
    await scan('2030-01-01');
    expect(await notices(kit.orgA)).toEqual([]);

    // 別的組織的包租案件只通知它自己
    await seedMaster({ orgId: kit.orgB });
    await scan('2030-01-01');
    expect(await notices(kit.orgA)).toEqual([]);
    expect(await notices(kit.orgB)).toHaveLength(1);
  });
});

describe('master_lease_expiry：包租案件進入退租', () => {
  async function startMoveOut(masterId: string, occurredAt: string): Promise<void> {
    // 事件時間是測試用的固定日期（過去或未來）：只有種子的身分能寫資料庫時間 5 分鐘以外的時間（#909，ADR-0115）
    await kit.asSeed(() => inOrg(kit.orgA, async (tx) => {
      await tx.query(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [masterId]);
      await tx.query(
        `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, occurred_at) VALUES ($1, $2, $3, 'move_out_started', 'active', 'move_out', $4)`,
        [newUlid(), kit.orgA, masterId, occurredAt],
      );
    }));
  }

  it('進入退租的當天通知一次，列出進行中的轉租案件。重跑不重複', async () => {
    const masterId = await seedMaster({ leaseEnd: '2035-12-31' });
    await seedSublease(masterId, '房間 A', 'active');
    await startMoveOut(masterId, '2027-05-10T10:00:00+08:00');
    expect(await scan('2027-05-10')).toMatchObject({ fired: 1 });
    const [n] = await notices(kit.orgA);
    expect(n.title).toBe('包租案件進入退租');
    expect(n.body).toContain('進行中的轉租案件共 1 件：房間 A。');
    expect(n.body).toContain('不會被自動終止');
    expect(await scan('2027-05-12')).toMatchObject({ fired: 0, skipped: 1 });
  });

  it('取消退租後又退租，是新的一天，通知一次', async () => {
    const masterId = await seedMaster({ leaseEnd: '2035-12-31' });
    await startMoveOut(masterId, '2027-05-10T10:00:00+08:00');
    await scan('2027-05-10');
    await inOrg(kit.orgA, (tx) => tx.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [masterId]));
    expect(await scan('2027-05-20')).toMatchObject({ fired: 0 });
    await startMoveOut(masterId, '2027-06-01T10:00:00+08:00');
    expect(await scan('2027-06-01')).toMatchObject({ fired: 1 });
    expect(await notices(kit.orgA)).toHaveLength(2);
  });
});

describe('subleaseListText', () => {
  it('超過 10 件只列前 10 個標題，後面寫「等」，過長的標題截成 40 字', () => {
    const titles = Array.from({ length: 11 }, (_, i) => `房間 ${i + 1}`);
    const text = subleaseListText(titles, 12);
    expect(text).toContain('共 12 件');
    expect(text).toContain('房間 10 等');
    expect(text).not.toContain('房間 11');
    expect(subleaseListText(['長'.repeat(100)], 1).length).toBeLessThan(80);
  });
});
