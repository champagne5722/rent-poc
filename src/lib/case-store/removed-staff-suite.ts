import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GET as getList } from '@/app/api/cases/route';
import { GET as getOne } from '@/app/api/cases/[id]/route';
import { GET as getLedger } from '@/app/api/cases/[id]/ledger/route';
import { GET as getInspections } from '@/app/api/cases/[id]/inspections/route';
import { GET as getRepairs } from '@/app/api/cases/[id]/repairs/route';
import { GET as getTenantCases } from '@/app/api/tenant/cases/route';
import { PATCH as replaceEmailRoute } from '@/app/api/cases/[id]/members/[memberId]/route';
import { DELETE as removeMemberRoute } from '@/app/api/org/members/[userId]/route';
import type { CaseMemberRelation } from '../cases';
import { withTx } from '../pg/test-tx';
import { actAs, actAsContext, TEST_PARTY_ID, TEST_USER_ID } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { handOver, type OwnerQuery } from './case-custodies-suite';
import { insertCaseMember, listCurrentPartyRelations, withCaseMemberTx } from './index';

// 組織成員被移出之後，靠在職身分才有的案件成員列不再讓他讀到案件（migration 0610）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 規則：出租人（自管租賃、轉租）、受託人、包租案件的承租人、簽章席位，都要當事人還是那個組織的成員才算數。
// 沒有來源申請的包租案件，出租人分不出是屋主還是業者的人，也照這一種。
// 本人就是當事人的列（代管的屋主、來自申請的包租案件的屋主、委託人、承租人）不受影響。
// 轉租案件的屋主是本人；只有查得出就是「沒有來源申請的包租案件」記的那一位出租人時，才照員工關係。
// 靠哪個組織在寫入當下就記住：席位記的是派他的組織，執業主體之後改歸屬不影響。
// 使用的測試檔必須自己 vi.mock('@/lib/current-request-context')，讓 route 讀到 actAs 的身分。

