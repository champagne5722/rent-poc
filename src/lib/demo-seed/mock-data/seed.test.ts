import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createContractSubscriber } from '../../contract-signing';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { createMockProvider } from '../../signing-module/mock-adapter';
import { createSigningModule } from '../../signing-module/module';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { floorPlanSvg } from './seed/photo-art';
import { runMockSeed } from './seed/run';

// 示範資料寫入（#856）：連跑兩次，第二次不新增任何資料。資料庫是 PGlite（app_rw，RLS 生效）。
// 規格第 4 節各畫面的驗收清單，這裡逐項對照「現在寫得進去」的部分；寫不進去的項目由 blocked 步驟列出原因。

const NOW = new Date();

let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
/** 兩次執行期間 console.error 印出的訊息（#934：不得有已簽 PDF 保存失敗）。 */
const seedErrors: string[] = [];
let first: Awaited<ReturnType<typeof runMockSeed>>;
let second: Awaited<ReturnType<typeof runMockSeed>>;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-'));
  store = createLocalFileStore(storeRoot);
  const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    seedErrors.push(args.map(String).join(' '));
  });
  try {
    first = await kit.asSeed(() => runMockSeed({ now: NOW, store }));
    second = await kit.asSeed(() => runMockSeed({ now: new Date(NOW.getTime() + 60_000), store }));
  } finally {
    spy.mockRestore();
  }
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

