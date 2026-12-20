import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, MovableEnv } from '@/lib/movables/movable-test-env';
import { newUlid } from '@/lib/pg/ulid';

// 報修通知屋主的定義者函式 registry.notify_repair_to_owner（migration 0370，#1080）。安全相關：跨組織寫入。
// PGlite 與真實 PostgreSQL 共用這一份。案件、紀錄與成員以管理者連線直接寫入，觸發器與讀取政策照常生效。
// 誰處理修繕（屋主或業者）由 TypeScript 的 repairHandlerOf 判斷，這裡只驗函式核對的伺服器端事實：
// 案件是呼叫者組織的代管租賃案件、紀錄是這個案件已報修的修繕紀錄、收件人從案件的出租人成員推出。
// route 層的行為（誰處理、業者不能寫、稽核）在 src/app/api/cases/case-owner-repairs.route.test.ts。

interface Seeded {
  caseId: string;
  recordId: string;
  /** 案件的出租人（屋主），在屋主組織有帳號。 */
  ownerParty: string;
}

export function describeNotifyRepairToOwner(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    const host = () => env.practice;
    const inHost = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => env.ownerQuery<T>(sql, params, host().orgId);
    const call = (actor: Actor, caseId: string | null, recordId: string | null) =>
      env.as(actor, async (tx) => (await tx.query<{ outcome: string }>('SELECT outcome FROM registry.notify_repair_to_owner($1, $2)', [caseId, recordId])).rows);
    const notices = (orgId: string) =>
      env.ownerQuery<{ recipient_party_id: string | null; kind: string; title: string; body: string; link_path: string }>(
        `SELECT recipient_party_id, kind, title, body, link_path FROM org.notifications WHERE kind = 'repair.reported' ORDER BY id`,
        [],
        orgId,
      );
    const allNoticeCount = async () => (await notices(env.owner.orgId)).length + (await notices(host().orgId)).length + (await notices(env.stranger.orgId)).length;

    /** 業者組織的代管租賃案件，出租人是 ownerParty，一筆已報修的紀錄。 */
    async function seed(options: { businessType?: 'managed' | 'self_managed'; ownerParty?: string; state?: string; kind?: string } = {}): Promise<Seeded> {
      const caseId = newUlid();
      const recordId = newUlid();
      const ownerParty = options.ownerParty ?? env.owner.partyId;
      const reporter = newUlid();
      await inHost(`INSERT INTO org.cases (id, org_id, state, case_kind, business_type, title) VALUES ($1, $2, 'active', 'lease', $3, '代管案件')`, [caseId, host().orgId, options.businessType ?? 'managed']);
      await inHost(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), host().orgId, caseId, ownerParty]);
      await inHost(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '承租人')`, [reporter, `lessee-${reporter.toLowerCase()}@example.com`]);
      await inHost(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), host().orgId, caseId, reporter]);
      await inHost(
        `INSERT INTO org.repair_records (id, org_id, case_id, record_kind, reporter_party_id, reporter_relation, description, lessor_notified_on, created_by_party_id)
         VALUES ($1, $2, $3, $4, $5, $6, '水龍頭漏水', ${options.kind === 'forwarded_to_owner' ? `'2026-11-20'` : 'NULL'}, $5)`,
        [recordId, host().orgId, caseId, options.kind ?? 'repair', reporter, options.kind === 'forwarded_to_owner' ? 'host' : 'lessee'],
      );
      if (options.state && options.state !== 'reported') await inHost(`UPDATE org.repair_records SET state = $2, started_at = now() WHERE id = $1`, [recordId, options.state]);
      return { caseId, recordId, ownerParty };
    }

    it('已報修的紀錄：寫一則固定內容的通知進出租人所屬的組織，收件人是出租人本人，業者組織不寫', async () => {
      const s = await seed();
      expect(await call(host(), s.caseId, s.recordId)).toEqual([{ outcome: 'notified' }]);
      expect(await notices(env.owner.orgId)).toEqual([
        { recipient_party_id: s.ownerParty, kind: 'repair.reported', title: '有一筆新的報修', body: '承租人報修，請查看。', link_path: `/owner/cases/${s.caseId}?repair=${s.recordId}` },
      ]);
      expect((await notices(host().orgId)).filter((n) => n.link_path.includes(s.caseId))).toEqual([]);
    });

    it('同一筆紀錄只通知一次：再呼叫回 already_notified，不多寫', async () => {
      const s = await seed();
      expect(await call(host(), s.caseId, s.recordId)).toEqual([{ outcome: 'notified' }]);
      const before = await allNoticeCount();
      expect(await call(host(), s.caseId, s.recordId)).toEqual([{ outcome: 'already_notified' }]);
      expect(await allNoticeCount()).toBe(before);
    });

    it('別的組織帶業者組織的案件與紀錄 ID 呼叫：結果與不存在的 ID 逐位元相同，而且不寫通知', async () => {
      const s = await seed();
      const before = await allNoticeCount();
      const real = await call(env.stranger, s.caseId, s.recordId);
      const fake = await call(env.stranger, newUlid(), newUlid());
      expect(real).toEqual([{ outcome: 'not_found' }]);
      expect(JSON.stringify(real)).toBe(JSON.stringify(fake));
      // 案件在業者組織、紀錄 ID 亂寫，與兩個都亂寫的結果也相同
      expect(JSON.stringify(await call(env.stranger, s.caseId, newUlid()))).toBe(JSON.stringify(fake));
      // 屋主組織帶業者的案件 ID 也一樣：屋主不是案件主辦組織
      expect(JSON.stringify(await call(env.owner, s.caseId, s.recordId))).toBe(JSON.stringify(fake));
      expect(await allNoticeCount()).toBe(before);
    });

    it('紀錄不屬於這個案件、不是修繕紀錄、案件不是代管租賃案件：not_found，不寫通知', async () => {
      const a = await seed();
      const b = await seed();
      const forwarded = await seed({ kind: 'forwarded_to_owner' });
      const selfManaged = await seed({ businessType: 'self_managed' });
      const before = await allNoticeCount();
      expect(await call(host(), a.caseId, b.recordId)).toEqual([{ outcome: 'not_found' }]);
      expect(await call(host(), forwarded.caseId, forwarded.recordId)).toEqual([{ outcome: 'not_found' }]);
      expect(await call(host(), selfManaged.caseId, selfManaged.recordId)).toEqual([{ outcome: 'not_found' }]);
      expect(await allNoticeCount()).toBe(before);
    });

    it('紀錄的狀態不是已報修：not_reported，不寫通知', async () => {
      const s = await seed({ state: 'in_progress' });
      const before = await allNoticeCount();
      expect(await call(host(), s.caseId, s.recordId)).toEqual([{ outcome: 'not_reported' }]);
      expect(await allNoticeCount()).toBe(before);
    });

    it('出租人沒有任何組織成員資格：no_recipient，不寫通知', async () => {
      const lonely = newUlid();
      await inHost(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '沒有帳號的屋主')`, [lonely, `lonely-${lonely.toLowerCase()}@example.com`]);
      const s = await seed({ ownerParty: lonely });
      const before = await allNoticeCount();
      expect(await call(host(), s.caseId, s.recordId)).toEqual([{ outcome: 'no_recipient' }]);
      expect(await allNoticeCount()).toBe(before);
    });

    it('營運者脈絡與沒有組織的脈絡回 42501；參數空值回 22023', async () => {
      const s = await seed();
      const before = await allNoticeCount();
      // 營運者脈絡：app.operator_id 有值
      await expect(
        env.as(host(), async (tx) => {
          await tx.query(`SELECT set_config('app.operator_id', $1, true)`, [newUlid()]);
          return tx.query('SELECT outcome FROM registry.notify_repair_to_owner($1, $2)', [s.caseId, s.recordId]);
        }),
      ).rejects.toMatchObject({ code: '42501' });
      // 沒有組織脈絡（只有 party）
      await expect(
        env.withTx({ kind: 'party', partyId: env.owner.partyId }, (tx) => tx.query('SELECT outcome FROM registry.notify_repair_to_owner($1, $2)', [s.caseId, s.recordId])),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(call(host(), null, s.recordId)).rejects.toMatchObject({ code: '22023' });
      await expect(call(host(), s.caseId, null)).rejects.toMatchObject({ code: '22023' });
      expect(await allNoticeCount()).toBe(before);
    });

    describe('registry.on_behalf_employments（判斷業者能不能代操作用的任職事實）', () => {
      const employments = (actor: Actor, caseId: string | null, partyId?: string) =>
        env.withTx({ kind: 'org', orgId: actor.orgId, partyId: partyId ?? actor.partyId }, async (tx) =>
          (await tx.query<{ result: unknown }>('SELECT registry.on_behalf_employments($1) AS result', [caseId])).rows[0].result,
        );

      it('不是案件成員、別的組織、不存在的案件：一律空陣列，逐位元相同', async () => {
        const s = await seed();
        const lessee = (await inHost<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee'`, [s.caseId]))[0].party_id;
        const nonMember = await employments(host(), s.caseId); // 業者組織的人，但不是這個案件的成員
        const stranger = await employments(env.stranger, s.caseId);
        const missing = await employments(host(), newUlid(), lessee);
        expect(nonMember).toEqual([]);
        expect(JSON.stringify(stranger)).toBe(JSON.stringify(missing));
        expect(JSON.stringify(nonMember)).toBe(JSON.stringify(missing));
      });

      it('案件成員（承租人）讀到的欄位只有判定要用的，沒有姓名與證號', async () => {
        const s = await seed();
        const lessee = (await inHost<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee'`, [s.caseId]))[0].party_id;
        const rows = (await employments(host(), s.caseId, lessee)) as Array<Record<string, unknown>>;
        for (const row of rows) {
          expect(Object.keys(row).sort()).toEqual(['certificate_kind', 'ended_on', 'practitioner_state', 'started_on', 'state', 'valid_until']);
        }
      });

      it('營運者脈絡與沒有組織的脈絡回 42501；參數空值回 22023', async () => {
        const s = await seed();
        await expect(
          env.as(host(), async (tx) => {
            await tx.query(`SELECT set_config('app.operator_id', $1, true)`, [newUlid()]);
            return tx.query('SELECT registry.on_behalf_employments($1)', [s.caseId]);
          }),
        ).rejects.toMatchObject({ code: '42501' });
        await expect(env.withTx({ kind: 'party', partyId: env.owner.partyId }, (tx) => tx.query('SELECT registry.on_behalf_employments($1)', [s.caseId]))).rejects.toMatchObject({ code: '42501' });
        await expect(employments(host(), null)).rejects.toMatchObject({ code: '22023' });
      });
    });
  });
}
