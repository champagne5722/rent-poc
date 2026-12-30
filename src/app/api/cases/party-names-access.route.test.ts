import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseListRows } from '@/lib/case-list/db-rows';
import { readCaseDetail } from '@/lib/case-detail/load';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { addCaseMember, findOrCreateParty, insertCaseMember, replaceTenantMemberEmail } from '@/lib/case-store';
import { setMemberDisplayName } from '@/lib/case-store/repository';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { withTx } from '@/lib/pg/test-tx';
import { actAs, actAsContext, joinOrg, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getContractList } from '../contracts/route';
import { GET as getList } from './route';
import { GET as getOne } from './[id]/route';
import { GET as getInspections } from './[id]/inspections/route';
import { GET as getRepairs } from './[id]/repairs/route';
import { GET as tenantGetOne } from '../tenant/cases/[id]/route';
import { GET as tenantGetInspections } from '../tenant/cases/[id]/inspections/route';

// 誰看得到案件成員的姓名（#1783）：組織替成員填的姓名只給主辦組織。
// 別的組織與承租人端，只看得到自己是當事人、已經完成的合約上寫的姓名；其他情況顯示「沒有權限看姓名」。
// 詳情、列表、搜尋、點交與修繕用同一條規則。姓名取自哪裡（更正紀錄、兩種關係）也在這裡驗。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const HIDDEN = '沒有權限看姓名';
/** 主辦組織替成員填的姓名。每一個都不得出現在主辦組織以外。 */
const TYPED = { lessor: '主辦填的屋主', lessee: '主辦填的承租人', co_lessee: '主辦填的共同承租人' } as const;
/** 合約上寫的姓名。 */
const ON_CONTRACT = { landlordName: '合約上的屋主', landlordEmail: 'owner@example.com', tenantName: '合約上的承租人', tenantEmail: 'tenant@example.com' };
type Relation = keyof typeof TYPED;

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const get = () => new NextRequest('http://localhost/api/cases');

interface Seeded {
  caseId: string;
  party: Record<Relation, string>;
}

const insertContract = (caseId: string, status: string, fields: Record<string, string>, attach = true) =>
  withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
    const id = newUlid();
    await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, $4, $5)`, [id, kit.orgA, caseId, status, JSON.stringify(fields)]);
    if (attach) await tx.query(ATTACH_CONTRACT_SQL, [caseId, id]);
    return id;
  });

/**
 * 甲組織主辦的租賃案件：屋主在乙組織，另有承租人與共同承租人，三個人的姓名都由甲組織填過。
 * 預設是代管：出租人是屋主本人。自管的出租人是主辦組織自己的人，要還是它的成員才算數（migration 0610）。
 */
async function seedCase(contract: { status: string; fields?: Record<string, string> } | null, businessType: 'managed' | 'self_managed' = 'managed'): Promise<Seeded> {
  const caseId = newUlid();
  const party = {} as Record<Relation, string>;
  await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, state, business_type, title, term_start, term_end, monthly_rent, case_kind)
       VALUES ($1, $2, 'active', $3, '代管物件', '2026-01-01', '2026-12-31', 20000, 'lease')`,
      [caseId, kit.orgA, businessType],
    );
    for (const [relation, email] of [['lessor', 'owner@example.com'], ['lessee', 'tenant@example.com'], ['co_lessee', 'co@example.com']] as const) {
      party[relation] = await findOrCreateParty(tx, email);
      await addCaseMember(tx, caseId, { partyId: party[relation], relation, displayName: TYPED[relation] }, { now: new Date() });
    }
  });
  if (contract) await insertContract(caseId, contract.status, contract.fields ?? ON_CONTRACT);
  return { caseId, party };
}

const asOwnerOrg = (s: Seeded) => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: s.party.lessor, role: 'admin', requestId: 't' });
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
const expectNoTyped = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const name of Object.values(TYPED)) expect(text).not.toContain(name);
};
const body = async (res: Response) => {
  expect(res.status).toBe(200);
  return (await res.json()) as { data: never };
};

interface Views {
  api: Record<Relation, string>;
  page: Record<string, string>;
  facts: Record<string, string>;
  oldPage: Record<Relation, string>;
  list: string | null;
  row: { facts: Record<string, string>; keywords: string };
}