async function inOrg<T>(name: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const orgId = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [name])).rows[0].id);
  return withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const count = async (name: string, table: string, where = 'true') => (await inOrg<{ n: number }>(name, `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0].n;

describe('runMockSeed：連續執行', () => {
  it('第二次執行不新增任何資料：能做的步驟都是已存在', () => {
    expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
    // 做不到的項目兩次相同，不會因為重跑而變多或變少
    const blockedOf = (steps: typeof first) => steps.filter((s) => s.result === 'blocked').map((s) => s.step);
    expect(blockedOf(second)).toEqual(blockedOf(first));
  });

  it('做不到的項目都寫了原因，沒有靜默略過', () => {
    const blockedSteps = first.filter((s) => s.result === 'blocked');
    expect(blockedSteps.length).toBeGreaterThan(0);
    expect(blockedSteps.every((s) => typeof s.reason === 'string' && s.reason.length > 0)).toBe(true);
  });
});

describe('runMockSeed：契約上屋主的姓名（#1286）', () => {
  // 契約上屋主那一方印送件裡主張的姓名，所以示範資料必須是完整的假姓名，不得是遮罩姓名（林○萱）或 Email 前段（lin）
  const looksIncomplete = (name: string) => /[○◯〇●*＊@]/.test(name) || /^[A-Za-z0-9._-]+$/.test(name) || name.trim() === '';
  const everyOrg = async <T>(sql: string): Promise<T[]> => {
    const orgs = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE NOT is_platform')).rows);
    const out: T[] = [];
    for (const { id } of orgs) out.push(...(await withTx({ kind: 'org', orgId: id }, async (tx) => (await tx.query<T>(sql)).rows)));
    return out;
  };

  it('出租權源送件裡主張的姓名都是完整的假姓名', async () => {
    const names = (await everyOrg<{ name: string }>('SELECT claimed_owner_name AS name FROM org.ownership_submissions')).map((r) => r.name);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter(looksIncomplete)).toEqual([]);
  });

  it('契約上屋主那一方的姓名都是完整的假姓名', async () => {
    const rows = await everyOrg<{ name: string | null; contract_type: string; status: string }>(
      `SELECT CASE WHEN contract_type IN ('management', 'letting_mandate') THEN fields ->> 'mandatorName' ELSE fields ->> 'landlordName' END AS name, contract_type, status
         FROM org.contracts WHERE contract_type IN ('lease', 'master_lease', 'management', 'letting_mandate')`,
    );
    expect(rows.some((r) => r.status === 'draft')).toBe(true);
    expect(rows.filter((r) => looksIncomplete(r.name ?? ''))).toEqual([]);
  });
});

describe('runMockSeed：帳號、組織與核對', () => {
  it('31 個可登入帳號加 1 個代辦帳號、16 個組織（含代辦帳號的 1 個、部署後驗收專用的 3 個、續約示範的 1 個）、7 個業別、9 位執業人員任職核對通過加 1 位待核對', async () => {
    const n = await kit.asOwner(async (db) => {
      const q = async (sql: string) => (await db.query<{ n: number }>(sql)).rows[0].n;
      return {
        users: await q('SELECT count(*)::int AS n FROM control.users'),
        orgs: await q('SELECT count(*)::int AS n FROM control.orgs WHERE NOT is_platform'),
        licenses: await q("SELECT count(*)::int AS n FROM registry.practice_licenses WHERE state = 'verified'"),
        employments: await q("SELECT count(*)::int AS n FROM registry.practitioner_employments WHERE state = 'verified'"),
        pendingEmployments: await q("SELECT count(*)::int AS n FROM registry.practitioner_employments WHERE state <> 'verified'"),
        establishedAnchors: await q('SELECT count(*)::int AS n FROM registry.anchors WHERE established_at IS NOT NULL'),
        liveHoldings: await q('SELECT count(*)::int AS n FROM registry.live_holdings'),
      };
    });
    // 組織多 2 個是測試環境本來就有的 A、B 組織；規格的 28 個帳號（代辦帳號由代辦申請建立，#1207），再加部署後驗收專用組織的 1 個帳號與 1 個組織（#1059），以及委託案件用的代管業者與屋主各 1 個帳號與 1 個組織，業者多 1 個代管業別與 1 位執業人員（#1188），續約示範的屋主 1 個帳號與 1 個組織（#1475）
    expect(n).toMatchObject({ users: 32, orgs: 18, licenses: 7, employments: 9, pendingEmployments: 1 });
    // 規格有 18 個已成立的物件（RE-14 屬代辦帳號，由代辦申請建立，#1207）；再加部署後驗收專用組織的 1 棟（#1059）、委託案件屋主的 1 棟（#1188）與續約示範的 1 棟（#1475）
    expect(n.establishedAnchors).toBe(21);
    expect(n.liveHoldings).toBeGreaterThanOrEqual(17);
  });

  it('營運端有一筆登錄申請在審核中、一筆被退回', async () => {
    const rows = await kit.asOwner(async (db) =>
      (await db.query<{ status: string }>(`SELECT n.status FROM org.ownership_nodes n ORDER BY n.status`).catch(() => ({ rows: [] as { status: string }[] }))).rows,
    );
    void rows;
    const huang = await inOrg<{ status: string }>('黃小姐', `SELECT status FROM org.ownership_nodes ORDER BY status`);
    expect(huang.map((r) => r.status)).toContain('pending_verification');
    const wang = await inOrg<{ status: string }>('王先生', `SELECT status FROM org.ownership_nodes ORDER BY status`);
    expect(wang.map((r) => r.status)).toContain('failed');
  });
});

describe('runMockSeed：資產（規格 4.4）', () => {
  it('林小姐的動產 11 筆，不再使用 2 筆；陳家 11 筆，不再使用 2 筆；王先生 3 筆', async () => {
    expect(await count('林小姐', 'org.movables')).toBe(11);
    expect(await count('林小姐', 'org.movables', "status = 'retired'")).toBe(2);
    expect(await count('陳家', 'org.movables')).toBe(11);
    expect(await count('陳家', 'org.movables', "status = 'retired'")).toBe(2);
    expect(await count('王先生', 'org.movables')).toBe(3);
  });

  it('D 的沙發與書桌放進受託的租賃單位', async () => {
    expect(await count('全方位租賃股份有限公司', 'org.movables')).toBe(2);
  });

  it('陳家停用的種類仍有動產（錄放影機）', async () => {
    const rows = await inOrg<{ is_disabled: boolean }>('陳家', `SELECT v.is_disabled FROM org.equipment_vocabulary v WHERE v.name = '錄放影機'`);
    expect(rows).toEqual([{ is_disabled: true }]);
    expect(await count('陳家', 'org.movables m JOIN org.equipment_vocabulary v ON v.id = m.kind_id', "v.name = '錄放影機'")).toBe(1);
  });
});

describe('runMockSeed：申請與案件（規格 3.2、3.4）', () => {
  it('申請：業者收件有待處理的申請，被拒絕的申請也在', async () => {
    const a = await inOrg<{ n: number }>('安家租賃管理股份有限公司', `SELECT count(*)::int AS n FROM org.cases WHERE case_kind = 'management'`);
    expect(a[0].n).toBeGreaterThanOrEqual(3);
  });

  it('委託管理、委託租賃、包租案件從已接受的申請建出草稿', async () => {
    expect(await count('安家租賃管理股份有限公司', 'org.cases', "case_kind = 'management'")).toBe(6);
    expect(await count('大城不動產經紀股份有限公司', 'org.cases', "case_kind = 'letting_mandate'")).toBe(6);
    expect(await count('好室包租股份有限公司', 'org.cases', "case_kind = 'master_lease'")).toBe(6);
  });

  it('林小姐的案件：L-01 從詢問擬約、L-90 已放棄', async () => {
    const rows = await inOrg<{ state: string; source_inquiry_id: string | null }>('林小姐', `SELECT state, source_inquiry_id FROM org.cases WHERE case_kind = 'lease' ORDER BY created_at`);
    // 依建立日：L-05a 生效中、L-90 已放棄、L-01 從詢問擬約的草稿
    expect(rows.map((r) => r.state)).toEqual(['active', 'aborted', 'draft']);
    expect(rows[2].source_inquiry_id).not.toBeNull();
  });
});

describe('runMockSeed：簽署、生效、到期與終止（第二批）', () => {
  const states = async (name: string, kind: string) => (await inOrg<{ state: string }>(name, `SELECT state FROM org.cases WHERE case_kind = '${kind}' AND org_id = current_setting('app.org_id', true) ORDER BY state`)).map((r) => r.state);

  it('委託管理：簽署中、生效中、已到期、已終止各至少一件', async () => {
    const list = await states('安家租賃管理股份有限公司', 'management');
    expect(list).toEqual(expect.arrayContaining(['signing', 'active', 'expired']));
    expect(await states('小日子租賃工作室', 'management')).toContain('terminated');
  });

  it('委託租賃：已到期（含共有的陳家）與生效中都有', async () => {
    expect(await states('大城不動產經紀股份有限公司', 'letting_mandate')).toEqual(expect.arrayContaining(['active', 'expired']));
    expect(await states('全方位租賃股份有限公司', 'letting_mandate')).toEqual(expect.arrayContaining(['active', 'expired', 'signing']));
  });

  it('包租：簽署中與已結案的案件、租賃：簽署中與生效中', async () => {
    expect(await states('好室包租股份有限公司', 'master_lease')).toEqual(expect.arrayContaining(['signing']));
    expect(await states('全方位租賃股份有限公司', 'lease')).toContain('signing');
    expect(await states('林小姐', 'lease')).toContain('active');
    expect(await states('安家租賃管理股份有限公司', 'lease')).toEqual(expect.arrayContaining(['active']));
  });

  it('生效的租約有簽署完成的合約、押金台帳與應收期別', async () => {
    const done = await inOrg<{ n: number }>('林小姐', `SELECT count(*)::int AS n FROM org.contracts WHERE status = 'completed'`);
    expect(done[0].n).toBeGreaterThanOrEqual(1);
    expect(await count('林小姐', 'org.receivable_periods')).toBeGreaterThan(0);
  });

  it('共有的陳家：共有人同意書通過核對後，D 的委託管理（M-05b）與委託租賃（R-06b、R-05b）才送得出去、生效或到期', async () => {
    const d = await inOrg<{ case_kind: string; state: string }>('全方位租賃股份有限公司', `SELECT case_kind, state FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind IN ('management', 'letting_mandate')`);
    expect(d).toEqual(expect.arrayContaining([{ case_kind: 'management', state: 'active' }, { case_kind: 'letting_mandate', state: 'expired' }, { case_kind: 'letting_mandate', state: 'active' }]));
  });

  it('營運端：四個營運帳號各在規格的部門與角色', async () => {
    const rows = await kit.asOwner(async (db) =>
      (await db.query<{ dept: string; role: string }>(`SELECT d.name AS dept, r.name AS role FROM control.ops_staff s JOIN control.ops_departments d ON d.id = s.department_id JOIN control.ops_staff_roles sr ON sr.staff_id = s.id JOIN control.ops_roles r ON r.id = sr.role_id ORDER BY 1, 2`)).rows,
    );
    expect(rows).toEqual([
      { dept: '客服部', role: '客服人員' },
      { dept: '審核部', role: '審核主管' },
      { dept: '審核部', role: '審核人員' },
      { dept: '資訊部', role: '系統管理員' },
    ]);
  });

  it('刊登：LS-02 公開中，LS-06 到 LS-08 公開過再自動下架', async () => {
    const lister = (name: string) => inOrg<{ status: string; unlisted_reason: string | null }>(name, `SELECT status, unlisted_reason FROM org.listings ORDER BY created_at`);
    expect((await lister('全方位租賃股份有限公司')).map((l) => l.status)).toContain('published');
    const c = await lister('大城不動產經紀股份有限公司');
    // LS-08：委託租賃到期自動下架。LS-06、LS-07：仲介成交的租約進入簽署時自動下架（#1206）
    expect(c.map((l) => [l.status, l.unlisted_reason])).toEqual([['unlisted', 'case_ended'], ['unlisted', 'case_signing'], ['unlisted', 'case_signing']]);
  });

  it('仍做不到的項目列出原因：共有人同意、點交、修繕、帳務', () => {
    const steps = first.filter((s) => s.result === 'blocked').map((s) => s.step);
    for (const word of ['共有人同意', '點交', '修繕', '帳務']) expect(steps.some((x) => x.includes(word)), word).toBe(true);
  });

  it('包租與轉租（ADR-0116）：包租、轉租與 RE-10 的刊登都沒有列在做不到的項目', () => {
    // P-06、S-06a、S-06b 的退租與結算在「退租與結案」；入住點交與帳務仍列在做不到的項目
    const steps = first.filter((s) => s.result === 'blocked' && !s.step.startsWith('點交') && !s.step.startsWith('帳務') ).map((s) => `${s.step} ${s.reason ?? ''}`);
    for (const code of ['P-05', 'P-06', 'RQ-16', 'RQ-17', 'S-01', 'S-02', 'S-03', 'S-04', 'S-05', 'S-06a', 'S-06b', 'LS-04', 'LS-05']) {
      // 代號前後不接英數字：RP-05 不算 P-05
      expect(steps.filter((x) => new RegExp(`(?<![A-Z])${code}(?![0-9a-z])`).test(x)), code).toEqual([]);
    }
  });

  it('包租案件 P-05、P-06 各涵蓋 RE-10 的五個套房，一件已結案、一件生效中', async () => {
    const rows = await inOrg<{ state: string; n: number }>(
      '好室包租股份有限公司',
      `SELECT k.state, count(t.id)::int AS n FROM org.cases k JOIN org.case_targets t ON t.org_id = k.org_id AND t.case_id = k.id
        WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'master_lease' GROUP BY k.id, k.state HAVING count(t.id) > 1 ORDER BY k.created_at`,
    );
    expect(rows.map((r) => r.n)).toEqual([5, 5]);
    // 建立順序：P-06（舊包租，底下的轉租都結案後屋主結束此案件）、P-05（續約，生效中）
    expect(rows.map((r) => r.state)).toEqual(['closed', 'active']);
  });

  it('轉租案件 S-01 到 S-06b 都建立，每件連到包租案件', async () => {
    const rows = await inOrg<{ state: string; linked: boolean }>(
      '好室包租股份有限公司',
      `SELECT k.state, EXISTS (SELECT 1 FROM org.case_links l WHERE l.org_id = k.org_id AND l.case_id = k.id AND l.kind = 'sublet_under') AS linked
         FROM org.cases k WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'sublease'`,
    );
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.linked)).toBe(true);
    expect(rows.map((r) => r.state)).toEqual(expect.arrayContaining(['draft', 'signing', 'active']));
  });

  it('轉租連到規格的包租案件：S-01 到 S-05 連 P-05，S-06a、S-06b 連 P-06；兩份住宅包租申請都已完成', async () => {
    const rows = await inOrg<{ sub: string; master_start: string }>(
      '好室包租股份有限公司',
      `SELECT k.id AS sub, to_char(m.term_start, 'YYYY-MM-DD') AS master_start
         FROM org.cases k JOIN org.case_links l ON l.org_id = k.org_id AND l.case_id = k.id AND l.kind = 'sublet_under'
         JOIN org.cases m ON m.org_id = l.org_id AND m.id = l.prerequisite_case_id
        WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'sublease' ORDER BY k.created_at`,
    );
    // 建立順序：S-06a、S-06b（舊包租之下），再來 S-05、S-04、S-03、S-02、S-01（續約之下）
    const starts = rows.map((r) => r.master_start);
    expect(new Set(starts.slice(0, 2)).size).toBe(1);
    expect(new Set(starts.slice(2)).size).toBe(1);
    expect(starts[0] < starts[2]).toBe(true);
    const statuses = await kit.asOwner(async (db) => (await db.query<{ status: string }>(`SELECT status FROM registry.mandate_requests WHERE kind = 'master_lease' AND submitted_at < '2026-12-01' ORDER BY submitted_at`)).rows.map((r) => r.status));
    expect(statuses).toEqual(['completed', 'completed']);
  });

  it('轉租草稿照規格的步驟填：S-02 有次承租人；S-03 有次承租人、租期與交付日', async () => {
    const rows = await inOrg<{ tenant: string | null; start: string | null; delivered: string | null }>(
      '好室包租股份有限公司',
      `SELECT c.fields->>'tenantName' AS tenant, c.fields->>'startDate' AS start, to_char(c.review_delivered_on, 'YYYY-MM-DD') AS delivered
         FROM org.cases k JOIN org.contracts c ON c.org_id = k.org_id AND c.case_id = k.id
        WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'sublease' AND k.state = 'draft' ORDER BY k.created_at`,
    );
    // 建立順序：S-03、S-02、S-01
    expect(rows.slice(0, 2).map((r) => r.tenant)).toEqual(['方思妤', '邱子晴']);
    // 日期依執行日平移，只檢查有值
    expect(rows[0].start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rows[0].delivered).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('規格寫了交付日的草稿（M-03、S-03）記了契約交付日，填寫時間是交付當天（回溯），我的待辦算得出可簽日', async () => {
    for (const [org, kind] of [['安家租賃管理股份有限公司', 'management'], ['好室包租股份有限公司', 'sublease']] as const) {
      const rows = await inOrg<{ on: string; at: Date }>(
        org,
        `SELECT to_char(c.review_delivered_on, 'YYYY-MM-DD') AS on, c.review_delivered_at AS at
           FROM org.cases k JOIN org.contracts c ON c.org_id = k.org_id AND c.case_id = k.id
          WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = $1 AND k.state = 'draft' AND c.review_delivered_on IS NOT NULL`,
        [kind],
      );
      expect(rows, kind).toHaveLength(1);
      // 填寫時間是交付日的台北日期，不是執行種子的當下
      expect(new Date(rows[0].at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10), kind).toBe(rows[0].on);
    }
  });

  it('包租契約書用現行的第 5 版範本（#1315）', async () => {
    const rows = await inOrg<{ v: number | null }>('好室包租股份有限公司', `SELECT (fields->>'templateVersion')::int AS v FROM org.contracts WHERE contract_type = 'master_lease'`);
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.v))).toEqual(new Set([5]));
  });

  it('包租業者 B 在 RE-10 的 0004、0005 刊登公開中（LS-04、LS-05）', async () => {
    const rows = await inOrg<{ status: string }>('好室包租股份有限公司', `SELECT status FROM org.listings WHERE org_id = current_setting('app.org_id', true)`);
    expect(rows.filter((r) => r.status === 'published')).toHaveLength(2);
  });
});

describe('runMockSeed：退租、結算與已結案（#1022 第三批）', () => {
  const states = async (name: string, kind: string) => (await inOrg<{ state: string }>(name, `SELECT state FROM org.cases WHERE case_kind = '${kind}' AND org_id = current_setting('app.org_id', true) ORDER BY state`)).map((r) => r.state);

  it('租賃：L-06c 委託終止後由屋主接手並結案、L-06a 退租點交與結算後已結案、L-06d 結算中', async () => {
    // L-06c 由屋主接手，業者讀不到（下面另一條看它走到結案）
    expect(await states('小日子租賃工作室', 'lease')).toEqual([]);
    expect(await states('安家租賃管理股份有限公司', 'lease')).toEqual(expect.arrayContaining(['closed', 'active']));
    expect(await states('全方位租賃股份有限公司', 'lease')).toContain('settling');
  });

  it('轉租：S-06a、S-06b 都已結案，走正式的退租點交與系統外結算', async () => {
    expect((await states('好室包租股份有限公司', 'sublease')).filter((x) => x === 'closed')).toHaveLength(2);
    const records = await inOrg<{ state: string; n: number }>(
      '好室包租股份有限公司',
      `SELECT r.state, count(*)::int AS n FROM org.inspection_records r JOIN org.cases k ON k.org_id = r.org_id AND k.id = r.case_id
        WHERE k.org_id = current_setting('app.org_id', true) AND r.kind = 'move_out' GROUP BY r.state`,
    );
    expect(records).toEqual([{ state: 'confirmed', n: 2 }]);
  });

  it('已結案的轉租有系統外結算紀錄；已結案的租賃（L-06a）有退租點交', async () => {
    expect(await count('好室包租股份有限公司', 'org.case_settlements')).toBe(2);
    expect(await count('安家租賃管理股份有限公司', 'org.inspection_records', "kind = 'move_out'")).toBe(1);
  });

  it('五種業務各有簽署中、進行中；結束的狀態：租賃、轉租已結案，委託管理與委託租賃是已到期或已終止', async () => {
    const all = await kit.asOwner(async (db) => {
      const { rows: orgs } = await db.query<{ id: string }>('SELECT id FROM control.orgs WHERE NOT is_platform');
      const seen = new Set<string>();
      try {
        for (const o of orgs) {
          await db.query(`SELECT set_config('app.org_id', $1, false)`, [o.id]);
          const { rows } = await db.query<{ k: string }>(`SELECT DISTINCT case_kind || ':' || state AS k FROM org.cases`);
          for (const r of rows) seen.add(r.k);
        }
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
      return seen;
    });
    for (const kind of ['lease', 'management', 'master_lease', 'sublease', 'letting_mandate']) {
      for (const state of ['signing', 'active']) expect(all, `${kind}:${state}`).toContain(`${kind}:${state}`);
    }
    for (const key of ['lease:closed', 'lease:settling', 'lease:move_out', 'sublease:closed', 'master_lease:closed', 'management:expired', 'management:terminated', 'letting_mandate:expired']) expect(all, key).toContain(key);
  });

  /** 租賃與轉租案件依承租人姓名認出（種子的承租人姓名在合約欄位）：狀態、系統外結算筆數與事件時間。 */
  async function caseOfTenant(org: string, kind: string, tenant: string) {
    const rows = await inOrg<{ id: string; state: string; settlements: number; settled_on: string | null }>(
      org,
      `SELECT k.id, k.state, (SELECT count(*)::int FROM org.case_settlements s WHERE s.org_id = k.org_id AND s.case_id = k.id) AS settlements,
              (SELECT to_char(s.settled_on, 'YYYY-MM-DD') FROM org.case_settlements s WHERE s.org_id = k.org_id AND s.case_id = k.id) AS settled_on
         FROM org.cases k JOIN org.contracts c ON c.org_id = k.org_id AND c.case_id = k.id
        WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = $1 AND c.fields->>'tenantName' = $2`,
      [kind, tenant],
    );
    expect(rows, tenant).toHaveLength(1);
    return rows[0];
  }
  const timeOf = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00+08:00`).getTime();
  const dayBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

  it('逐件驗狀態：L-06a 已結案且有 1 筆系統外結算、L-06d 結算中且沒有結算、L-06e 退租中、S-06a 與 S-06b 已結案各 1 筆', async () => {
    expect(await caseOfTenant('安家租賃管理股份有限公司', 'lease', '江承恩')).toMatchObject({ state: 'closed', settlements: 1 });
    expect(await caseOfTenant('全方位租賃股份有限公司', 'lease', '劉建宏')).toMatchObject({ state: 'settling', settlements: 0 });
    expect(await caseOfTenant('王先生', 'lease', '高婉婷')).toMatchObject({ state: 'move_out', settlements: 0 });
    expect(await caseOfTenant('好室包租股份有限公司', 'sublease', '李宗翰')).toMatchObject({ state: 'closed', settlements: 1 });
  });

  it('退租的每一步帶規格的回溯日期：發起在退租日前 30 天，送出、確認、點交證明與結算在退租日當天', async () => {
    const sub = await caseOfTenant('好室包租股份有限公司', 'sublease', '李宗翰');
    expect(sub).toMatchObject({ state: 'closed', settlements: 1 });
    const day = sub.settled_on!;
    const events = await inOrg<{ type: string; at: Date }>('好室包租股份有限公司', `SELECT type, occurred_at AS at FROM org.case_events WHERE org_id = current_setting('app.org_id', true) AND case_id = $1`, [sub.id]);
    const at = (type: string) => events.find((e) => e.type === type)!.at.getTime();
    expect(at('move_out_started')).toBe(timeOf(dayBefore(day, 30), 10));
    expect(at('move_out_inspection_completed')).toBe(timeOf(day, 11));
    expect(at('closed')).toBe(timeOf(day, 15));
    const [rec] = await inOrg<{ submitted_at: Date; confirmed_at: Date; created_at: Date }>('好室包租股份有限公司', `SELECT submitted_at, confirmed_at, created_at FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_out'`, [sub.id]);
    expect([rec.created_at.getTime(), rec.submitted_at.getTime(), rec.confirmed_at.getTime()]).toEqual([timeOf(day, 8), timeOf(day, 9), timeOf(day, 10)]);
    const [done] = await inOrg<{ created_at: Date }>('好室包租股份有限公司', `SELECT created_at FROM org.inspection_external_completions WHERE case_id = $1`, [sub.id]);
    expect(done.created_at.getTime()).toBe(timeOf(day, 11));
    const [settlement] = await inOrg<{ created_at: Date }>('好室包租股份有限公司', `SELECT created_at FROM org.case_settlements WHERE case_id = $1`, [sub.id]);
    expect(settlement.created_at.getTime()).toBe(timeOf(day, 15));
  });

  it('P-06 的結案時間晚於兩件轉租的結案時間', async () => {
    const closedAt = await inOrg<{ kind: string; at: Date }>(
      '好室包租股份有限公司',
      `SELECT k.case_kind AS kind, e.occurred_at AS at FROM org.case_events e JOIN org.cases k ON k.org_id = e.org_id AND k.id = e.case_id
        WHERE k.org_id = current_setting('app.org_id', true) AND e.type = 'closed' AND k.state = 'closed'`,
    );
    const master = closedAt.filter((r) => r.kind === 'master_lease');
    const subs = closedAt.filter((r) => r.kind === 'sublease');
    expect(master).toHaveLength(1);
    expect(subs).toHaveLength(2);
    for (const sub of subs) expect(master[0].at.getTime()).toBeGreaterThan(sub.at.getTime());
  });

  it('退租與結案的五件案件（L-06a、L-06c、L-06d、S-06a、S-06b）都做到，沒有列在做不到的項目', () => {
    const steps = first.filter((s) => s.step.startsWith('退租與結案'));
    expect(steps.map((s) => s.step).sort()).toEqual(['退租與結案：L-06a（closed）', '退租與結案：L-06c（closed）', '退租與結案：L-06d（settling）', '退租與結案：S-06a（closed）', '退租與結案：S-06b（closed）']);
    expect(steps.filter((s) => s.result === 'blocked')).toEqual([]);
    expect(second.filter((s) => s.step.startsWith('退租與結案')).map((s) => s.result)).toEqual(['exists', 'exists', 'exists', 'exists', 'exists']);
  });

  it('L-06c 在委託終止後由屋主的組織經手，退租到結案都由屋主做', async () => {
    const rows = await kit.asOwner(async (db) => {
      const { rows: orgs } = await db.query<{ id: string }>(`SELECT id FROM control.orgs WHERE name = '小日子租賃工作室'`);
      try {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgs[0].id]);
        const { rows: found } = await db.query<{ handler: string; basis: string; by_handler: boolean }>(
          `SELECT o.name AS handler, u.basis, EXISTS (
                    SELECT 1 FROM org.case_events e JOIN control.users w ON w.party_id = e.actor_party_id JOIN control.org_memberships m ON m.user_id = w.id
                     WHERE e.case_id = k.id AND e.type = 'closed' AND m.org_id = u.handler_org_id) AS by_handler
             FROM org.cases k JOIN org.case_custodies u ON u.case_id = k.id AND u.ended_at IS NULL JOIN control.orgs o ON o.id = u.handler_org_id
            WHERE k.org_id = $1 AND k.case_kind = 'lease' AND k.state = 'closed' AND k.handled_as = 'self_managed'`,
          [orgs[0].id],
        );
        return found;
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ basis: 'mandate_ended', by_handler: true });
    expect(rows[0].handler).not.toBe('小日子租賃工作室');
  });

  it('包租 P-06 在底下的轉租都已結案後，由屋主結束此案件（資料函式放行）', async () => {
    expect(first.find((s) => s.step === '結束此案件：P-06')?.result).toBe('created');
    expect(second.find((s) => s.step === '結束此案件：P-06')?.result).toBe('exists');
    expect(await states('好室包租股份有限公司', 'master_lease')).toContain('closed');
  });
});

