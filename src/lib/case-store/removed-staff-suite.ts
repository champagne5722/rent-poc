import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GET as getList } from '@/app/api/cases/route';
import { GET as getOne } from '@/app/api/cases/[id]/route';
import { GET as getLedger } from '@/app/api/cases/[id]/ledger/route';
import { GET as getInspections } from '@/app/api/cases/[id]/inspections/route';
import { GET as getRepairs } from '@/app/api/cases/[id]/repairs/route';
import { GET as getTenantCases } from '@/app/api/tenant/cases/route';
import { DELETE as removeMemberRoute } from '@/app/api/org/members/[userId]/route';
import { withTx } from '../pg/database';
import { actAs, actAsContext, TEST_PARTY_ID, TEST_USER_ID } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { insertCaseMember } from './index';

// 組織成員被移出之後，靠在職身分才有的案件成員列不再讓他讀到案件（migration 0610）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 規則：出租人（自管租賃、轉租）、受託人、包租案件的承租人、簽章席位，都要當事人還是那個組織的成員才算數。
// 本人就是當事人的列（代管與包租的屋主、委託人、承租人）不受影響。
// 使用的測試檔必須自己 vi.mock('@/lib/current-request-context')，讓 route 讀到 actAs 的身分。

export interface RemovedStaffEnv {
  /** 每次呼叫回一組全新的組織（A 是案件所在的組織，B 是當事人的另一個組織）。withTx 的全域連線已指到測試資料庫，身分是 app_rw。 */
  freshOrgs(): Promise<{ orgA: string; orgB: string }>;
  /** 以 app_owner 身分執行，只用來準備帳號與成員資格。 */
  owner(sql: string, params?: unknown[]): Promise<void>;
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

    async function insertCase(orgId: string, kind: Kind, members: Array<{ partyId: string; relation: 'lessor' | 'lessee' | 'mandator' | 'mandatary' | 'owner' }>): Promise<string> {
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
      return caseId;
    }

    const asOrg = (orgId: string, who: Person) =>
      actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: who.userId, partyId: who.partyId, role: 'admin', requestId: 't' });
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
        // 包租：出租人是屋主，承租人是業者的簽署人（員工）
        master_lease: await insertCase(orgA, 'master_lease', [{ partyId: owner.partyId, relation: 'lessor' }, { partyId: staff.partyId, relation: 'lessee' }]),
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

      it('移除之後，案件範圍的每一張表用他的身分都讀不到任何一列', async () => {
        await removeFromOrgA(staff);
        const counts = await withTx({ kind: 'org', orgId: orgB, partyId: staff.partyId }, async (tx) => {
          const out: Record<string, number> = {};
          for (const table of ['cases', 'case_members', 'case_events', 'case_targets', 'contracts', 'deposit_ledgers', 'receivable_periods', 'inspection_records', 'repair_records', 'contract_mandate_items']) {
            out[table] = Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org.${table}`)).rows[0].n);
          }
          return out;
        });
        expect(counts).toEqual(Object.fromEntries(Object.keys(counts).map((t) => [t, 0])));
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

      it('屋主本人是當事人（代管與包租的出租人、委託人、轉租的屋主），照常讀得到', async () => {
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

    describe('帳務回應的入帳按鈕', () => {
      it('以案件成員身分（不是經手的組織）讀帳務時，canRecordPayment、canConfigure、canSetSocialHousing 都是 false', async () => {
        // 還在職的員工用另一個組織的身分讀：讀得到，但寫入只能從經手的組織做
        asOrg(orgB, staff);
        const res = await getLedger(get(), ctx(cases.sublease));
        expect(res.status).toBe(200);
        const data = ((await res.json()) as { data: Record<string, unknown> }).data;
        expect({ canRecordPayment: data.canRecordPayment, canConfigure: data.canConfigure, canSetSocialHousing: data.canSetSocialHousing }).toEqual({
          canRecordPayment: false,
          canConfigure: false,
          canSetSocialHousing: false,
        });
      });

      it('經手的組織自己讀時，寫入的角色照常是 true', async () => {
        actAs(orgA);
        const res = await getLedger(get(), ctx(cases.sublease));
        expect(((await res.json()) as { data: Record<string, unknown> }).data.canRecordPayment).toBe(true);
      });
    });
  });
}