/** 屋主所在的組織在每一個讀案件的地方看到的姓名。任何一處都不得帶出主辦組織填的姓名。 */
async function viewsOfOwnerOrg(s: Seeded): Promise<Views> {
  asOwnerOrg(s);
  const reader = { kind: 'org' as const, orgId: kit.orgB, partyId: s.party.lessor };
  const api = await body(await getOne(get(), ctx(s.caseId)));
  const list = await body(await getList(new NextRequest('http://localhost/api/cases')));
  const oldPage = await loadCaseDetail(s.caseId);
  const page = await withTx(reader, (tx) => readCaseDetail(tx, { caseId: s.caseId, now: new Date() }));
  const rows = await withTx(reader, (tx) => loadCaseListRows(tx, new Date()));
  for (const value of [api, list, oldPage, page, rows]) expectNoTyped(value);
  if (oldPage.kind !== 'ok' || !page?.members) throw new Error('屋主讀不到案件');
  const byRelation = (members: readonly { relation: string; displayName: string }[]) => Object.fromEntries(members.map((m) => [m.relation, m.displayName])) as Record<Relation, string>;
  const facts = (items: readonly { label: string; value: string }[]) => Object.fromEntries(items.map((f) => [f.label, f.value]));
  return {
    api: byRelation((api.data as { members: { relation: string; displayName: string }[] }).members),
    page: Object.fromEntries(page.members.map((m) => [m.relationLabel, m.name])),
    facts: facts(page.facts),
    oldPage: byRelation(oldPage.members),
    list: (list.data as { lesseeNames: string | null }[])[0].lesseeNames,
    row: { facts: facts(rows[0].facts), keywords: rows[0].keywords },
  };
}

