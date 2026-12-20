import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMINDER_INTERVAL_DAYS, REMINDER_NOTICE_KIND } from '../../inspection-records/reminders';
import { withTx } from '../../pg/database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from '../../pg/route-test-kit';
import { newUlid } from '../../pg/ulid';
import type { OrgTx } from '../../pg/with-tx';
import { runScanTimers } from '../scan-timers';
import { inspectionRemindersTimer } from './inspection-reminders';
import { createTimerRegistry } from './registry';

// 點交提醒的計時器（MIL-136）。接縫是 runScanTimers：註冊、掃描、冪等、寫站內通知。
// 連線是 PGlite 的 app_rw。日期用「資料庫今天加幾天」算，不依賴真實日期。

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
  r.register(inspectionRemindersTimer);
  return r;
};

/** 資料庫的台北日期加 days 天。 */
async function dayFromNow(days: number): Promise<string> {
  const { rows } = await inOrg(kit.orgA, (tx) => tx.query<{ d: string }>(`SELECT to_char(org.inspection_today() + $1::int, 'YYYY-MM-DD') AS d`, [days]));
  return rows[0].d;
}

async function seedCase(orgId = kit.orgA): Promise<string> {
  const caseId = newUlid();
  await inOrg(orgId, async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'move_out', 'self_managed', '某某路 3 樓')`, [caseId, orgId]);
    const lessee = newUlid();
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '承租人')`, [lessee, `lessee-${lessee.toLowerCase()}@example.com`]);
    await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), orgId, caseId, lessee]);
  });
  return caseId;
}