export interface RemovedStaffEnv {
  /** 每次呼叫回一組全新的組織（A 是案件所在的組織，B 是當事人的另一個組織）。withTx 的全域連線已指到測試資料庫，身分是 app_rw。 */
  freshOrgs(): Promise<{ orgA: string; orgB: string }>;
  /** 以 app_owner 身分執行，只用來準備帳號、成員資格與登錄資料，以及讀 app_rw 讀不到的表。 */
  owner<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** 把案件標成來自已接受的申請（見 test-harness 的 markCaseSourcedOn）。 */
  markSourced(caseId: string): Promise<void>;
  /** 以 app_owner 的身分在一個交易內執行（經手紀錄的限制在提交時檢查）。只用來寫測試的換手。 */
  ownerTx<T>(fn: (query: OwnerQuery) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function describeRemovedStaff(label: string, open: () => Promise<RemovedStaffEnv>): void {
  describe(label, () => {
    let env: RemovedStaffEnv;
    let orgA: string;
    let orgB: string;
    beforeAll(async () => {
      env = await open();
    }, 120_000);
    afterAll(() => env?.close());

    const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
    const get = () => new NextRequest('http://localhost/api/cases');
    const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
    const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
    const NOW = new Date();

    interface Person {
      userId: string;
      partyId: string;
    }

    async function person(name: string): Promise<Person> {
      const p = { userId: newUlid(), partyId: newUlid() };
      await env.owner('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [p.partyId, `${p.partyId.toLowerCase()}@example.com`, name]);
      await env.owner('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [p.userId, p.partyId]);
      return p;
    }

    async function join(orgId: string, who: Person, role: 'admin' | 'staff' = 'staff'): Promise<void> {
      await env.owner('INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)', [newUlid(), orgId, who.userId, role]);
    }

    type Kind = 'lease_self' | 'lease_managed' | 'sublease' | 'master_lease' | 'management';

    async function insertCase(orgId: string, kind: Kind, members: Array<{ partyId: string; relation: Exclude<CaseMemberRelation, 'practitioner' | 'broker'> }>, opts: { sourced?: boolean } = {}): Promise<string> {
      const caseId = newUlid();
      const caseKind = kind === 'lease_self' || kind === 'lease_managed' ? 'lease' : kind;
      const businessType = kind === 'lease_self' ? 'self_managed' : kind === 'lease_managed' ? 'managed' : null;
      await withTx({ kind: 'org', orgId }, async (tx) => {
        await tx.query(
          `INSERT INTO org.cases (id, org_id, state, business_type, title, term_start, term_end, monthly_rent, case_kind)
           VALUES ($1, $2, 'active', $3, $4, '2026-01-01', '2026-12-31', 20000, $5)`,
          [caseId, orgId, businessType, `${kind} 案件`, caseKind],
        );
        for (const member of members) await insertCaseMember(tx, caseId, member, NOW);
      });
      if (opts.sourced) await env.markSourced(caseId);
      return caseId;
    }

    /** 簽章席位：直接寫成員列的席位欄（和指派的寫法相同）。任職編號沒有外鍵，給一個新的。 */
    async function seat(orgId: string, caseId: string, who: Person, relation: 'practitioner' | 'broker', entityId: string | null): Promise<void> {
      await withTx({ kind: 'org', orgId }, (tx) =>
        entityId === null
          ? tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), orgId, caseId, who.partyId, relation])
          : tx.query(
              `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
              [newUlid(), orgId, caseId, who.partyId, relation, `test.${relation}.${newUlid().slice(-6)}`, entityId, newUlid()],
            ),
      );
    }

    /** 登錄一個執業主體在指定的組織下。回執業主體編號。 */
    async function entityOf(orgId: string): Promise<string> {
      const id = newUlid();
      const taxId = String(Math.floor(10000000 + Math.random() * 89999999));
      await env.owner(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, $2, '測試公司', 'company', $3)`, [id, taxId, orgId]);
      return id;
    }

    async function newOrg(name: string): Promise<string> {
      const id = newUlid();
      await env.owner('INSERT INTO control.orgs (id, name) VALUES ($1, $2)', [id, name]);
      return id;
    }

    /** 執業主體改歸屬（審核台把統編判給認領方時，資料庫做的就是這一句）。 */
    const moveEntity = (entityId: string, toOrg: string) => env.owner('UPDATE registry.practice_entities SET org_id = $2 WHERE id = $1', [entityId, toOrg]);

    const leave = (orgId: string, who: Person) => env.owner('DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [orgId, who.userId]);

    const asOrg = (orgId: string, who: Person) =>
      actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: who.userId, partyId: who.partyId, role: 'admin', requestId: 't' }, { member: false });
    const asParty = (who: Person) => actAsContext({ kind: 'party', userId: who.userId, partyId: who.partyId, requestId: 't' });

    async function listedIds(): Promise<string[]> {
      const res = await getList(get());
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: Array<{ id: string }> }).data.map((r) => r.id).sort();
    }

    async function removeFromOrgA(target: Person): Promise<void> {
      actAs(orgA);
      const res = await removeMemberRoute(new NextRequest('http://localhost/api/org/members/x', { method: 'DELETE' }), { params: Promise.resolve({ userId: target.userId }) });
      expect(res.status).toBe(200);
    }

    let staff: Person;
    let owner: Person;
    let tenant: Person;
    let cases: Record<Kind, string>;

    beforeEach(async () => {
      ({ orgA, orgB } = await env.freshOrgs());
      // actAs(orgA) 的固定帳號是 A 組織的管理員；移除成員要留下至少一位管理員
      await env.owner(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
      await env.owner('INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [TEST_USER_ID, TEST_PARTY_ID]);
      await env.owner(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin') ON CONFLICT (org_id, user_id) DO NOTHING`, [newUlid(), orgA, TEST_USER_ID]);
      staff = await person('員工');
      owner = await person('屋主');
      tenant = await person('承租人');
      await join(orgA, staff);
      await join(orgB, staff, 'admin');
      await join(orgB, owner, 'admin');
      cases = {
        // 自管租賃與轉租：出租人是建約的員工
        lease_self: await insertCase(orgA, 'lease_self', [{ partyId: staff.partyId, relation: 'lessor' }, { partyId: tenant.partyId, relation: 'lessee' }]),
        sublease: await insertCase(orgA, 'sublease', [{ partyId: staff.partyId, relation: 'lessor' }, { partyId: owner.partyId, relation: 'owner' }, { partyId: tenant.partyId, relation: 'lessee' }]),
        // 代管租賃：出租人是屋主，建約的員工是受託人
        lease_managed: await insertCase(orgA, 'lease_managed', [{ partyId: owner.partyId, relation: 'lessor' }, { partyId: staff.partyId, relation: 'mandatary' }, { partyId: tenant.partyId, relation: 'lessee' }]),
        // 包租（來自申請）：出租人是屋主，承租人是業者的簽署人（員工）
        master_lease: await insertCase(orgA, 'master_lease', [{ partyId: owner.partyId, relation: 'lessor' }, { partyId: staff.partyId, relation: 'lessee' }], { sourced: true }),
        // 委託管理：委託人是屋主，受託人是員工
        management: await insertCase(orgA, 'management', [{ partyId: owner.partyId, relation: 'mandator' }, { partyId: staff.partyId, relation: 'mandatary' }]),
      };
    });

    const ALL: Kind[] = ['lease_self', 'lease_managed', 'sublease', 'master_lease', 'management'];
    const LEASE_FAMILY: Kind[] = ['lease_self', 'lease_managed', 'sublease', 'master_lease'];

    describe('被移出組織的人，用別的組織身分讀原組織的案件', () => {
      it('移除之後案件清單是空的，案件、帳務、點交、修繕的回應都和案件不存在相同', async () => {
        await removeFromOrgA(staff);
        asOrg(orgB, staff);
        expect(await listedIds()).toEqual([]);
        for (const kind of ALL) {
          expect(await snap(await getOne(get(), ctx(cases[kind]))), `案件 ${kind}`).toEqual(NOT_FOUND);
        }
        for (const kind of LEASE_FAMILY) {
          expect(await snap(await getLedger(get(), ctx(cases[kind]))), `帳務 ${kind}`).toEqual(NOT_FOUND);
          expect(await snap(await getInspections(get(), ctx(cases[kind]))), `點交 ${kind}`).toEqual(NOT_FOUND);
          expect(await snap(await getRepairs(get(), ctx(cases[kind]))), `修繕 ${kind}`).toEqual(NOT_FOUND);
        }
      });

      it('移除之後也拿不到承租人身分（包租案件的承租人是業者的簽署人）', async () => {
        const before = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ ok: boolean }>('SELECT org.party_has_tenant_membership($1) AS ok', [staff.partyId])).rows[0].ok);
        expect(before).toBe(true);
        await removeFromOrgA(staff);
        const after = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ ok: boolean }>('SELECT org.party_has_tenant_membership($1) AS ok', [staff.partyId])).rows[0].ok);
        expect(after).toBe(false);
        asParty(staff);
        const res = await getTenantCases();
        expect(res.status).toBe(200);
        expect(((await res.json()) as { data: unknown[] }).data).toEqual([]);
      });