describe('屋主所在的組織（同案的出租人）看別人主辦的案件', () => {
  it('合約還沒完成：每個人的姓名都顯示沒有權限，不是空白，搜尋也找不到', async () => {
    const views = await viewsOfOwnerOrg(await seedCase({ status: 'awaiting_tenant' }));
    // 自己那一列是自己的帳號名稱，不是主辦組織替他填的
    expect(views.api).toEqual({ lessor: 'owner', lessee: HIDDEN, co_lessee: HIDDEN });
    expect(views.oldPage).toEqual(views.api);
    expect(views.page).toEqual({ 出租人: 'owner', 承租人: HIDDEN, 共同承租人: HIDDEN });
    expect(views.facts['承租人']).toBe(HIDDEN);
    expect(views.list).toBe(HIDDEN);
    expect(views.row.facts['承租人']).toBe(HIDDEN);
    expect(views.row.keywords).not.toContain(HIDDEN);
    expect(JSON.stringify(views)).not.toContain('合約上的');
  });

  it('自己是當事人的合約完成後：看到合約上寫的姓名；合約上沒有的人仍然顯示沒有權限', async () => {
    const views = await viewsOfOwnerOrg(await seedCase({ status: 'completed' }));
    // 自己那一列一律是自己的帳號名稱，合約完成後也一樣
    expect(views.api).toEqual({ lessor: 'owner', lessee: '合約上的承租人', co_lessee: HIDDEN });
    expect(views.oldPage).toEqual(views.api);
    expect(views.page).toEqual({ 出租人: 'owner', 承租人: '合約上的承租人', 共同承租人: HIDDEN });
    expect(views.facts['承租人']).toBe('合約上的承租人');
    expect(views.list).toBe(`合約上的承租人、${HIDDEN}`);
    expect(views.row.facts['承租人']).toBe('合約上的承租人');
    expect(views.row.keywords).toContain('合約上的承租人');
  });

  it('完成的合約不是自己簽的（甲方是別人）：看不到合約上的姓名', async () => {
    const views = await viewsOfOwnerOrg(await seedCase({ status: 'completed', fields: { ...ON_CONTRACT, landlordEmail: 'someone-else@example.com' } }));
    expect(views.api).toEqual({ lessor: 'owner', lessee: HIDDEN, co_lessee: HIDDEN });
    expect(JSON.stringify(views)).not.toContain('合約上的');
  });

  it('完成的租約另外留著指向自己的委託欄位：租約的兩方只有甲方與乙方，不算自己簽過', async () => {
    const stray = { ...ON_CONTRACT, landlordEmail: 'someone-else@example.com', mandatorName: '殘留的委託人', mandatorEmail: 'owner@example.com', mandataryName: '殘留的受託人', mandataryEmail: 'owner@example.com' };
    const views = await viewsOfOwnerOrg(await seedCase({ status: 'completed', fields: stray }));
    expect(views.api).toEqual({ lessor: 'owner', lessee: HIDDEN, co_lessee: HIDDEN });
    expect(views.list).toBe(HIDDEN);
    expect(JSON.stringify(views)).not.toMatch(/合約上的|殘留的/);
  });

  it('同案另一份完成的契約是別人簽的：只看得到自己簽的那一份上的姓名', async () => {
    const s = await seedCase({ status: 'completed', fields: { ...ON_CONTRACT, landlordEmail: 'someone-else@example.com' } });
    // 第二份：不掛成現行合約，乙方欄位寫著同一位承租人的另一個姓名，甲方才是讀的人
    await insertContract(s.caseId, 'completed', { ...ON_CONTRACT, tenantName: '自己簽的那份寫的承租人' }, false);
    const views = await viewsOfOwnerOrg(s);
    expect(views.api.lessee).toBe('自己簽的那份寫的承租人');
    expect(JSON.stringify(views)).not.toContain('合約上的承租人');
  });

  it('公司的簽署人、紙本簽署：讀的人是那份契約實際簽署的人，看得到對方在契約上的姓名', async () => {
    // 轉租契約：甲方是公司，Email 欄位是代表公司簽署的人；簽署方式是紙本
    const s = await seedCase(null);
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      const id = newUlid();
      await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, contract_type, status, signing_method, fields) VALUES ($1, $2, $3, 'sublease', 'completed', 'paper', $4)`, [
        id,
        kit.orgA,
        s.caseId,
        JSON.stringify({ landlordName: '北辰物業股份有限公司', landlordEmail: 'owner@example.com', tenantName: '合約上的承租人', tenantEmail: 'tenant@example.com', terms: { partyA: { signatoryName: '簽署人王先生', entityName: '北辰物業股份有限公司' } } }),
      ]);
    });
    const views = await viewsOfOwnerOrg(s);
    expect(views.api).toEqual({ lessor: 'owner', lessee: '合約上的承租人', co_lessee: HIDDEN });
  });

  it('簽完之後更正過承租人的 Email：仍然看得到合約上的承租人姓名，看不到主辦組織另外填的', async () => {
    const s = await seedCase({ status: 'completed' });
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee'`, [s.caseId]);
      expect(await replaceTenantMemberEmail(tx, s.caseId, rows[0].id, { email: 'tenant-new@example.com' })).toMatchObject({ ok: true });
    });
    const views = await viewsOfOwnerOrg(s);
    expect(views.api.lessee).toBe('合約上的承租人');
    expect(views.list).toContain('合約上的承租人');
  });

  it('點交與修繕：承租人的姓名照同一條規則', async () => {
    const s = await seedCase({ status: 'awaiting_tenant' });
    await seedInspectionAndRepair(s);
    const read = async () => {
      asOwnerOrg(s);
      const inspections = await body(await getInspections(get(), ctx(s.caseId)));
      const repairs = await body(await getRepairs(get(), ctx(s.caseId)));
      expectNoTyped([inspections, repairs]);
      return {
        confirmed: (inspections.data as { confirmations: { partyName: string; relation: string }[] }[])[0].confirmations.map((c) => [c.relation, c.partyName]),
        reporter: (repairs.data as { record: { reporterName: string } }[])[0].record.reporterName,
      };
    };
    expect(await read()).toEqual({ confirmed: [['lessee', HIDDEN], ['co_lessee', HIDDEN]], reporter: HIDDEN });
    await insertContract(s.caseId, 'completed', ON_CONTRACT);
    expect(await read()).toEqual({ confirmed: [['lessee', '合約上的承租人'], ['co_lessee', HIDDEN]], reporter: '合約上的承租人' });
  });
});

describe('承租人端', () => {
  it('看不到主辦組織替別人填的姓名：合約完成前後都一樣；沒有權限看的出租人顯示「沒有權限看姓名」，不是空清單', async () => {
    const s = await seedCase({ status: 'awaiting_tenant' });
    await seedInspectionAndRepair(s);
    const read = async (partyId: string) => {
      asTenant(partyId);
      const detail = await body(await tenantGetOne(get(), ctx(s.caseId)));
      const inspections = await body(await tenantGetInspections(get(), ctx(s.caseId)));
      expectNoTyped([detail, inspections]);
      return (detail.data as { lessorNames: string[] }).lessorNames;
    };
    expect(await read(s.party.lessee)).toEqual([HIDDEN]);
    await insertContract(s.caseId, 'completed', ON_CONTRACT);
    expect(await read(s.party.lessee)).toEqual(['合約上的屋主']);
    // 共同承租人不是合約欄位上的甲方或乙方
    expect(await read(s.party.co_lessee)).toEqual([HIDDEN]);
  });
});