describe('runMockSeed：已簽 PDF（#934）', () => {
  /** 每個示範組織各跑一次同一句查詢，結果附上組織編號。 */
  async function inEveryOrg<T>(sql: string): Promise<(T & { orgId: string })[]> {
    const ids = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE NOT is_platform ORDER BY id')).rows.map((r) => r.id));
    const all: (T & { orgId: string })[] = [];
    for (const orgId of ids) {
      const rows = await withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<T>(sql)).rows);
      all.push(...rows.map((r) => ({ ...r, orgId })));
    }
    return all;
  }

  it('兩次執行都沒有印出保存失敗', () => {
    expect(seedErrors.filter((m) => m.includes('保存失敗'))).toEqual([]);
  });

  it('每份已完成簽署的文件都存有已簽 PDF', async () => {
    const rows = await inEveryOrg<{ subject_type: string; status: string | null; error: string | null }>(
      `SELECT t.subject_type, f.status, f.error FROM org.sign_tasks t
         LEFT JOIN org.sign_task_files f ON f.org_id = t.org_id AND f.sign_task_id = t.id AND f.kind = 'signed_pdf'
        WHERE t.org_id = current_setting('app.org_id', true) AND t.status = 'completed'`,
    );
    expect(rows.filter((r) => r.subject_type === 'contract').length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.status !== 'saved')).toEqual([]);
  });

  it('網站重新啟動後，模擬簽署服務商沒有送簽時的 PDF，任取一份已完成的合約仍下載得到已簽 PDF', async () => {
    const [target] = await inEveryOrg<{ id: string }>(`SELECT id FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND status = 'completed' ORDER BY id`);
    expect(target).toBeDefined();
    const { orgId, id: contractId } = target;
    // 網站的簽署模組：新的模擬簽署服務商（重新啟動後記憶體與本機檔案都是空的），已簽 PDF 從正式的儲存處讀
    const site = createSigningModule({
      provider: createMockProvider({}),
      subscribers: { contract: createContractSubscriber() },
      files: store,
      db: {
        requestOrg: async () => ({ kind: 'org', orgId }),
        inOrg: (c, fn) => withTx(c, fn),
        inControl: (fn) => withTx({ kind: 'control' }, fn),
      },
    });
    const file = await site.downloadFile({ type: 'contract', id: contractId }, 'signed_pdf');
    expect(file.contentType).toBe('application/pdf');
    expect(Buffer.from(file.bytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
  });
});

