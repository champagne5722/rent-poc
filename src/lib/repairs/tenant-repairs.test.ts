import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Forbidden } from '@/lib/authorize';
import { findOrCreateParty, insertCaseMember, withCaseMemberTx, type CaseMemberTx } from '@/lib/case-store';
import type { StoredPhoto } from '@/lib/file-store';
import { withTx } from '@/lib/pg/test-tx';
import { joinOrg, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { setSeedClock } from '@/lib/pg/seed-clock';
import { newUlid } from '@/lib/pg/ulid';
import type { RepairInput } from '@/lib/tenancy-records';
import {
  createForwardRecord,
  findRepairPhotoFileForLessee,
  getRepairForLessee,
  listRepairsForLessee,
  parseForwardInput,
  prepareLesseeRepairReport,
  reportRepairByLessee,
  transitionRepair,
  type RepairPhotoInput,
} from './index';
import { parseReportInput } from './content';

// 承租人報修（MIL-133 決定 10、12）：reportRepairByLessee 與承租人的讀取方法，都收 CaseMemberTx，用 tx.caseId 過濾。
// 路由與畫面留給 MIL-141。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  // 固定帳號被記成自管租賃的出租人：要是 A 組織的成員，成員列才算數（migration 0610）
  await joinOrg(kit, kit.orgA, TEST_PARTY_ID, 'admin');
});

const PAST = new Date('2026-01-01T00:00:00.000Z');
const ANNEX = [
  { movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' },
  { movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', note: '二手' },
];

interface SeedOptions {
  state?: string;
  businessType?: 'self_managed' | 'managed';
  lessees?: string[];
  withUnit?: boolean;
}

async function seedCase(opts: SeedOptions = {}): Promise<{ caseId: string; lessees: Record<string, string>; unitId: string | null }> {
  const caseId = newUlid();
  const lessees: Record<string, string> = {};
  let unitId: string | null = null;
  await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, $4, '某某路 3 樓')`, [
      caseId,
      kit.orgA,
      opts.state ?? 'active',
      opts.businessType ?? 'self_managed',
    ]);
    if (opts.withUnit) {
      unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '承租人報修測試地址']);
      await tx.query(`UPDATE org.cases SET rental_unit_id = $2 WHERE id = $1`, [caseId, unitId]);
    }
    const contractId = newUlid();
    await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4::jsonb)`, [
      contractId,
      kit.orgA,
      caseId,
      JSON.stringify({ equipmentAnnex: ANNEX }),
    ]);
    await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
    for (const [i, email] of (opts.lessees ?? ['lessee1@example.com']).entries()) {
      const partyId = await findOrCreateParty(tx, email, `承租人${i + 1}`);
      await insertCaseMember(tx, caseId, { partyId, relation: i === 0 ? 'lessee' : 'co_lessee' }, PAST);
      lessees[email] = partyId;
    }
  });
  return { caseId, lessees, unitId };
}

const rcOf = (partyId: string) => ({ kind: 'party' as const, userId: TEST_USER_ID, partyId, requestId: 't' });
const report = <T,>(partyId: string, caseId: string, fn: (tx: CaseMemberTx) => Promise<T>) => withCaseMemberTx(rcOf(partyId), { caseId, action: 'repair.report' }, fn);
const read = <T,>(partyId: string, caseId: string, fn: (tx: CaseMemberTx) => Promise<T>) => withCaseMemberTx(rcOf(partyId), { caseId, action: 'repair.read' }, fn);

