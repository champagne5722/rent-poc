import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getInspections } from '@/app/api/cases/[id]/inspections/route';
import { GET as getRepairs } from '@/app/api/cases/[id]/repairs/route';
import { GET as tenantGetInspections } from '@/app/api/tenant/cases/[id]/inspections/route';
import { GET as tenantGetRepairs } from '@/app/api/tenant/cases/[id]/repairs/route';
import type { CaseMemberRelation } from '../cases';
import { createMockMailer } from '../mailer/mock-mailer';
import { dispatchNotificationEmail, drainNotificationEmails } from '../notifications';
import { actAsContext } from '../pg/route-test-kit';
import { withTx } from '../pg/test-tx';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { getSubleaseNoticeForOwner } from '../sublease-owner-notice/owner-read';
import { queueSubleaseOwnerNotice, type QueueResult } from '../sublease-owner-notice/queue';
import { getSubleaseOwnerNoticeStatus } from '../sublease-owner-notice/reads';
import { onContractOutcomeForCase } from './contract-subscription';
import { insertCaseMember } from './index';
import { ATTACH_CONTRACT_SQL } from './link-sql';
import { CASE_PARTY_NAME_SQL } from './party-name-sql';
import type { RemovedStaffEnv } from './removed-staff-suite';

// 把姓名給人的地方，拿到的人「現在」還有沒有資格（#1783）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 一、不是案件成員的工作人員（處理修繕、補充點交、代記確認、記催告的人）：帳號名稱只給主辦組織自己與本人，其他人看到「沒有權限看姓名」。
// 二、轉租通知的內文有次承租人的姓名與通訊地址：收件人的屋主關係要現在還算數（org.case_member_live，migration 0610）。
//     選收件人、寫入、寄出之前三處都看；沒有合格的收件人時，合約照樣完成。
// 使用的測試檔必須自己 vi.mock('@/lib/current-request-context')，讓 route 讀到 actAsContext 的身分。

const HIDDEN = '沒有權限看姓名';
const SUBTENANT = { name: '次承租人李小姐', address: '新北市板橋區文化路一段 100 號' };