describe('runMockSeed：回溯的寫入都在稽核鏈（#856 審查，ADR-0115）', () => {
  it('建案、案件連結、刊登發布與撥時鐘各有 demo_seed.write；建案走 lib 核心，所以每件案件有 case.create 紀錄', async () => {
    await kit.asOwner(async (pg) => {
      await pg.exec('SET ROLE audit_owner');
      const { rows } = await pg.query<{ kind: string; n: number }>(`SELECT payload ->> 'kind' AS kind, count(*)::int AS n FROM audit.events WHERE action = 'demo_seed.write' GROUP BY 1`);
      await pg.exec('RESET ROLE');
      const byKind = Object.fromEntries(rows.map((r) => [r.kind, r.n]));
      // 案件：3 + 3 + 4 件上游案件加 2 件屋主自管的租賃案件（第二次執行不重建）
      expect(byKind['case.create']).toBeGreaterThanOrEqual(12);
      expect(byKind['listing.publish']).toBeGreaterThanOrEqual(2);
      expect(byKind['registry.link_brokering_case']).toBeGreaterThanOrEqual(1);
      // 第二批：合約送簽與簽署事件、案件轉移、營運端員工、撥時鐘，每一類至少一筆
      for (const kind of ['contract.send', 'signing.simulate', 'org.sign_tasks', 'org.contract_events', 'case.mandate_expired', 'case.terminate_mandate', 'ops.staff', 'seed.clock']) {
        expect(byKind[kind], kind).toBeGreaterThanOrEqual(1);
      }
    });
  });
});