async function seedRecord(caseId: string, kind: 'move_in' | 'move_out', state: 'draft' | 'pending_lessee_confirmation' = 'pending_lessee_confirmation', orgId = kit.orgA): Promise<string> {
  const id = newUlid();
  await inOrg(orgId, async (tx) => {
    await tx.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, $4, $5)`, [id, orgId, caseId, kind, TEST_PARTY_ID]);
    if (state !== 'draft') {
      await tx.query(`UPDATE org.inspection_records SET state = $2, submitted_at = now(), submitted_by_party_id = $3 WHERE id = $1`, [id, state, TEST_PARTY_ID]);
    }
  });
  return id;
}

async function seedNotice(caseId: string, recordId: string, deadlineOn: string): Promise<string> {
  const id = newUlid();
  await inOrg(kit.orgA, (tx) =>
    tx.query(
      `INSERT INTO org.inspection_demand_notices (id, org_id, case_id, record_id, noticed_on, deadline_on, method, content, recorded_by_party_id)
       VALUES ($1, $2, $3, $4, org.inspection_today(), $5, 'email', '請會同點交', $6)`,
      [id, kit.orgA, caseId, recordId, deadlineOn, TEST_PARTY_ID],
    ),
  );
  return id;
}

const notices = (orgId: string) =>
  inOrg(orgId, async (tx) => (await tx.query<{ title: string; body: string; link_path: string; kind: string; recipient_party_id: string | null }>(`SELECT title, body, link_path, kind, recipient_party_id FROM org.notifications ORDER BY created_at, id`)).rows);

describe('inspection_reminders：承租人還沒確認', () => {
  it('送出還不到間隔天數：不提醒', async () => {
    const caseId = await seedCase();
    await seedRecord(caseId, 'move_in');
    const result = await runScanTimers(registry(), { today: await dayFromNow(REMINDER_INTERVAL_DAYS - 1), limit: 100 });
    expect(result).toMatchObject({ fired: 0, failed: 0 });
    expect(await notices(kit.orgA)).toEqual([]);
  });

  it('入住點交：滿間隔天數提醒主辦組織一次，重跑與補跑不重複', async () => {
    const caseId = await seedCase();
    await seedRecord(caseId, 'move_in');
    const due = await dayFromNow(REMINDER_INTERVAL_DAYS);
    const first = await runScanTimers(registry(), { today: due, limit: 100 });
    expect(first).toMatchObject({ fired: 1, failed: 0 });
    const [n] = await notices(kit.orgA);
    expect(n).toMatchObject({ kind: REMINDER_NOTICE_KIND, title: '入住點交承租人還沒確認', link_path: `/cases/${caseId}`, recipient_party_id: null });
    expect(n.body).not.toMatch(/催告/);

    expect(await runScanTimers(registry(), { today: due, limit: 100 })).toMatchObject({ fired: 0, skipped: 1 });
    // 補跑：隔幾天才掃到，仍是同一把冪等鍵
    expect(await runScanTimers(registry(), { today: await dayFromNow(REMINDER_INTERVAL_DAYS + 3), limit: 100 })).toMatchObject({ fired: 0, skipped: 1 });
    expect(await notices(kit.orgA)).toHaveLength(1);
  });

  it('退租點交：提醒多一句能記催告，通知只寫進主辦組織', async () => {
    const caseId = await seedCase();
    await seedRecord(caseId, 'move_out');
    await runScanTimers(registry(), { today: await dayFromNow(REMINDER_INTERVAL_DAYS), limit: 100 });
    const [n] = await notices(kit.orgA);
    expect(n.title).toBe('退租點交承租人還沒確認');
    expect(n.body).toContain('能在案件頁記催告');
    expect(n.body).toContain('平台不判斷期限是否相當');
    expect(await notices(kit.orgB)).toEqual([]);
  });

  it('草稿、已確認、已視為完成的點交不提醒', async () => {
    const caseId = await seedCase();
    await seedRecord(caseId, 'move_in', 'draft');
    const other = await seedCase();
    const confirmedId = await seedRecord(other, 'move_in', 'pending_lessee_confirmation');
    await inOrg(kit.orgA, async (tx) => {
      const { rows } = await tx.query<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1`, [other]);
      await tx.query(`SELECT set_config('app.party_id', $1, true)`, [rows[0].party_id]); // 寫入者必須是承租人本人（0341）
      await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`, [newUlid(), kit.orgA, other, confirmedId, rows[0].party_id]);
      await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [confirmedId]);
    });
    const result = await runScanTimers(registry(), { today: await dayFromNow(30), limit: 100 });
    expect(result).toMatchObject({ fired: 0, failed: 0 });
  });

  it('已經記了催告的退租點交不再提醒「能記催告」', async () => {
    const caseId = await seedCase();
    const id = await seedRecord(caseId, 'move_out');
    await seedNotice(caseId, id, await dayFromNow(3));
    const result = await runScanTimers(registry(), { today: await dayFromNow(REMINDER_INTERVAL_DAYS), limit: 100 });
    // 所定期限（3 天後）已過，所以只有「期限已到」的提醒
    expect(result).toMatchObject({ fired: 1 });
    expect((await notices(kit.orgA)).map((n) => n.title)).toEqual(['催告的所定期限已到']);
  });
});

describe('inspection_reminders：催告的所定期限已到', () => {
  it('期限當天不提醒，隔天提醒一次，文字寫能標記視為完成但不會自動完成', async () => {
    const caseId = await seedCase();
    const id = await seedRecord(caseId, 'move_out');
    const deadline = await dayFromNow(2);
    await seedNotice(caseId, id, deadline);

    // 期限當天：所定期限還沒屆至
    expect(await runScanTimers(registry(), { today: deadline, limit: 100 })).toMatchObject({ fired: 0 });
    const next = await dayFromNow(3);
    expect(await runScanTimers(registry(), { today: next, limit: 100 })).toMatchObject({ fired: 1, failed: 0 });
    const [n] = await notices(kit.orgA);
    expect(n).toMatchObject({ title: '催告的所定期限已到', link_path: `/cases/${caseId}` });
    expect(n.body).toContain('能標記依條例第 12 條第 1 項視為完成點交');
    expect(n.body).toContain('平台不判斷');
    expect(n.body).not.toMatch(/\d+\s*天/);

    // 重跑與補跑不重複
    expect(await runScanTimers(registry(), { today: next, limit: 100 })).toMatchObject({ fired: 0, skipped: 1 });
    expect(await runScanTimers(registry(), { today: await dayFromNow(9), limit: 100 })).toMatchObject({ fired: 0, skipped: 1 });
    expect(await notices(kit.orgA)).toHaveLength(1);
    // 提醒不改任何狀態
    const { rows } = await inOrg(kit.orgA, (tx) => tx.query<{ state: string }>(`SELECT state FROM org.inspection_records WHERE id = $1`, [id]));
    expect(rows[0].state).toBe('pending_lessee_confirmation');
  });

  it('記了所定期限更晚的催告：只依最晚的那一筆，期限未到時不提醒', async () => {
    const caseId = await seedCase();
    const id = await seedRecord(caseId, 'move_out');
    await seedNotice(caseId, id, await dayFromNow(2));
    await seedNotice(caseId, id, await dayFromNow(10));
    const result = await runScanTimers(registry(), { today: await dayFromNow(5), limit: 100 });
    expect(result).toMatchObject({ fired: 0 });
    expect(await notices(kit.orgA)).toEqual([]);
  });

  it('入住點交沒有催告，不會有期限已到的提醒', async () => {
    const caseId = await seedCase();
    await seedRecord(caseId, 'move_in');
    await runScanTimers(registry(), { today: await dayFromNow(1), limit: 100 });
    expect(await notices(kit.orgA)).toEqual([]);
  });
});