      // 表的清單從系統目錄讀：org 之下網站連線讀得到、有 org_id 的每一張表，之後新增的表也算進來
      it('移除之後，原組織的每一張表用他的身分都讀不到任何一列；移除之前讀得到', async () => {
        const tables = (
          await env.owner<{ name: string }>(
            `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'org' AND c.relkind IN ('r', 'p') AND has_table_privilege('app_rw', c.oid, 'SELECT')
                AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
              ORDER BY 1`,
          )
        ).map((r) => r.name);
        expect(tables.length).toBeGreaterThan(50);
        const rowsOfOrgA = () =>
          withTx({ kind: 'org', orgId: orgB, partyId: staff.partyId }, async (tx) => {
            const out: Record<string, number> = {};
            for (const table of tables) {
              const n = Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org."${table}" WHERE org_id = $1`, [orgA])).rows[0].n);
              if (n > 0) out[table] = n;
            }
            return out;
          });
        expect(Object.keys(await rowsOfOrgA())).toEqual(expect.arrayContaining(['case_members', 'cases']));
        await removeFromOrgA(staff);
        expect(await rowsOfOrgA()).toEqual({});
      });

      it('還沒被移除時，員工用別的組織身分仍讀得到自己經手的案件', async () => {
        asOrg(orgB, staff);
        expect(await listedIds()).toEqual(Object.values(cases).sort());
      });
    });

    describe('移除一位成員不影響其他人', () => {
      beforeEach(() => removeFromOrgA(staff));

      it('組織裡的其他人照常讀得到每一件案件', async () => {
        actAs(orgA);
        expect(await listedIds()).toEqual(Object.values(cases).sort());
        for (const kind of ALL) expect((await getOne(get(), ctx(cases[kind]))).status, kind).toBe(200);
        for (const kind of LEASE_FAMILY) expect((await getLedger(get(), ctx(cases[kind]))).status, kind).toBe(200);
      });

      it('成員列原樣留著：關係、期間都沒有被改，契約上印的人不變', async () => {
        const rows = await withTx({ kind: 'org', orgId: orgA }, async (tx) =>
          (await tx.query<{ case_id: string; relation: string; open: boolean }>(
            'SELECT case_id, relation, upper_inf(valid_period) AS open FROM org.case_members WHERE party_id = $1 ORDER BY case_id',
            [staff.partyId],
          )).rows,
        );
        expect(rows.map((r) => r.relation).sort()).toEqual(['lessee', 'lessor', 'lessor', 'mandatary', 'mandatary']);
        expect(rows.every((r) => r.open)).toBe(true);
      });

      it('屋主本人是當事人（代管租賃與來自申請的包租案件的出租人、委託人、轉租的屋主），照常讀得到', async () => {
        asOrg(orgB, owner);
        expect(await listedIds()).toEqual([cases.lease_managed, cases.sublease, cases.master_lease, cases.management].sort());
        expect((await getOne(get(), ctx(cases.lease_managed))).status).toBe(200);
        expect((await getLedger(get(), ctx(cases.lease_managed))).status).toBe(200);
      });

      it('承租人照常讀得到自己的案件', async () => {
        asParty(tenant);
        const res = await getTenantCases();
        expect(((await res.json()) as { data: Array<{ id: string }> }).data.map((r) => r.id).sort()).toEqual([cases.lease_self, cases.lease_managed, cases.sublease].sort());
      });

      it('被移除的人再被加回組織，就又讀得到', async () => {
        await join(orgA, staff);
        asOrg(orgB, staff);
        expect(await listedIds()).toEqual(Object.values(cases).sort());
      });
    });

    /** 用別的組織身分（B）看得到哪些案件。 */
    async function seenFromOrgB(who: Person): Promise<string[]> {
      asOrg(orgB, who);
      return listedIds();
    }

    /** 目前身分在這件案件有效的關係，分別從資料庫函式與成員表本身讀（成員表那一條是舊版程式的讀法）。 */
    async function relationsOf(who: Person, caseId: string, as: 'party' | 'orgB'): Promise<{ fn: string[]; table: string[] }> {
      return withTx(as === 'party' ? { kind: 'party', partyId: who.partyId } : { kind: 'org', orgId: orgB, partyId: who.partyId }, async (tx) => ({
        fn: [...(await listCurrentPartyRelations(tx as Parameters<typeof listCurrentPartyRelations>[0], caseId))].sort(),
        table: (await tx.query<{ relation: string }>('SELECT DISTINCT relation FROM org.case_members WHERE case_id = $1 AND party_id = $2 AND valid_period @> now() ORDER BY relation', [caseId, who.partyId])).rows.map((r) => r.relation),
      }));
    }

    describe('沒有來源申請的包租案件：出租人照員工關係處理', () => {
      let legacyStaff: string;
      let legacyOwner: string;
      beforeEach(async () => {
        // 舊資料：出租人記的是業者自己的人
        legacyStaff = await insertCase(orgA, 'master_lease', [{ partyId: staff.partyId, relation: 'lessor' }]);
        // 舊資料：出租人記的是組織以外的人，分不出是不是屋主
        legacyOwner = await insertCase(orgA, 'master_lease', [{ partyId: owner.partyId, relation: 'lessor' }]);
      });

      it('業者的人被記成出租人：還在組織時讀得到，離開之後讀不到', async () => {
        expect(await seenFromOrgB(staff)).toContain(legacyStaff);
        await removeFromOrgA(staff);
        expect(await seenFromOrgB(staff)).not.toContain(legacyStaff);
        asOrg(orgB, staff);
        expect(await snap(await getOne(get(), ctx(legacyStaff)))).toEqual(NOT_FOUND);
        expect(await snap(await getLedger(get(), ctx(legacyStaff)))).toEqual(NOT_FOUND);
      });

      it('出租人不是案件所在組織的成員時讀不到；來自申請的包租案件，屋主照常讀得到', async () => {
        expect(await seenFromOrgB(owner)).not.toContain(legacyOwner);
        asOrg(orgB, owner);
        expect(await snap(await getOne(get(), ctx(legacyOwner)))).toEqual(NOT_FOUND);
        expect(await seenFromOrgB(owner)).toContain(cases.master_lease);
      });

      const subleaseUnder = async (ownerPartyId: string, masterLeaseId: string): Promise<string> => {
        const id = await insertCase(orgA, 'sublease', [{ partyId: ownerPartyId, relation: 'owner' }]);
        await withTx({ kind: 'org', orgId: orgA }, (tx) => tx.query(`INSERT INTO org.case_links (org_id, case_id, kind, prerequisite_case_id) VALUES ($1, $2, 'sublet_under', $3)`, [orgA, id, masterLeaseId]));
        return id;
      };

      it('轉租案件的屋主是本人：所連的包租案件沒有來源申請也照常讀得到，另外列進待核對', async () => {
        // 舊包租案件的出租人記的是業者自己的人，轉租案件的屋主是另一個人，也不是業者的成員
        const underLegacy = await subleaseUnder(owner.partyId, legacyStaff);
        const underSourced = await subleaseUnder(owner.partyId, cases.master_lease);
        const seen = await seenFromOrgB(owner);
        expect(seen).toEqual(expect.arrayContaining([underLegacy, underSourced, cases.sublease]));
        asOrg(orgB, owner);
        expect((await getOne(get(), ctx(underLegacy))).status).toBe(200);
        const rows = await env.owner<{ case_id: string }>(`SELECT case_id FROM registry.case_member_basis_rows() WHERE reason = 'unsourced_master_lease_owner' AND org_id = $1 AND readable`, [orgA]);
        expect(rows.map((r) => r.case_id)).toEqual([underLegacy]);
      });

      it('轉租案件的屋主就是舊包租案件記的那一位出租人：照員工關係，還在組織時讀得到，離開之後讀不到', async () => {
        const same = await subleaseUnder(staff.partyId, legacyStaff);
        expect(await seenFromOrgB(staff)).toContain(same);
        await removeFromOrgA(staff);
        expect(await seenFromOrgB(staff)).not.toContain(same);
        asOrg(orgB, staff);
        expect(await snap(await getOne(get(), ctx(same)))).toEqual(NOT_FOUND);
        const rows = await env.owner<{ case_id: string }>(`SELECT case_id FROM registry.case_member_basis_rows() WHERE reason = 'legacy_lessor_as_owner' AND org_id = $1 AND NOT readable`, [orgA]);
        expect(rows.map((r) => r.case_id)).toEqual([same]);
      });

      it('這兩筆出租人列進待核對，來自申請的那一件不列', async () => {
        const rows = await env.owner<{ reason: string; case_id: string }>(`SELECT reason, case_id FROM registry.case_member_basis_rows() WHERE reason = 'unsourced_master_lease_lessor' AND org_id = $1`, [orgA]);
        expect(rows.map((r) => r.case_id).sort()).toEqual([legacyStaff, legacyOwner].sort());
      });
    });

    describe('更正承租人的聯絡方式：已經是成員的判斷只看有效的關係', () => {
      async function replaceTenantWith(caseId: string, who: Person): Promise<{ status: number; body: string }> {
        actAs(orgA);
        const { rows } = await withTx({ kind: 'org', orgId: orgA }, (tx) =>
          tx.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee' AND upper_inf(valid_period)`, [caseId]),
        );
        const memberId = rows[0].id;
        const res = await replaceEmailRoute(new NextRequest('http://localhost/api/x', { method: 'PATCH', body: JSON.stringify({ email: `${who.partyId.toLowerCase()}@example.com` }) }), {
          params: Promise.resolve({ id: caseId, memberId }),
        });
        return snap(res);
      }

      it('離開組織的員工留下的出租人列不算數：同一個人之後承租，更正成他的 Email 會成功，而且只有承租人的關係', async () => {
        await removeFromOrgA(staff);
        expect(await replaceTenantWith(cases.lease_self, staff)).toMatchObject({ status: 200 });
        expect(await relationsOf(staff, cases.lease_self, 'party')).toEqual({ fn: ['lessee'], table: ['lessee'] });
        // 原本的承租人不再是成員
        expect(await relationsOf(tenant, cases.lease_self, 'party')).toEqual({ fn: [], table: [] });
      });

      it('舊資料：同一個人留著同一種關係、還沒關閉但已經不算數的列，擋住更正時回明確的說明，成員列都不變', async () => {
        // 包租案件的承租人是業者的簽署人。staff 離開組織後，他那一列承租人原樣留著；另一位簽署人的列要更正成 staff 的 Email
        const colleague = await person('另一位簽署人');
        await join(orgA, colleague);
        const caseId = await insertCase(orgA, 'master_lease', [{ partyId: owner.partyId, relation: 'lessor' }, { partyId: staff.partyId, relation: 'lessee' }, { partyId: colleague.partyId, relation: 'lessee' }], { sourced: true });
        await removeFromOrgA(staff);
        const rowsOf = () =>
          withTx({ kind: 'org', orgId: orgA }, async (tx) => (await tx.query(`SELECT id, party_id, relation, valid_period::text AS period FROM org.case_members WHERE case_id = $1 ORDER BY id`, [caseId])).rows);
        const before = await rowsOf();
        const target = before.find((r) => r.party_id === colleague.partyId)!.id as string;
        actAs(orgA);
        const res = await snap(
          await replaceEmailRoute(new NextRequest('http://localhost/api/x', { method: 'PATCH', body: JSON.stringify({ email: `${staff.partyId.toLowerCase()}@example.com` }) }), { params: Promise.resolve({ id: caseId, memberId: target }) }),
        );
        expect(res).toEqual({
          status: 409,
          body: JSON.stringify({ error: '這個 email 的當事人在這件案件留有同一種關係、還沒關閉但已經不算數的舊紀錄，所以不能更正成這個 email。舊紀錄不會被改寫，請改用別的 email，或請平台協助核對', code: 'stale_same_relation' }),
        });
        expect(await rowsOf()).toEqual(before);
      });

      it('還在組織的員工、本人就是當事人的屋主：關係仍有效，照常擋下', async () => {
        const conflict = { status: 409, body: JSON.stringify({ error: '這個 email 已經是案件的有效成員' }) };
        expect(await replaceTenantWith(cases.lease_self, staff)).toEqual(conflict);
        expect(await replaceTenantWith(cases.sublease, owner)).toEqual(conflict);
      });
    });