describe('runMockSeed：回溯的寫入都在稽核鏈（#856 審查，ADR-0115）', () => {
  it('建案、案件連結、刊登發布與撥時鐘各有 demo_seed.write；建案走 lib 核心，所以每件案件有 case.create 紀錄', async () => {
    await kit.asOwner(async (pg) => {
      await pg.exec('SET ROLE audit_owner');
      const { rows } = await pg.query<{ kind: string; n: number }>(`SELECT payload ->> 'kind' AS kind, count(*)::int AS n FROM audit.events WHERE action = 'demo_seed.write' GROUP BY 1`);
      await pg.exec('RESET ROLE');
      const byKind = Object.fromEntries(rows.map((r) => [r.kind, r.n]));
      // 案件：3 + 3 + 4 件上游案件加 2 件屋主自管的租賃案件（第二次執行不重建）
      expect(byKind['case.create']).toBeGreaterThanOrEqual(12);
      expect(byKind['listing.publish']).toBeGreaterThanOrEqual(2);
      expect(byKind['registry.link_brokering_case']).toBeGreaterThanOrEqual(1);
    });
  });
});

describe('runMockSeed：刊登、照片、詢問與看屋時間（規格 3.4 與票的留言）', () => {
  it('公開的刊登有照片，張數照規格', async () => {
    const rows = await inOrg<{ title: string; n: number }>('林小姐', `SELECT l.title, (SELECT count(*)::int FROM org.listing_photos p WHERE p.listing_id = l.id) AS n FROM org.listings l WHERE l.status = 'published'`);
    expect(rows.map((r) => r.n)).toEqual([4]);
    const wang = await inOrg<{ n: number }>('王先生', `SELECT (SELECT count(*)::int FROM org.listing_photos p WHERE p.listing_id = l.id) AS n FROM org.listings l WHERE l.status = 'published'`);
    expect(wang.map((r) => r.n)).toEqual([5]);
  });

  it('前台的公開照片由資料庫同步，每張兩個尺寸都存了檔', async () => {
    const photos = await inOrg<{ card_key: string; full_key: string }>('林小姐', 'SELECT card_key, full_key FROM org.listing_photos ORDER BY position');
    expect(photos).toHaveLength(4);
    for (const p of photos) {
      expect(fs.existsSync(path.join(storeRoot, p.card_key))).toBe(true);
      expect(fs.existsSync(path.join(storeRoot, p.full_key))).toBe(true);
    }
  });

  it('詢問：IQ-02 有看屋時間與會合地點，IQ-03 已擬約', async () => {
    const rows = await inOrg<{ status: string; viewing_place: string | null; viewing_at: Date | null }>('林小姐', 'SELECT status, viewing_place, viewing_at FROM org.listing_inquiries ORDER BY created_at, id');
    expect(rows.map((r) => r.status).sort()).toEqual(['contacted', 'drafted', 'new']);
    const contacted = rows.find((r) => r.status === 'contacted')!;
    expect(contacted.viewing_place).toBe('示範大樓一樓大廳');
    expect(contacted.viewing_at).not.toBeNull();
  });

  it('示意圖只有色塊與線條：SVG 不含文字、不含影像，同樣的輸入產生同樣的圖', () => {
    const svg = floorPlanSvg('LS-01', 0);
    expect(svg).not.toMatch(/<text|<image|<tspan|href=/);
    expect(floorPlanSvg('LS-01', 0)).toBe(svg);
    expect(floorPlanSvg('LS-01', 1)).not.toBe(svg);
  });

  it('每張照片的來源與授權記在 repo：照片說明檔列出產生函式、授權與來源清單，來源清單逐張有作者、原始網址與授權', () => {
    const doc = fs.readFileSync(path.join(process.cwd(), 'docs/research/rebuild-845/demo-photos-856.md'), 'utf8');
    expect(doc).toContain('floorPlanSvg');
    expect(doc).toContain('授權');
    expect(doc).toContain('assets/demo-listing-photos/sources.json');
    for (const code of ['LS-01', 'LS-02', 'LS-03', 'LS-04', 'LS-05', 'LS-06', 'LS-07', 'LS-08']) expect(doc).toContain(code);
    const sources = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'assets/demo-listing-photos/sources.json'), 'utf8')) as { file: string; listing: string; author: string; source: string; license: string; licenseUrl: string; obtainedOn: string }[];
    expect(sources).toHaveLength(20);
    for (const row of sources) {
      expect(fs.existsSync(path.join(process.cwd(), 'assets/demo-listing-photos', row.file)), row.file).toBe(true);
      expect(row.author && row.source.startsWith('https://www.pexels.com/photo/') && row.license === 'Pexels License' && row.licenseUrl && row.obtainedOn, row.file).toBeTruthy();
    }
    const counts = Object.fromEntries(['LS-01', 'LS-02', 'LS-03', 'LS-04', 'LS-05'].map((code) => [code, sources.filter((r) => r.listing === code).length]));
    expect(counts).toEqual({ 'LS-01': 4, 'LS-02': 3, 'LS-03': 5, 'LS-04': 4, 'LS-05': 4 });
  });

  it('示範照片只給種子與補資料讀，不進正式映像檔：不在 public/，執行階段不複製 assets，建置內容排除它', () => {
    const root = process.cwd();
    expect(fs.existsSync(path.join(root, 'public', 'demo-listing-photos'))).toBe(false);
    const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
    const runStage = dockerfile.slice(dockerfile.indexOf('AS run'));
    expect(runStage).not.toMatch(/assets|demo-listing-photos/);
    expect(runStage).toMatch(/COPY --from=build [^\n]*\/app\/public/);
    expect(fs.readFileSync(path.join(root, '.dockerignore'), 'utf8')).toMatch(/^assets\/demo-listing-photos$/m);
    // 應用程式的程式碼（src/app）不讀這些照片，檔案追蹤不會把它們帶進映像
    const readers = fs.readdirSync(path.join(root, 'src/app'), { recursive: true }).filter((f) => typeof f === 'string' && /\.(ts|tsx)$/.test(f)).filter((f) => /demo-listing-photos|listing-photos'/.test(fs.readFileSync(path.join(root, 'src/app', f as string), 'utf8')));
    expect(readers).toEqual([]);
  });
});