describe('離開主辦組織的人（#1789 的成員資格規則）', () => {
  it('離開前代表主辦組織簽的合約，離開後不再算自己簽過的：同案另有承租身分時，看得到案件，看不到別人的姓名', async () => {
    const s = await seedCase({ status: 'completed' }, 'self_managed');
    await seedInspectionAndRepair(s);
    // 自管租賃的出租人是主辦組織的同事，同時也是這件案件的共同承租人
    await joinOrg(kit, kit.orgA, s.party.lessor);
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => insertCaseMember(tx, s.caseId, { partyId: s.party.lessor, relation: 'co_lessee' }, new Date()));
    const read = async () => {
      asTenant(s.party.lessor);
      const inspections = await body(await tenantGetInspections(get(), ctx(s.caseId)));
      expectNoTyped(inspections);
      return (inspections.data as { confirmations: { partyName: string; relation: string }[] }[])[0].confirmations.map((c) => [c.relation, c.partyName]);
    };
    expect(await read()).toEqual([['lessee', '合約上的承租人'], ['co_lessee', HIDDEN]]);
    await kit.asOwner((db) => db.query(`DELETE FROM control.org_memberships m USING control.users u WHERE u.id = m.user_id AND m.org_id = $1 AND u.party_id = $2`, [kit.orgA, s.party.lessor]));
    expect(await read()).toEqual([['lessee', HIDDEN], ['co_lessee', HIDDEN]]);
  });
});

describe('合約資料與即時預覽：同一位非主辦成員讀得到案件，讀不到任何一個合約入口', () => {
  // 掃目錄，不逐支列：之後新增的合約讀取入口會自動納入
  const ROOT = path.join(process.cwd(), 'src/app/api/contracts/[id]');
  const files = (fs.readdirSync(ROOT, { recursive: true }) as string[]).filter((f) => path.basename(f) === 'route.ts').map((f) => f.split(path.sep).join('/')).sort();
  type Get = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
  const entries: [string, Get][] = [];
  beforeAll(async () => {
    for (const file of files) {
      const route = (await import(/* @vite-ignore */ path.join(ROOT, file))) as { GET?: Get };
      if (route.GET) entries.push([file, route.GET]);
    }
  });
  const read = async (handler: Get, id: string) => {
    const res = await handler(new NextRequest('http://localhost/api/contracts/x'), { params: Promise.resolve({ id, consentId: newUlid() }) });
    return { status: res.status, type: res.headers.get('Content-Type'), text: await res.text() };
  };

  it.each(['draft', 'awaiting_tenant', 'completed'])('合約是 %s', async (status) => {
    expect(entries.map(([file]) => file)).toEqual(expect.arrayContaining(['route.ts', 'pdf/route.ts', 'signed-pdf/route.ts', 'files/route.ts']));
    const s = await seedCase(null);
    const contractId = await insertContract(s.caseId, status, ON_CONTRACT);

    // 對照：主辦組織讀得到，所以下面的 404 是擋下，不是資料不存在
    actAs(kit.orgA);
    const byFile = Object.fromEntries(entries);
    const own = await read(byFile['route.ts'], contractId);
    expect(own.status).toBe(200);
    expect(own.text).toContain(ON_CONTRACT.tenantName);
    expect(await read(byFile['pdf/route.ts'], contractId)).toMatchObject({ status: 200, type: 'application/pdf' });

    // 合約列表也不列出別的組織主辦的合約
    asOwnerOrg(s);
    expect((await body(await getContractList())).data).toEqual([]);

    const readers: [string, () => void][] = [
      ['別的組織的出租人', () => asOwnerOrg(s)],
      ['承租人', () => asTenant(s.party.lessee)],
      ['共同承租人', () => asTenant(s.party.co_lessee)],
    ];
    for (const [who, act] of readers) {
      act();
      // 他是這件案件的成員，案件讀得到
      expect((await (who === '別的組織的出租人' ? getOne : tenantGetOne)(get(), ctx(s.caseId))).status, who).toBe(200);
      for (const [file, handler] of entries) {
        const res = await read(handler, contractId);
        expect([401, 403, 404], `${who} ${file} 回了 ${res.status}`).toContain(res.status);
        expect(res.text, `${who} ${file}`).not.toMatch(/合約上的|主辦填的|@example\.com/);
      }
    }
  });
});

