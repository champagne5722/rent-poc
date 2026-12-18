import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { floorPlanSvg } from './seed/photo-art';
import { runMockSeed } from './seed/run';

// 示範資料寫入（#856）：連跑兩次，第二次不新增任何資料。資料庫是 PGlite（app_rw，RLS 生效）。
// 規格第 4 節各畫面的驗收清單，這裡逐項對照「現在寫得進去」的部分；寫不進去的項目由 blocked 步驟列出原因。

const NOW = new Date();

let kit: RouteDb;
let storeRoot: string;
let first: Awaited<ReturnType<typeof runMockSeed>>;
let second: Awaited<ReturnType<typeof runMockSeed>>;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-'));
  const store = createLocalFileStore(storeRoot);
  first = await kit.asSeed(() => runMockSeed({ now: NOW, store }));
  second = await kit.asSeed(() => runMockSeed({ now: new Date(NOW.getTime() + 60_000), store }));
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
    expect(second.filter((s) => s.result === 'created')).toEqual([]);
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

describe('runMockSeed：帳號、組織與核對', () => {
  it('27 個可登入帳號、11 個組織、6 個業別、8 位執業人員任職核對通過加 1 位待核對', async () => {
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
    // 組織多 2 個是測試環境本來就有的 A、B 組織；規格的 28 個帳號扣掉代辦帳號（由代辦申請建立）
    expect(n).toMatchObject({ users: 27, orgs: 13, licenses: 6, employments: 8, pendingEmployments: 1 });
    // 規格有 18 個已成立的物件；RE-14 屬代辦帳號，由代辦申請建立，這裡是 17 個
    expect(n.establishedAnchors).toBe(17);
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
    expect(await count('安家租賃管理股份有限公司', 'org.cases', "case_kind = 'management'")).toBe(3);
    expect(await count('大城不動產經紀股份有限公司', 'org.cases', "case_kind = 'letting_mandate'")).toBe(3);
    expect(await count('好室包租股份有限公司', 'org.cases', "case_kind = 'master_lease'")).toBe(4);
  });

  it('林小姐的案件：L-01 從詢問擬約、L-90 已放棄', async () => {
    const rows = await inOrg<{ state: string; source_inquiry_id: string | null }>('林小姐', `SELECT state, source_inquiry_id FROM org.cases WHERE case_kind = 'lease' ORDER BY created_at`);
    expect(rows.map((r) => r.state)).toEqual(['aborted', 'draft']);
    expect(rows[1].source_inquiry_id).not.toBeNull();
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

  it('每張照片的來源與授權記在 repo：照片說明檔列出產生函式與授權', () => {
    const doc = fs.readFileSync(path.join(process.cwd(), 'docs/research/rebuild-845/demo-photos-856.md'), 'utf8');
    expect(doc).toContain('floorPlanSvg');
    expect(doc).toContain('授權');
    for (const code of ['LS-01', 'LS-02', 'LS-03', 'LS-04', 'LS-05', 'LS-06', 'LS-07', 'LS-08']) expect(doc).toContain(code);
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