const inA = <T,>(fn: (tx: import('@/lib/pg/with-tx').OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

function parsed(input: unknown, hostFields = false) {
  const result = parseReportInput(input, hostFields);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const photo = (orgId: string, recordId: string, n = 1): RepairPhotoInput => ({
  caption: `照片 ${n}`,
  stored: {
    objectKey: `org/${orgId}/repair/${recordId}/photo-${n}.jpg`,
    sha256: String(n).repeat(64).slice(0, 64),
    contentType: 'image/jpeg',
    byteSize: 8,
    fileName: `a${n}.jpg`,
  } as unknown as StoredPhoto,
});

const auditActions = () => inA(async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action LIKE 'repair.%' ORDER BY seq`)).rows.map((r) => r.action));

describe('reportRepairByLessee：承租人報修', () => {
  it('寫入已報修的紀錄：報修人是本人、管道是平台、報修日是今天，租賃單位從案件複製，沒有處理者與費用', async () => {
    const { caseId, lessees, unitId } = await seedCase({ withUnit: true });
    const me = lessees['lessee1@example.com'];
    const result = await report(me, caseId, (tx) => reportRepairByLessee(tx, { report: parsed({ description: '冷氣不冷', location: '主臥' }), photos: [] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.view.record).toMatchObject({
      caseId,
      kind: 'repair',
      state: 'reported',
      reporterPartyId: me,
      // 承租人端看到的自己是帳號名稱，不是主辦組織填的姓名（#1783）
      reporterName: 'lessee1',
      reporterRelation: 'lessee',
      reportChannel: 'platform',
      description: '冷氣不冷',
      location: '主臥',
      rentalUnitId: unitId,
      handlerPartyId: null,
      cost: null,
      payer: null,
      createdByPartyId: me,
    });
    const today = (await inA((tx) => tx.query<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Asia/Taipei')::date)::text AS d`))).rows[0].d;
    expect(result.view.record.reportedOn).toBe(today);
    expect(await auditActions()).toEqual(['repair.create']);
  });

  it('網站的身分撥種子的時鐘沒有作用：報修日仍是資料庫的今天（#1206）', async () => {
    const { caseId, lessees } = await seedCase();
    const result = await report(lessees['lessee1@example.com'], caseId, async (tx) => {
      await setSeedClock(tx, new Date('2026-01-18T04:00:00Z'));
      return reportRepairByLessee(tx, { report: parsed({ description: '水龍頭滴水' }), photos: [] });
    });
    const today = (await inA((tx) => tx.query<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Asia/Taipei')::date)::text AS d`))).rows[0].d;
    expect(result.ok && result.view.record.reportedOn).toBe(today);
  });

  it('開始處理與完成的時間讀種子的時鐘；網站的身分撥了沒有作用，仍是資料庫的現在（#1207）', async () => {
    const startAt = new Date('2026-01-19T02:00:00Z');
    const completeAt = new Date('2026-01-20T08:00:00Z');
    const extras = { completedOn: null, repairedBy: '', advancedBy: null, settlementMethod: null, settlementOn: null, reason: '' };
    const run = async () => {
      const { caseId, lessees } = await seedCase();
      const reported = await report(lessees['lessee1@example.com'], caseId, async (tx) => {
        await setSeedClock(tx, new Date('2026-01-18T04:00:00Z'));
        return reportRepairByLessee(tx, { report: parsed({ description: '水龍頭滴水' }), photos: [] });
      });
      if (!reported.ok) throw new Error(reported.reason);
      const step = (at: Date, input: RepairInput) =>
        inA(async (tx) => {
          await setSeedClock(tx, at);
          return transitionRepair(tx, { caseId, repairId: reported.view.record.id, actorPartyId: TEST_PARTY_ID, transition: { input, extras } });
        });
      const started = await step(startAt, { type: 'start' });
      const completed = await step(completeAt, { type: 'complete', cost: 3200, payer: 'lessor' });
      if (!started.ok || !completed.ok) throw new Error('轉移被擋下');
      return completed.view.record;
    };
    const site = await run();
    expect(Math.abs(Date.now() - Date.parse(site.startedAt!))).toBeLessThan(300_000);
    expect(Math.abs(Date.now() - Date.parse(site.completedAt!))).toBeLessThan(300_000);
    expect(await kit.asSeed(run)).toMatchObject({ startedAt: startAt.toISOString(), completedAt: completeAt.toISOString(), completedOn: '2026-01-20' });
  });

  it('共同承租人報修，關係記為 co_lessee', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    const result = await report(lessees['b@example.com'], caseId, (tx) => reportRepairByLessee(tx, { report: parsed({ description: '水龍頭滴水' }), photos: [] }));
    expect(result.ok && result.view.record).toMatchObject({ reporterRelation: 'co_lessee', reporterPartyId: lessees['b@example.com'] });
  });

  it('輸入裡的管道、報修日與報修人一律忽略：承租人不能冒充別人或改報修日', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    const me = lessees['a@example.com'];
    const forged = parsed({ description: '冒充', channel: 'phone', reportedOn: '2020-01-01', reporterPartyId: lessees['b@example.com'] }, true);
    const result = await report(me, caseId, (tx) => reportRepairByLessee(tx, { report: forged, photos: [] }));
    expect(result.ok && result.view.record).toMatchObject({ reporterPartyId: me, reporterRelation: 'lessee', reportChannel: 'platform' });
    expect(result.ok && result.view.record.reportedOn).not.toBe('2020-01-01');
  });

  it('連結設備附件列：快照那一列。沒有這一列時回 unknown_annex_row，什麼都不寫', async () => {
    const { caseId, lessees } = await seedCase();
    const me = lessees['lessee1@example.com'];
    const ok = await report(me, caseId, (tx) => reportRepairByLessee(tx, { report: parsed({ description: '冰箱不冷', annexRowNo: 1 }), photos: [] }));
    expect(ok.ok && ok.view.record.annexRow).toEqual({ rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', note: '二手' });
    const bad = await report(me, caseId, (tx) => reportRepairByLessee(tx, { report: parsed({ description: 'x', annexRowNo: 9 }), photos: [] }));
    expect(bad).toEqual({ ok: false, reason: 'unknown_annex_row' });
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toHaveLength(1);
  });

  it('照片：用先產生的紀錄 ID 組 key，存 key 與 SHA-256。超過 20 張回 too_many_photos，什麼都不寫', async () => {
    const { caseId, lessees } = await seedCase();
    const me = lessees['lessee1@example.com'];
    const id = newUlid();
    const prep = await report(me, caseId, (tx) => prepareLesseeRepairReport(tx));
    expect(prep).toEqual({ ok: true, orgId: kit.orgA });
    const ok = await report(me, caseId, (tx) => reportRepairByLessee(tx, { id, report: parsed({ description: '漏水' }), photos: [photo(kit.orgA, id, 1), photo(kit.orgA, id, 2)] }));
    expect(ok.ok && ok.view.record.id).toBe(id);
    expect(ok.ok && ok.view.photos.map((p) => p.fileName)).toEqual(['a1.jpg', 'a2.jpg']);
    expect(JSON.stringify(ok)).not.toContain('org/');
    const tooMany = await report(me, caseId, (tx) =>
      reportRepairByLessee(tx, { report: parsed({ description: 'x' }), photos: Array.from({ length: 21 }, (_, i) => photo(kit.orgA, id, i + 1)) }),
    );
    expect(tooMany).toEqual({ ok: false, reason: 'too_many_photos' });
    // 承租人一次最多 3 張（MIL-141）：第 4 張就被擋，什麼都不寫
    const four = await report(me, caseId, (tx) =>
      reportRepairByLessee(tx, { report: parsed({ description: 'x' }), photos: [1, 2, 3, 4].map((n) => photo(kit.orgA, id, n)) }),
    );
    expect(four).toEqual({ ok: false, reason: 'too_many_photos' });
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toHaveLength(1);
  });

  it('通知只寫進主辦組織的站內通知，內容不放報修內容，沒有 email', async () => {
    const { caseId, lessees } = await seedCase();
    await report(lessees['lessee1@example.com'], caseId, (tx) => reportRepairByLessee(tx, { report: parsed({ description: '機密的報修內容' }), photos: [] }));
    const notices = await inA((tx) => tx.query<{ kind: string; title: string; body: string; link_path: string; org_id: string }>(`SELECT kind, title, body, link_path, org_id FROM org.notifications`));
    expect(notices.rows).toHaveLength(1);
    expect(notices.rows[0]).toMatchObject({ kind: 'repair.reported', org_id: kit.orgA, link_path: `/cases/${caseId}` });
    expect(JSON.stringify(notices.rows)).not.toContain('機密的報修內容');
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.notification_emails`))).rows).toEqual([]);
    // 別的組織沒有通知
    expect((await withTx({ kind: 'org', orgId: kit.orgB }, (tx) => tx.query(`SELECT 1 FROM org.notifications`))).rows).toEqual([]);
  });

  it('任何案件變體、任何委託範圍下都能報修：代管案件的委託事實還沒載入，承租人仍能報修', async () => {
    const { caseId, lessees } = await seedCase({ businessType: 'managed' });
    const result = await report(lessees['lessee1@example.com'], caseId, (tx) => reportRepairByLessee(tx, { report: parsed({ description: '報修' }), photos: [] }));
    expect(result.ok).toBe(true);
  });

  it('被拒絕：不是成員、出租人本人、案件還沒生效或已結案、成員資格過期', async () => {
    const { caseId, lessees } = await seedCase();
    const stranger = newUlid();
    await inA((tx) => tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'stranger@example.com', '外人')`, [stranger]));
    const attempt = (partyId: string, id: string) => report(partyId, id, (tx) => reportRepairByLessee(tx, { report: parsed({ description: 'x' }), photos: [] }));
    await expect(attempt(stranger, caseId)).rejects.toBeInstanceOf(Forbidden);
    await expect(attempt(TEST_PARTY_ID, caseId)).rejects.toBeInstanceOf(Forbidden);
    for (const state of ['draft', 'closed']) {
      const other = await seedCase({ state, lessees: ['s@example.com'] });
      await expect(attempt(other.lessees['s@example.com'], other.caseId), state).rejects.toBeInstanceOf(Forbidden);
    }
    await inA((tx) => tx.query(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE party_id = $1`, [lessees['lessee1@example.com']]));
    await expect(attempt(lessees['lessee1@example.com'], caseId)).rejects.toBeInstanceOf(Forbidden);
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toEqual([]);
    expect(await auditActions()).toEqual([]);
  });

  it('別案件的 ID：承租人只能寫進自己是成員的案件', async () => {
    const mine = await seedCase({ lessees: ['mine@example.com'] });
    const theirs = await seedCase({ lessees: ['theirs@example.com'] });
    await expect(
      report(mine.lessees['mine@example.com'], theirs.caseId, (tx) => reportRepairByLessee(tx, { report: parsed({ description: 'x' }), photos: [] })),
    ).rejects.toBeInstanceOf(Forbidden);
  });
});

describe('承租人的讀取', () => {
  async function seedReports() {
    const { caseId, lessees, unitId } = await seedCase({ lessees: ['a@example.com', 'b@example.com'], withUnit: true });
    const id = newUlid();
    await report(lessees['a@example.com'], caseId, (tx) => reportRepairByLessee(tx, { id, report: parsed({ description: 'A 的報修' }), photos: [photo(kit.orgA, id)] }));
    return { caseId, lessees, unitId, id };
  }

  it('同一個案件的承租人與共同承租人都看得到彼此的報修，也看得到已轉知屋主的紀錄', async () => {
    const { caseId, lessees, id, unitId } = await seedReports();
    await inA((tx) =>
      tx.query(
        `INSERT INTO org.repair_records (id, org_id, case_id, record_kind, rental_unit_id, reporter_party_id, reporter_relation, description, lessor_notified_on, created_by_party_id)
         VALUES ($1, $2, $3, 'forwarded_to_owner', $5, $4, 'host', '已轉知', '2026-11-20', $4)`,
        [newUlid(), kit.orgA, caseId, TEST_PARTY_ID, unitId],
      ),
    );
    for (const email of ['a@example.com', 'b@example.com']) {
      const list = await read(lessees[email], caseId, (tx) => listRepairsForLessee(tx));
      expect(list.map((v) => v.record.kind).sort()).toEqual(['forwarded_to_owner', 'repair']);
      expect(list.find((v) => v.record.id === id)?.photos).toHaveLength(1);
    }
  });

  it('內部備註讀不到：view 的 internalNotes 是 null，資料庫的政策也擋下', async () => {
    const { caseId, lessees, id } = await seedReports();
    await inA((tx) =>
      tx.query(`INSERT INTO org.repair_internal_notes (id, org_id, case_id, record_id, author_party_id, body) VALUES ($1, $2, $3, $4, $5, '廠商報價很貴')`, [newUlid(), kit.orgA, caseId, id, TEST_PARTY_ID]),
    );
    const view = await read(lessees['a@example.com'], caseId, (tx) => getRepairForLessee(tx, id));
    expect(view?.internalNotes).toBeNull();
    expect(JSON.stringify(view)).not.toContain('廠商報價很貴');
    // 政策：承租人的 party 脈絡讀不到，出租人讀得到
    expect((await withTx({ kind: 'party', partyId: lessees['a@example.com'] }, (tx) => tx.query(`SELECT 1 FROM org.repair_internal_notes`))).rows).toEqual([]);
    expect((await withTx({ kind: 'party', partyId: TEST_PARTY_ID }, (tx) => tx.query(`SELECT 1 FROM org.repair_internal_notes`))).rows).toHaveLength(1);
    // 就算在案件所在組織的脈絡內（withCaseMemberTx 第 3 步之後），承租人的方法也不查這張表
    const spy = await read(lessees['a@example.com'], caseId, async (tx) => {
      const calls: string[] = [];
      const wrapped = Object.assign(Object.create(tx), { query: (sql: string, params?: unknown[]) => (calls.push(sql), tx.query(sql, params)) }) as CaseMemberTx;
      await listRepairsForLessee(wrapped);
      await getRepairForLessee(wrapped, id);
      return calls;
    });
    expect(spy.some((sql) => sql.includes('repair_internal_notes'))).toBe(false);
  });

  it('只讀得到自己案件的紀錄：同組織的別的案件，用 tx.caseId 過濾掉', async () => {
    const mine = await seedCase({ lessees: ['mine@example.com'] });
    const theirs = await seedCase({ lessees: ['theirs@example.com'] });
    const theirId = newUlid();
    await report(theirs.lessees['theirs@example.com'], theirs.caseId, (tx) => reportRepairByLessee(tx, { id: theirId, report: parsed({ description: '別人的報修' }), photos: [photo(kit.orgA, theirId)] }));
    const outcome = await read(mine.lessees['mine@example.com'], mine.caseId, async (tx) => ({
      // 控制組：這個交易在案件所在組織的脈絡內，直接查表看得到兩個案件的列
      raw: (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.repair_records`)).rows[0].n,
      list: await listRepairsForLessee(tx),
      other: await getRepairForLessee(tx, theirId),
      otherPhoto: await findRepairPhotoFileForLessee(tx, theirId, newUlid()),
    }));
    expect(outcome.raw).toBe(1);
    expect(outcome.list).toEqual([]);
    expect(outcome.other).toBeNull();
    expect(outcome.otherPhoto).toBeNull();
  });

  it('照片：查得到自己案件的檔案紀錄（含 key 與 SHA-256，由 route 在交易外核對），別案件的照片查不到', async () => {
    const { caseId, lessees, id } = await seedReports();
    const photoId = (await inA((tx) => tx.query<{ id: string }>(`SELECT id FROM org.repair_photos WHERE record_id = $1`, [id]))).rows[0].id;
    const file = await read(lessees['b@example.com'], caseId, (tx) => findRepairPhotoFileForLessee(tx, id, photoId));
    expect(file).toMatchObject({ contentType: 'image/jpeg', fileName: 'a1.jpg' });
    expect(file?.objectKey).toBe(`org/${kit.orgA}/repair/${id}/photo-1.jpg`);
    expect(file?.sha256).toMatch(/^[0-9a-f]{64}$/);
    const other = await seedCase({ lessees: ['o@example.com'] });
    expect(await read(other.lessees['o@example.com'], other.caseId, (tx) => findRepairPhotoFileForLessee(tx, id, photoId))).toBeNull();
  });

  it('不是成員、出租人本人讀不到承租人端的方法', async () => {
    const { caseId } = await seedReports();
    const stranger = newUlid();
    await inA((tx) => tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'stranger2@example.com', '外人')`, [stranger]));
    await expect(read(stranger, caseId, (tx) => listRepairsForLessee(tx))).rejects.toBeInstanceOf(Forbidden);
    // 出租人通過 repair.read，但承租人端的方法要求承租人關係
    await expect(read(TEST_PARTY_ID, caseId, (tx) => listRepairsForLessee(tx))).rejects.toBeInstanceOf(Forbidden);
  });
});

describe('承租人沒有的能力', () => {
  it('承租人的 party 脈絡寫不進修繕的表，也改不到別人的紀錄', async () => {
    const { caseId, lessees } = await seedCase();
    const me = lessees['lessee1@example.com'];
    const created = await report(me, caseId, (tx) => reportRepairByLessee(tx, { report: parsed({ description: '報修' }), photos: [] }));
    const id = created.ok ? created.view.record.id : '';
    const asMe = <T,>(fn: (tx: import('@/lib/pg/with-tx').OrgTx) => Promise<T>) => withTx({ kind: 'party', partyId: me }, fn as never) as Promise<T>;
    expect((await asMe((tx) => tx.query(`UPDATE org.repair_records SET lessor_response = '偷改' WHERE id = $1 RETURNING id`, [id]))).rows).toEqual([]);
    await expect(
      asMe((tx) =>
        tx.query(`INSERT INTO org.repair_internal_notes (id, org_id, case_id, record_id, author_party_id, body) VALUES ($1, $2, $3, $4, $5, 'x')`, [newUlid(), kit.orgA, caseId, id, me]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(asMe((tx) => tx.query(`DELETE FROM org.repair_records WHERE id = $1`, [id]))).resolves.toMatchObject({ rows: [] });
  });

  it('createForwardRecord 在承租人報修的紀錄上，記下轉知，承租人讀得到', async () => {
    const { caseId, lessees } = await seedCase({ businessType: 'managed' });
    const me = lessees['lessee1@example.com'];
    const created = await report(me, caseId, (tx) => reportRepairByLessee(tx, { report: parsed({ description: '水管破裂' }), photos: [] }));
    const repairId = created.ok ? created.view.record.id : '';
    const forward = parseForwardInput({ description: '收到承租人報修，已轉知屋主', relatedRecordId: repairId, lessorNotifiedVia: 'phone' });
    if (!forward.ok) throw new Error(forward.error);
    const result = await inA((tx) => createForwardRecord(tx, { caseId, actorPartyId: TEST_PARTY_ID, forward: forward.value }));
    expect(result.ok).toBe(true);
    const list = await read(me, caseId, (tx) => listRepairsForLessee(tx));
    expect(list.map((v) => v.record.kind).sort()).toEqual(['forwarded_to_owner', 'repair']);
    expect(list.find((v) => v.record.kind === 'forwarded_to_owner')?.record).toMatchObject({ relatedRecordId: repairId, lessorNotifiedVia: 'phone', state: 'reported' });
    expect(await auditActions()).toEqual(['repair.create', 'repair.forward']);
  });
});