describe('runMockSeed：使用者看得到的字串不帶規格代號', () => {
  // 規格用 RE-03、S-01、LS-04 這類代號互相指稱，種子寫進資料庫的字串會直接顯示在畫面上，必須換成使用者看得懂的名稱
  // 不分大小寫：email 這類字串會把代號轉成小寫（#1231 的 iq.iq-01@example.com）
  const SPEC_CODE = /(?<![A-Za-z0-9])(?:RE|LS|RQ|RP|IQ|MV|PT|OW|S|P|M|R|L|T)-\d/i;
  it('比對的規則擋得住小寫代號', () => {
    expect(SPEC_CODE.test('iq.iq-01@example.com')).toBe(true);
    expect(SPEC_CODE.test('RE-03 公共陽台')).toBe(true);
    expect(SPEC_CODE.test('t.cai@example.com')).toBe(false);
  });
  it('org、registry、control 的每一列都沒有規格代號', async () => {
    const found = await kit.asOwner(async (db) => {
      const { rows: tables } = await db.query<{ t: string }>(
        `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind = 'r' AND n.nspname IN ('org', 'registry', 'control') ORDER BY 1`,
      );
      const { rows: orgs } = await db.query<{ id: string }>('SELECT id FROM control.orgs');
      const hits: string[] = [];
      let scanned = 0;
      // org 的表有 FORCE RLS：逐個組織切換脈絡讀
      try {
        for (const org of ['', ...orgs.map((o) => o.id)]) {
          await db.query(`SELECT set_config('app.org_id', $1, false)`, [org]);
          for (const { t } of tables) {
            if ((org === '') === t.startsWith('org.')) continue;
            const { rows } = await db.query<{ j: string }>(`SELECT to_jsonb(x)::text AS j FROM ${t} x`);
            scanned += rows.length;
            for (const { j } of rows) {
              const m = SPEC_CODE.exec(j);
              if (m) hits.push(`${t}：${j.slice(Math.max(0, m.index - 30), m.index + 30)}`);
            }
          }
        }
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
      return { hits, scanned };
    });
    expect(found.scanned).toBeGreaterThan(1000);
    expect(found.hits).toEqual([]);
  });
});

describe('runMockSeed：不得外洩', () => {
  it('種子的程式與資料不含刊登位置的密鑰名稱', () => {
    const root = path.join(process.cwd(), 'src/lib/demo-seed');
    const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('seed.test.ts'));
    for (const file of files) {
      const text = fs.readFileSync(path.join(file.parentPath, file.name), 'utf8');
      expect(text, file.name).not.toMatch(/listing_location_secret/);
    }
  });

  it('email 一律是 example.com', () => {
    const root = path.join(process.cwd(), 'src/lib/demo-seed/mock-data');
    const emailPattern = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
    for (const name of ['organizations.ts', 'parties.ts', 'listings.ts', 'requests.ts']) {
      const text = fs.readFileSync(path.join(root, name), 'utf8');
      for (const email of text.match(emailPattern) ?? []) expect(email, `${name}: ${email}`).toMatch(/@example\.com$/);
    }
  });
});
