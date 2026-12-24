import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { loadCaseListRows } from './db-rows';
import type { CaseListRow } from './row';

// #1378：同一件案件的「到簽約的進度」與文件項目，主辦組織與案件成員讀到的必須相同。
// 用完整的示範種子，以每個有組織的帳號登入的身分讀案件列表，逐件比對別家主辦的案件和主辦組織讀到的那一列。
const NOW = new Date();
let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'case-list-parity-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const signingView = (r: CaseListRow) => ({ progress: r.progress, documents: r.documents });

describe('別家主辦的案件：成員與主辦組織讀到同一個到簽約的進度（#1378）', () => {
  it('每個帳號讀到的每一件別家主辦案件，進度與文件項目和主辦組織讀到的相同', async () => {
    const accounts = await kit.asOwner(async (db) =>
      (await db.query<{ email: string; party_id: string; org_id: string }>(
        `SELECT DISTINCT ON (p.email) p.email, u.party_id, m.org_id
           FROM control.users u JOIN control.parties p ON p.id = u.party_id JOIN control.org_memberships m ON m.user_id = u.id
          ORDER BY p.email, m.id`,
      )).rows,
    );
    // 主辦組織讀到的列：以主辦組織第一位成員的身分讀
    const hostParty = await kit.asOwner(async (db) =>
      new Map((await db.query<{ org_id: string; party_id: string }>(
        'SELECT DISTINCT ON (m.org_id) m.org_id, u.party_id FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id ORDER BY m.org_id, m.id',
      )).rows.map((r) => [r.org_id, r.party_id])),
    );
    const hostRows = new Map<string, Map<string, CaseListRow>>();
    const hostView = async (orgId: string) => {
      if (!hostRows.has(orgId)) {
        const rows = await withTx({ kind: 'org', orgId, partyId: hostParty.get(orgId)! }, (tx) => loadCaseListRows(tx, NOW));
        hostRows.set(orgId, new Map(rows.map((r) => [r.id, r])));
      }
      return hostRows.get(orgId)!;
    };
    // 列只帶主辦組織的名稱，用名稱對回組織（示範種子的組織名稱不重複）
    const orgByName = await kit.asOwner(async (db) => {
      const { rows } = await db.query<{ id: string; name: string }>('SELECT id, name FROM control.orgs');
      expect(new Set(rows.map((r) => r.name)).size).toBe(rows.length);
      return new Map(rows.map((r) => [r.name, r.id]));
    });

    let compared = 0;
    const accountsWithOthers = new Set<string>();
    // 不同時寫成一行：帳號、案件種類與編號、兩邊的進度，與只有一邊有或狀態不同的項目，失敗訊息才看得出是哪一種差異
    const mismatches: string[] = [];
    for (const a of accounts) {
      const rows = await withTx({ kind: 'org', orgId: a.org_id, partyId: a.party_id }, (tx) => loadCaseListRows(tx, NOW));
      for (const row of rows) {
        const hostOrg = orgByName.get(row.host)!;
        if (hostOrg === a.org_id) continue;
        const host = (await hostView(hostOrg)).get(row.id);
        expect(host, row.id).toBeDefined();
        compared += 1;
        accountsWithOthers.add(a.email);
        if (JSON.stringify(signingView(row)) !== JSON.stringify(signingView(host!))) {
          const only = (from: CaseListRow, other: CaseListRow) =>
            from.documents.filter((d) => !other.documents.some((o) => o.title === d.title && o.status === d.status)).map((d) => `${d.title}:${d.status}`).join('、');
          mismatches.push(
            `${a.email} ${row.kind} ${row.id} 成員 ${row.progress.done}/${row.progress.total} 主辦 ${host!.progress.done}/${host!.progress.total}` +
              ` 只在成員：${only(row, host!) || '無'} 只在主辦：${only(host!, row) || '無'}`,
          );
        }
      }
    }
    expect(compared).toBeGreaterThan(0);
    expect(accountsWithOthers.size).toBeGreaterThan(1);
    expect(mismatches).toEqual([]);
  }, 300_000);

  it('屋主讀得到所有權部而且是共有的案件，主辦的業者也列出共有人同意書；業者仍讀不到名單', async () => {
    const owners = ['chen.ming@example.com', 'lin@example.com'];
    let checked = 0;
    for (const email of owners) {
      const who = await kit.asOwner(async (db) =>
        (await db.query<{ party_id: string; org_id: string; org_name: string }>(
          `SELECT u.party_id, m.org_id, o.name AS org_name FROM control.users u JOIN control.parties p ON p.id = u.party_id
             JOIN control.org_memberships m ON m.user_id = u.id JOIN control.orgs o ON o.id = m.org_id WHERE p.email = $1 ORDER BY m.id LIMIT 1`,
          [email],
        )).rows[0],
      );
      // 屋主自己讀所有權部（呼叫者視角的名單），找出別家主辦、標的是共有的案件
      const coOwned = await withTx({ kind: 'org', orgId: who.org_id, partyId: who.party_id }, async (tx) => {
        const rows = (await loadCaseListRows(tx, NOW)).filter((r) => r.kind !== 'sublease');
        const { rows: counts } = await tx.query<{ case_id: string; unit_id: string; n: number }>(
          `SELECT t.case_id, t.rental_unit_id AS unit_id, count(r.row_no)::int AS n
             FROM org.case_targets t LEFT JOIN LATERAL registry.get_ownership_roster(t.rental_unit_id) r ON true
            WHERE t.case_id = ANY($1::text[]) AND t.rental_unit_id IS NOT NULL GROUP BY t.case_id, t.rental_unit_id`,
          [rows.map((r) => r.id)],
        );
        return rows.filter((r) => r.host !== who.org_name && counts.some((c) => c.case_id === r.id && c.n > 1)).map((r) => ({ row: r, units: counts.filter((c) => c.case_id === r.id).map((c) => c.unit_id) }));
      });
      for (const { row, units } of coOwned) {
        const hostOrg = await kit.asOwner(async (db) => (await db.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [row.host])).rows[0].id);
        const hostParty = await kit.asOwner(async (db) =>
          (await db.query<{ party_id: string }>('SELECT u.party_id FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id WHERE m.org_id = $1 ORDER BY m.id LIMIT 1', [hostOrg])).rows[0].party_id,
        );
        await withTx({ kind: 'org', orgId: hostOrg, partyId: hostParty }, async (tx) => {
          const host = (await loadCaseListRows(tx, NOW)).find((r) => r.id === row.id)!;
          expect(host.documents.map((d) => d.title), row.id).toContain('共有人同意書');
          // 業者讀不到名單：同一個單位的所有權部對主辦的業者是零列
          for (const unitId of units) {
            const { rows } = await tx.query('SELECT * FROM registry.get_ownership_roster($1)', [unitId]);
            expect(rows, unitId).toEqual([]);
          }
        });
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
  }, 300_000);
});