export function describeNameRecipients(label: string, open: () => Promise<RemovedStaffEnv>): void {
  describe(label, () => {
    let env: RemovedStaffEnv;
    let orgA: string;
    let orgB: string;
    beforeAll(async () => {
      env = await open();
    }, 120_000);
    afterAll(() => env?.close());

    interface Person {
      userId: string;
      partyId: string;
      email: string;
      account: string;
    }

    async function person(orgId?: string): Promise<Person> {
      const partyId = newUlid();
      const p = { userId: newUlid(), partyId, email: `${partyId.toLowerCase()}@example.com`, account: `帳號${partyId.slice(-8)}` };
      await env.owner('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [p.partyId, p.email, p.account]);
      await env.owner('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [p.userId, p.partyId]);
      if (orgId) await env.owner(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'staff')`, [newUlid(), orgId, p.userId]);
      return p;
    }
    const leaveOrgA = (who: Person) => env.owner('DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [orgA, who.userId]);
    const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);

    type Kind = 'lease_managed' | 'sublease' | 'master_lease';
    async function insertCase(kind: Kind, members: Array<[Person, Exclude<CaseMemberRelation, 'practitioner' | 'broker'>]>, state = 'active'): Promise<string> {
      const id = newUlid();
      await inA(async (tx) => {
        await tx.query(
          `INSERT INTO org.cases (id, org_id, state, business_type, title, term_start, term_end, monthly_rent, case_kind)
           VALUES ($1, $2, $3, $4, '測試案件', '2026-01-01', '2026-12-31', 20000, $5)`,
          [id, orgA, state, kind === 'lease_managed' ? 'managed' : null, kind === 'lease_managed' ? 'lease' : kind],
        );
        for (const [who, relation] of members) await insertCaseMember(tx, id, { partyId: who.partyId, relation }, new Date());
      });
      return id;
    }

    beforeEach(async () => {
      ({ orgA, orgB } = await env.freshOrgs());
    });

    // ------------------------------------------------------------------------------------------------------------------

    describe('不是案件成員的工作人員', () => {
      let worker: Person;
      let landlord: Person;
      let tenant: Person;
      let coTenant: Person;
      let caseId: string;

      beforeEach(async () => {
        worker = await person(orgA);
        landlord = await person(orgB);
        tenant = await person();
        coTenant = await person();
        caseId = await insertCase('lease_managed', [[landlord, 'lessor'], [tenant, 'lessee'], [coTenant, 'co_lessee']]);
        const recordId = newUlid();
        // 工作人員做的每一種紀錄各一筆：處理修繕、催告、點交補充、代記承租人現場確認
        await inA(async (tx) => {
          await tx.query(`SELECT set_config('app.party_id', $1, true)`, [worker.partyId]);
          await tx.query(
            `INSERT INTO org.inspection_records (id, org_id, case_id, kind, inspected_on, equipment_rows, note, created_by_party_id) VALUES ($1, $2, $3, 'move_out', '2026-12-01', '[]'::jsonb, '', $4)`,
            [recordId, orgA, caseId, worker.partyId],
          );
          await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [recordId, worker.partyId]);
          await tx.query(
            `INSERT INTO org.inspection_demand_notices (id, org_id, case_id, record_id, noticed_on, deadline_on, method, content, recorded_by_party_id)
             SELECT $1, $2, $3, $4, d, d + 7, 'email', '請會同點交', $5 FROM (SELECT (now() AT TIME ZONE 'Asia/Taipei')::date AS d) x`,
            [newUlid(), orgA, caseId, recordId, worker.partyId],
          );
          await tx.query(
            `INSERT INTO org.inspection_supplements (id, org_id, case_id, record_id, author_party_id, author_side, stance, body) VALUES ($1, $2, $3, $4, $5, 'lessor_side', 'note', '補充說明')`,
            [newUlid(), orgA, caseId, recordId, worker.partyId],
          );
          await tx.query(
            `INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation, method, recorded_by_party_id) VALUES ($1, $2, $3, $4, $5, 'lessee', 'on_site', $6)`,
            [newUlid(), orgA, caseId, recordId, tenant.partyId, worker.partyId],
          );
          const repairId = newUlid();
          await tx.query(`INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id) VALUES ($1, $2, $3, $4, 'lessee', '漏水', $4)`, [repairId, orgA, caseId, tenant.partyId]);
          await tx.query(`UPDATE org.repair_records SET state = 'in_progress', started_at = now(), handler_party_id = $2 WHERE id = $1`, [repairId, worker.partyId]);
        });
      });

      const ctx = () => ({ params: Promise.resolve({ id: caseId }) });
      const get = () => new NextRequest('http://localhost/api/x');
      async function dataOf(res: Response): Promise<unknown> {
        expect(res.status).toBe(200);
        return ((await res.json()) as { data: unknown }).data;
      }
      /** 回應裡某個欄位的每一個值，不看在哪一層。 */
      function valuesOf(value: unknown, key: string): unknown[] {
        if (Array.isArray(value)) return value.flatMap((v) => valuesOf(v, key));
        if (value === null || typeof value !== 'object') return [];
        return Object.entries(value).flatMap(([k, v]) => (k === key ? [v] : valuesOf(v, key)));
      }

      it('承租人與共同承租人看修繕與點交：處理人與補充的作者是「沒有權限看姓名」', async () => {
        for (const who of [tenant, coTenant]) {
          actAsContext({ kind: 'party', userId: who.userId, partyId: who.partyId, requestId: 't' });
          const repairs = await dataOf(await tenantGetRepairs(get(), ctx()));
          const inspections = await dataOf(await tenantGetInspections(get(), ctx()));
          expect({ handler: valuesOf(repairs, 'handlerName'), author: valuesOf(inspections, 'authorName') }).toEqual({ handler: [HIDDEN], author: [HIDDEN] });
          expect(JSON.stringify([repairs, inspections])).not.toContain(worker.account);
        }
      });

      it('屋主所在的組織：四種紀錄都是「沒有權限看姓名」', async () => {
        actAsContext({ kind: 'org', orgId: orgB, hasPracticeEntity: false, userId: landlord.userId, partyId: landlord.partyId, role: 'staff', requestId: 't' }, { member: false });
        const repairs = await dataOf(await getRepairs(get(), ctx()));
        const inspections = await dataOf(await getInspections(get(), ctx()));
        expect(valuesOf(repairs, 'handlerName')).toEqual([HIDDEN]);
        expect(valuesOf(inspections, 'authorName')).toEqual([HIDDEN]);
        expect(new Set(valuesOf(inspections, 'recordedByName'))).toEqual(new Set([HIDDEN]));
        expect(JSON.stringify([repairs, inspections])).not.toContain(worker.account);
      });

      it('主辦組織照舊看到帳號名稱', async () => {
        actAsContext({ kind: 'org', orgId: orgA, hasPracticeEntity: false, userId: worker.userId, partyId: worker.partyId, role: 'staff', requestId: 't' }, { member: false });
        const repairs = await dataOf(await getRepairs(get(), ctx()));
        const inspections = await dataOf(await getInspections(get(), ctx()));
        expect(valuesOf(repairs, 'handlerName')).toEqual([worker.account]);
        expect(valuesOf(inspections, 'authorName')).toEqual([worker.account]);
        expect(new Set(valuesOf(inspections, 'recordedByName'))).toEqual(new Set([worker.account]));
      });

      it('中途切到主辦組織的交易（承租人端、接手的組織）看不到；本人看自己照舊是帳號名稱', async () => {
        // 第二個值是收款帳戶持有人用的函式（org.org_party_name）：看不到時是空字串
        const nameIn = async (reader: Person, from: string | null) =>
          withTx(from === null ? { kind: 'party', partyId: reader.partyId } : { kind: 'org', orgId: from, partyId: reader.partyId }, async (tx) => {
            await tx.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
            const { rows } = await tx.query<{ name: string; holder: string }>(`SELECT ${CASE_PARTY_NAME_SQL('$1::text', '$2::text')} AS name, org.org_party_name($2) AS holder`, [caseId, worker.partyId]);
            return [rows[0].name, rows[0].holder];
          });
        expect({ tenant: await nameIn(tenant, null), handler: await nameIn(landlord, orgB), self: await nameIn(worker, null) }).toEqual({
          tenant: [HIDDEN, ''],
          handler: [HIDDEN, ''],
          self: [worker.account, worker.account],
        });
      });
    });

    // ------------------------------------------------------------------------------------------------------------------

    describe('轉租通知的收件人', () => {
      let mailer: ReturnType<typeof createMockMailer>;
      beforeEach(() => {
        mailer = createMockMailer();
      });
      afterEach(() => {
        vi.restoreAllMocks();
      });

      interface Sublet {
        caseId: string;
        contractId: string;
      }
      /** 舊的包租案件（沒有來源申請）的出租人是 legacyLessor，轉租案件的屋主是 owner。轉租合約已簽完。 */
      async function sublet(owner: Person, legacyLessor: Person = owner, state = 'active'): Promise<Sublet> {
        const masterId = await insertCase('master_lease', [[legacyLessor, 'lessor']]);
        const caseId = await insertCase('sublease', [[owner, 'owner']], state);
        const contractId = newUlid();
        await inA(async (tx) => {
          await tx.query(`INSERT INTO org.case_links (org_id, case_id, kind, prerequisite_case_id) VALUES ($1, $2, 'sublet_under', $3)`, [orgA, caseId, masterId]);
          await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, contract_type, status, fields) VALUES ($1, $2, $3, 'sublease', 'completed', $4)`, [
            contractId,
            orgA,
            caseId,
            JSON.stringify({
              tenantName: SUBTENANT.name,
              tenantEmail: 'subtenant@example.com',
              startDate: '2026-02-01',
              endDate: '2027-01-31',
              rent: 20000,
              deposit: 40000,
              payDay: 5,
              propertyAddress: '臺北市大安區和平東路一段 1 號 3 樓',
              terms: { scope: 'whole', partyB: { mailingAddress: SUBTENANT.address } },
            }),
          ]);
          await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
        });
        return { caseId, contractId };
      }

      const queue = (s: Sublet) => inA((tx) => queueSubleaseOwnerNotice(tx, s.caseId, { origin: 'contract_completed' }));
      async function queued(s: Sublet): Promise<Extract<QueueResult, { kind: 'queued' }>> {
        const result = await queue(s);
        if (result.kind !== 'queued') throw new Error(`預期排入，實際是 ${result.kind}`);
        return result;
      }
      const rowsInA = <T,>(sql: string, params: unknown[] = []) => inA(async (tx) => (await tx.query<T>(sql, params)).rows);
      const outboxOf = async (id: string) => (await rowsInA<{ status: string }>('SELECT status FROM org.outbox WHERE id = $1', [id]))[0].status;
      const mailCount = async (s: Sublet) => (await rowsInA<{ n: number }>('SELECT count(*)::int AS n FROM org.notification_emails WHERE case_id = $1', [s.caseId]))[0].n;
      const dispatch = (outboxId: string) => dispatchNotificationEmail(orgA, outboxId, { mailer: () => mailer });

      it('選收件人：舊包租案件的出租人還在組織時排得進去，離開之後沒有收件人，也沒有留下信', async () => {
        const staff = await person(orgA);
        const [before, after] = [await sublet(staff), await sublet(staff)];
        expect((await queue(before)).kind).toBe('queued');
        await leaveOrgA(staff);
        expect((await queue(after)).kind).toBe('no_recipient');
        expect(await mailCount(after)).toBe(0);
        // 案件頁的狀態用同一個答案：沒有屋主可以寄，要走書面通知
        expect(await inA((tx) => getSubleaseOwnerNoticeStatus(tx, after.caseId))).toMatchObject({ hasOwner: false, ownerCanReceiveEmail: false, resendRecipient: null });
      });

      it('寫入：略過程式直接寫通知，離開組織的人在資料庫也被擋下', async () => {
        const [staff, owner] = [await person(orgA), await person(orgB)];
        const insert = async (s: Sublet, to: Person) =>
          inA(async (tx) => {
            const emailId = newUlid();
            await tx.query(`INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text, case_id) VALUES ($1, $2, 'sublease.owner_notice', $3, '業者', '轉租通知', '內文', $4)`, [emailId, orgA, to.email, s.caseId]);
            const { rows } = await tx.query<{ master: string }>(`SELECT org.case_prerequisite_id($1, $2, 'sublet_under') AS master`, [orgA, s.caseId]);
            await tx.query(
              `INSERT INTO org.sublease_owner_notices (id, org_id, case_id, master_case_id, contract_id, owner_party_id, recipient_email, subject, body_text, notification_email_id, origin)
               VALUES ($1, $2, $3, $4, $5, $6, $7, '轉租通知', '內文', $8, 'contract_completed')`,
              [newUlid(), orgA, s.caseId, rows[0].master, s.contractId, to.partyId, to.email, emailId],
            );
          });
        const s = await sublet(staff);
        await insert(s, staff);
        await leaveOrgA(staff);
        await expect(insert(s, staff)).rejects.toThrow('收件人必須是轉租案件現在有效的屋主');
        // 屋主是本人（和舊包租案件記的不是同一個人）：不是組織成員也照常
        await insert(await sublet(owner, staff), owner);
      });

      it('寄出之前：排入之後才離開組織，那封信不寄，重試與排程也不寄；案件頁寫明原因', async () => {
        const staff = await person(orgA);
        const s = await sublet(staff);
        const { outboxId } = await queued(s);
        await leaveOrgA(staff);
        expect(await dispatch(outboxId)).toEqual({ kind: 'skipped' });
        await drainNotificationEmails(orgA, 50, { mailer: () => mailer });
        expect(mailer.sent).toEqual([]);
        expect(await outboxOf(outboxId)).toBe('skipped');
        const status = await inA((tx) => getSubleaseOwnerNoticeStatus(tx, s.caseId));
        expect(status).toMatchObject({ notified: false, notices: [{ delivery: 'failed', failureReason: '收件人已不是這個案件的屋主', sentAt: null }] });
      });

      it('寄出之前：第一次寄送失敗、等重試時才離開組織，重試不寄', async () => {
        const staff = await person(orgA);
        const { outboxId } = await queued(await sublet(staff));
        mailer.failNext();
        expect((await dispatch(outboxId)).kind).toBe('failed');
        await leaveOrgA(staff);
        await dispatch(outboxId);
        expect(mailer.sent).toEqual([]);
      });

      it('寄出之前：排入之後屋主的成員列結束了，那封信也不寄', async () => {
        const owner = await person(orgB);
        const s = await sublet(owner, await person(orgA));
        const { outboxId } = await queued(s);
        await inA((tx) => tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now() + interval '1 microsecond', '[)') WHERE case_id = $1 AND relation = 'owner'`, [s.caseId]));
        // PGlite 的時鐘只到毫秒：緊接著的交易可能和上面同一毫秒，那時還沒到結束的時間。等時鐘走過去再寄
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(await dispatch(outboxId)).toEqual({ kind: 'skipped' });
        expect(mailer.sent).toEqual([]);
      });

      it('還有資格的照常寄出：仍在組織的舊出租人，與不是組織成員的真屋主', async () => {
        const [staff, owner] = [await person(orgA), await person(orgB)];
        for (const s of [await sublet(staff), await sublet(owner, staff)]) expect((await dispatch((await queued(s)).outboxId)).kind).toBe('sent');
        expect(mailer.sent.map((m) => m.to)).toEqual([staff.email, owner.email]);
        expect(mailer.sent.every((m) => m.text.includes(SUBTENANT.name))).toBe(true);
      });

      it('沒有合格的收件人時，合約照樣完成：案件生效，沒有信，業者收到「尚未通知屋主」，沒有錯誤被吞掉', async () => {
        const errors = vi.spyOn(console, 'error');
        const staff = await person(orgA);
        const s = await sublet(staff, staff, 'signing');
        await leaveOrgA(staff);
        await inA((tx) => onContractOutcomeForCase(tx, s.contractId, { type: 'completed' }));
        expect(await rowsInA('SELECT state FROM org.cases WHERE id = $1', [s.caseId])).toEqual([{ state: 'active' }]);
        expect(await rowsInA(`SELECT to_email FROM org.notification_emails WHERE kind = 'sublease.owner_notice'`)).toEqual([]);
        expect((await rowsInA<{ title: string }>(`SELECT title FROM org.notifications WHERE kind = 'sublease.owner_notified'`)).map((r) => r.title)).toEqual(['尚未通知屋主']);
        expect(errors.mock.calls.filter(([m]) => String(m).includes('[sublease-owner-notice]'))).toEqual([]);
      });

      it('屋主讀轉租四項：離開組織之後讀不到次承租人的姓名與地址', async () => {
        const staff = await person(orgA);
        await env.owner(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgB, staff.userId]);
        const s = await sublet(staff);
        expect((await dispatch((await queued(s)).outboxId)).kind).toBe('sent');
        const read = () => withTx({ kind: 'org', orgId: orgB, partyId: staff.partyId }, (tx) => getSubleaseNoticeForOwner(tx, s.caseId));
        expect(await read()).toMatchObject({ subtenantName: SUBTENANT.name, subtenantAddress: SUBTENANT.address });
        await leaveOrgA(staff);
        expect(await read()).toBeNull();
      });
    });
  });
}