    describe('同一個人在同一件案件有兩種關係', () => {
      let dual: Person;
      let caseId: string;
      beforeEach(async () => {
        // 屋主本人是代管租賃的出租人，同時在業者的組織任職，被記成同一件案件的受託人
        dual = await person('屋主兼員工');
        await join(orgA, dual);
        await join(orgB, dual, 'admin');
        caseId = await insertCase(orgA, 'lease_managed', [{ partyId: dual.partyId, relation: 'lessor' }, { partyId: dual.partyId, relation: 'mandatary' }, { partyId: tenant.partyId, relation: 'lessee' }]);
      });

      it('還在組織時兩種關係都算數', async () => {
        expect(await relationsOf(dual, caseId, 'party')).toEqual({ fn: ['lessor', 'mandatary'], table: ['lessor', 'mandatary'] });
      });

      it('離開組織之後只剩屋主那一種：資料庫函式與直接讀成員表得到的相同', async () => {
        await removeFromOrgA(dual);
        expect(await relationsOf(dual, caseId, 'party')).toEqual({ fn: ['lessor'], table: ['lessor'] });
        expect(await relationsOf(dual, caseId, 'orgB')).toEqual({ fn: ['lessor'], table: ['lessor'] });
      });

      it('離開組織之後，成員寫入的入口拿到的關係也只有屋主那一種；案件照常讀得到', async () => {
        await removeFromOrgA(dual);
        const relations = await withCaseMemberTx({ kind: 'party', userId: dual.userId, partyId: dual.partyId, requestId: 't' }, { caseId, action: 'case.read_summary' }, async (tx) => [...tx.relations]);
        expect(relations).toEqual(['lessor']);
        expect(await seenFromOrgB(dual)).toEqual([caseId]);
      });

      it('別人的列照常看得到：屋主仍看得到案件裡曾經記上的受託人', async () => {
        const other = await person('另一位員工');
        await join(orgA, other);
        await withTx({ kind: 'org', orgId: orgA }, (tx) => insertCaseMember(tx, caseId, { partyId: other.partyId, relation: 'mandatary' }, NOW));
        await removeFromOrgA(other);
        const seen = await withTx({ kind: 'party', partyId: dual.partyId }, async (tx) =>
          (await tx.query<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'mandatary'`, [caseId])).rows.map((r) => r.party_id),
        );
        expect(seen.sort()).toEqual([dual.partyId, other.partyId].sort());
      });
    });

    describe('簽章席位：看是哪個組織派的', () => {
      let signer: Person;
      let orgC: string;
      let entity: string;
      let caseId: string;
      beforeEach(async () => {
        signer = await person('簽章人員');
        await join(orgA, signer);
        await join(orgB, signer, 'admin');
        orgC = await newOrg('認領方');
        entity = await entityOf(orgA);
        caseId = await insertCase(orgA, 'lease_managed', [{ partyId: owner.partyId, relation: 'lessor' }, { partyId: tenant.partyId, relation: 'lessee' }]);
        await seat(orgA, caseId, signer, 'practitioner', entity);
      });

      it('還是原組織的成員時讀得到；離開原組織就讀不到', async () => {
        expect(await seenFromOrgB(signer)).toEqual([caseId]);
        await removeFromOrgA(signer);
        expect(await seenFromOrgB(signer)).toEqual([]);
      });

      it('執業主體改歸屬到別的組織之後，原組織的成員照常讀得到自己已經記上的席位', async () => {
        await moveEntity(entity, orgC);
        expect(await seenFromOrgB(signer)).toEqual([caseId]);
      });

      it('執業主體改歸屬之後離開原組織：讀不到；再加入新歸屬的組織也讀不到', async () => {
        await moveEntity(entity, orgC);
        await removeFromOrgA(signer);
        expect(await seenFromOrgB(signer)).toEqual([]);
        await join(orgC, signer);
        expect(await seenFromOrgB(signer)).toEqual([]);
      });

      it('沒有離開原組織、只加入新歸屬的組織，再離開新組織：都不影響舊席位', async () => {
        await moveEntity(entity, orgC);
        await join(orgC, signer);
        await leave(orgC, signer);
        expect(await seenFromOrgB(signer)).toEqual([caseId]);
      });

      it('改歸屬之後由新歸屬的組織派的席位，看新歸屬的組織', async () => {
        await moveEntity(entity, orgC);
        const later = await person('新組織的簽章人員');
        await join(orgB, later, 'admin');
        const laterCase = await insertCase(orgC, 'lease_managed', [{ partyId: owner.partyId, relation: 'lessor' }]);
        await seat(orgC, laterCase, later, 'practitioner', entity);
        expect(await seenFromOrgB(later)).toEqual([]);
        await join(orgC, later);
        expect(await seenFromOrgB(later)).toEqual([laterCase]);
        await leave(orgC, later);
        expect(await seenFromOrgB(later)).toEqual([]);
      });

      it('派的組織和執業主體所屬的組織不同時分不出依據：不算數，並列進待核對', async () => {
        await moveEntity(entity, orgC);
        const later = await person('依據對不起來');
        for (const org of [orgA, orgB, orgC]) await join(org, later, 'admin');
        const laterCase = await insertCase(orgA, 'lease_managed', [{ partyId: owner.partyId, relation: 'lessor' }]);
        await seat(orgA, laterCase, later, 'practitioner', entity);
        expect(await seenFromOrgB(later)).toEqual([]);
        const rows = await env.owner<{ n: string }>(`SELECT count(*) AS n FROM registry.case_member_basis_rows() WHERE reason = 'seat_without_basis' AND case_id = $1`, [laterCase]);
        expect(Number(rows[0].n)).toBe(1);
      });

      it('經紀人的席位看經紀業者：離開經紀業者就讀不到，和案件所在的組織無關', async () => {
        const brokerOrg = await newOrg('經紀業者');
        const brokerEntity = await entityOf(brokerOrg);
        const broker = await person('經紀人');
        await join(brokerOrg, broker);
        await join(orgB, broker, 'admin');
        await seat(orgA, caseId, broker, 'broker', brokerEntity);
        expect(await seenFromOrgB(broker)).toEqual([caseId]);
        await leave(brokerOrg, broker);
        expect(await seenFromOrgB(broker)).toEqual([]);
        // 加入案件所在的組織不會讓席位算數：席位靠的是經紀業者
        await join(orgA, broker);
        expect(await relationsOf(broker, caseId, 'orgB')).toEqual({ fn: [], table: [] });
      });

      it('查不到執業主體歸屬的席位、沒有席位欄的簽章關係：一律不算數，並列進待核對', async () => {
        const ghost = await person('查不到依據');
        await join(orgA, ghost);
        await join(orgB, ghost, 'admin');
        await seat(orgA, caseId, ghost, 'practitioner', newUlid());
        await seat(orgA, caseId, ghost, 'broker', null);
        expect(await seenFromOrgB(ghost)).toEqual([]);
        const rows = await env.owner<{ n: string }>(`SELECT count(*) AS n FROM registry.case_member_basis_rows() WHERE reason = 'seat_without_basis' AND case_id = $1`, [caseId]);
        expect(Number(rows[0].n)).toBe(2);
      });
    });

    describe('案件交給別的組織經手之後（ADR-0122）', () => {
      let handler: string;
      beforeEach(async () => {
        handler = await newOrg('接手的組織');
        for (const kind of ['lease_self', 'lease_managed', 'master_lease'] as const) {
          await env.ownerTx((query) => handOver(query, { orgId: orgA, caseId: cases[kind], to: handler }));
        }
      });

      it('本人就是當事人的照常讀得到；靠原組織在職身分的，還在原組織時照常、離開之後讀不到', async () => {
        expect(await seenFromOrgB(owner)).toEqual([cases.lease_managed, cases.sublease, cases.master_lease, cases.management].sort());
        expect(await seenFromOrgB(staff)).toEqual(Object.values(cases).sort());
        await removeFromOrgA(staff);
        expect(await seenFromOrgB(staff)).toEqual([]);
        expect(await seenFromOrgB(owner)).toEqual([cases.lease_managed, cases.sublease, cases.master_lease, cases.management].sort());
      });
    });

    describe('待核對清單的入口', () => {
      it('不是平台營運者時被拒絕', async () => {
        await expect(withTx({ kind: 'org', orgId: orgA, partyId: staff.partyId }, (tx) => tx.query('SELECT * FROM registry.case_member_basis_review()'))).rejects.toMatchObject({ code: '42501' });
      });

      it('代管租賃的出租人不是所連委託案件的委託人時列出來（這一種的讀取規則沒有改）', async () => {
        const rows = await env.owner<{ case_id: string }>(`SELECT case_id FROM registry.case_member_basis_rows() WHERE reason = 'managed_lessor_not_mandator' AND org_id = $1`, [orgA]);
        expect(rows.map((r) => r.case_id)).toEqual([cases.lease_managed]);
      });
    });
  });
}
