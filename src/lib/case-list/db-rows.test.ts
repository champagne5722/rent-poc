import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { loadCoOwnerConsentMet, loadPrerequisites } from '../case-store/gate-facts';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { taipeiDateOf } from '../review-period';
import { loadCaseListRows } from './db-rows';
import { demoRowsForEmail, mergeDemoRows } from './merge';
import type { CaseListRow } from './row';

// 新版案件列表讀資料庫（#911）：用示範資料寫進資料庫的第一批（草稿案件），以各帳號登入的身分讀，看得到的範圍由讀取政策決定。
const NOW = new Date();
let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'case-list-db-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }, { upTo: 'cases_downstream' }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

/** 示範帳號登入後的身分：帳號的 party 與它所屬的組織。 */
async function inOrgOf<T>(email: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  const who = await kit.asOwner(async (db) =>
    (await db.query<{ party_id: string; org_id: string }>(
      `SELECT u.party_id, m.org_id FROM control.users u JOIN control.parties p ON p.id = u.party_id JOIN control.org_memberships m ON m.user_id = u.id WHERE p.email = $1 ORDER BY m.id LIMIT 1`,
      [email],
    )).rows[0],
  );
  return withTx({ kind: 'org', orgId: who.org_id, partyId: who.party_id }, fn);
}
const rowsOf = (email: string): Promise<CaseListRow[]> => inOrgOf(email, (tx) => loadCaseListRows(tx, NOW));

const placesOf = (rows: readonly CaseListRow[]) => rows.map((r) => `${r.kind}|${r.host}|${r.property}`).sort();

describe('loadCaseListRows：看得到的範圍由登入者和資料的關係決定', () => {
  it('主辦的業者看自己主辦的案件，看不到別家的', async () => {
    const a = await rowsOf('a.admin@example.com');
    expect(a.length).toBeGreaterThan(0);
    expect(a.every((r) => ['management', 'lease'].includes(r.kind))).toBe(true);
    const b = await rowsOf('b.admin@example.com');
    expect(b.length).toBeGreaterThan(0);
    expect(b.every((r) => ['master_lease', 'sublease'].includes(r.kind))).toBe(true);
    const c = await rowsOf('c.admin@example.com');
    expect(c.length).toBeGreaterThan(0);
    expect(c.every((r) => r.kind === 'letting_mandate')).toBe(true);
    const d = await rowsOf('d.admin@example.com');
    expect(d.length).toBeGreaterThan(0);
    for (const rows of [a, b, c, d]) expect(new Set(rows.map((r) => r.host)).size).toBe(1);
    const ids = [a, b, c, d].flatMap((rows) => rows.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('屋主看自己持有的案件，加上自己是委託人的別家業者主辦的案件', async () => {
    const chen = await rowsOf('chen.ming@example.com');
    const lin = await rowsOf('lin@example.com');
    for (const [rows, own] of [[chen, '陳家'], [lin, '林小姐']] as const) {
      // 自己主辦的案件，加上別家業者主辦、自己是成員的案件
      expect(rows.some((r) => r.host === own)).toBe(true);
      expect(rows.some((r) => r.host !== own && r.kind === 'letting_mandate')).toBe(true);
    }
    expect(lin.some((r) => r.state === 'aborted')).toBe(true);
    // 兩位屋主互相看不到對方的案件
    expect(chen.map((r) => r.id).filter((id) => lin.some((l) => l.id === id))).toEqual([]);
  });

  it('列的內容由資料庫的資料推導：標題是資產名稱、狀態與步驟、到簽約的進度、對方當事人、合約項目', async () => {
    const [first] = await rowsOf('a.admin@example.com');
    expect(first.title).not.toMatch(/號 \d+ 樓（/);
    expect(first).toMatchObject({ kind: 'management', state: 'draft', statusClass: 'not_started', blockedBy: [] });
    expect(first.source).toBeUndefined();
    expect(first.progress.total).toBeGreaterThan(0);
    expect(first.facts.map((f) => f.label)).toEqual(expect.arrayContaining(['主辦', '委託人', '建立日期']));
    expect(first.documents.some((d) => d.title.includes('契約') && d.status !== 'done')).toBe(true);
  });

  it('放棄的案件是已結束，進度 0/0', async () => {
    const lin = await rowsOf('lin@example.com');
    expect(lin.find((r) => r.state === 'aborted')).toMatchObject({ statusClass: 'ended', step: 'ended', progress: { done: 0, total: 0 } });
  });
});

describe('別組織主辦的案件（#484）', () => {
  it('屋主讀到的前提與共有人同意，和主辦的業者讀到的相同；看不到案件的人沒有答案', async () => {
    const read = (email: string, ids: string[]) => inOrgOf(email, async (tx) => ({
      prerequisites: await loadPrerequisites(tx, ids, taipeiDateOf(NOW)),
      consent: await loadCoOwnerConsentMet(tx, ids),
    }));
    const hosted = (await rowsOf('chen.ming@example.com')).filter((r) => r.host !== '陳家').map((r) => r.id);
    const mine = (await rowsOf('a.admin@example.com')).map((r) => r.id).filter((id) => hosted.includes(id));
    expect(mine.length).toBeGreaterThan(0);
    const [host, member, stranger] = [await read('a.admin@example.com', mine), await read('chen.ming@example.com', mine), await read('lin@example.com', mine)];
    expect(member).toEqual(host);
    expect([...host.consent.values()].every((v) => typeof v === 'boolean')).toBe(true);
    expect(stranger.prerequisites.size).toBe(0);
    expect([...stranger.consent.values()].every((v) => v === null)).toBe(true);
  });
});

describe('資料庫加示範資料：第二批寫入之前，不重複也不漏', () => {
  it('六個示範帳號：資料庫的每一件案件都對得到示範資料的一件，合併後列數是示範資料的列數', async () => {
    const today = taipeiDateOf(NOW) as never;
    for (const email of ['a.admin@example.com', 'b.admin@example.com', 'd.admin@example.com', 'c.admin@example.com', 'chen.ming@example.com', 'lin@example.com']) {
      const real = await rowsOf(email);
      const demo = demoRowsForEmail(email, today);
      const merged = mergeDemoRows(real, demo);
      // 資料庫的案件都在示範資料裡有對應，所以合併後的列數等於示範資料的列數，沒有重複
      expect(placesOf(demo)).toEqual(expect.arrayContaining(placesOf(real)));
      expect(merged.rows).toHaveLength(demo.length);
      expect(merged.demoCount).toBe(demo.length - real.length);
    }
  });
});