describe('主辦組織', () => {
  const hostNames = async (caseId: string) => {
    actAs(kit.orgA);
    const { data } = await body(await getOne(get(), ctx(caseId)));
    return (data as { members: { relation: string; displayName: string; validUntil: string | null }[] }).members.filter((m) => m.validUntil === null).map((m) => [m.relation, m.displayName]);
  };

  it('看到的是自己填的姓名，合約完成前後都一樣', async () => {
    const s = await seedCase({ status: 'awaiting_tenant' });
    const typed = [['lessor', TYPED.lessor], ['lessee', TYPED.lessee], ['co_lessee', TYPED.co_lessee]];
    expect(await hostNames(s.caseId)).toEqual(typed);
    await insertContract(s.caseId, 'completed', ON_CONTRACT);
    expect(await hostNames(s.caseId)).toEqual(typed);
  });

  it('同一個人同時是承租人與共同承租人：各自顯示那一段關係填的姓名，後來加的不蓋過先前的', async () => {
    const caseId = newUlid();
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      await tx.query(`INSERT INTO org.cases (id, org_id, state, business_type, title, case_kind) VALUES ($1, $2, 'active', 'self_managed', '兩種關係', 'lease')`, [caseId, kit.orgA]);
      const partyId = await findOrCreateParty(tx, 'both@example.com');
      await addCaseMember(tx, caseId, { partyId, relation: 'lessee', displayName: '承租人的姓名' });
      await addCaseMember(tx, caseId, { partyId, relation: 'co_lessee', displayName: '共同承租人的姓名' });
    });
    expect(await hostNames(caseId)).toEqual([['lessee', '承租人的姓名'], ['co_lessee', '共同承租人的姓名']]);
  });

  it('同一個人結束過一段承租、之後又回來：已結束的那一段保留當時的姓名', async () => {
    const caseId = newUlid();
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      await tx.query(`INSERT INTO org.cases (id, org_id, state, business_type, title, case_kind) VALUES ($1, $2, 'active', 'self_managed', '回來的人', 'lease')`, [caseId, kit.orgA]);
      const partyId = await findOrCreateParty(tx, 'again@example.com');
      const insert = async (period: string, name: string) => {
        const id = newUlid();
        await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'co_lessee', $5::tstzrange)`, [id, kit.orgA, caseId, partyId, period]);
        await setMemberDisplayName(tx, caseId, id, name);
      };
      await insert('[2026-01-01T00:00:00Z,2026-03-01T00:00:00Z)', '第一段的姓名');
      await insert('[2026-04-01T00:00:00Z,)', '第二段的姓名');
    });
    actAs(kit.orgA);
    const { data } = await body(await getOne(get(), ctx(caseId)));
    const members = (data as { members: { displayName: string; validUntil: string | null }[] }).members;
    expect(members.map((m) => [m.validUntil === null, m.displayName])).toEqual([[true, '第二段的姓名'], [false, '第一段的姓名']]);
  });
});

/** 兩位承租人都確認過的入住點交，與承租人報的一筆修繕。 */
async function seedInspectionAndRepair(s: Seeded): Promise<void> {
  const recordId = newUlid();
  await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
    await tx.query(
      `INSERT INTO org.inspection_records (id, org_id, case_id, kind, inspected_on, equipment_rows, note, created_by_party_id) VALUES ($1, $2, $3, 'move_in', '2026-12-01', '[]'::jsonb, '', $4)`,
      [recordId, kit.orgA, s.caseId, TEST_PARTY_ID],
    );
    await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [recordId, TEST_PARTY_ID]);
    for (const relation of ['lessee', 'co_lessee'] as const) {
      // 確認列的寫入者必須是承租人本人（migration 0341）
      await tx.query(`SELECT set_config('app.party_id', $1, true)`, [s.party[relation]]);
      await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, $6)`, [newUlid(), kit.orgA, s.caseId, recordId, s.party[relation], relation]);
    }
    await tx.query(`SELECT set_config('app.party_id', '', true)`);
    await tx.query(`INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id) VALUES ($1, $2, $3, $4, 'lessee', '漏水', $4)`, [newUlid(), kit.orgA, s.caseId, s.party.lessee]);
  });
}
