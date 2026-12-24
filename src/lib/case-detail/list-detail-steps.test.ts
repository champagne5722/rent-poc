import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadCaseListRows } from '../case-list/db-rows';
import { createLocalFileStore } from '../file-store/local-file-store';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { readCaseDetail } from './load';

// #1052：案件詳情的步驟與下一步，和案件列表讀同一組事實（case-store/gate-facts 的 loadCoOwnerConsentMet、loadPrerequisites）。
// 用種子資料庫，以各帳號登入的身分，逐件案件比對列表那一列與詳情的步驟、到簽約的進度與被擋住的前提。
const NOW = new Date();
let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'case-detail-steps-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }, { upTo: 'cases_downstream' }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

async function inOrgOf<T>(email: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  const who = await kit.asOwner(async (db) =>
    (await db.query<{ party_id: string; org_id: string }>(
      `SELECT u.party_id, m.org_id FROM control.users u JOIN control.parties p ON p.id = u.party_id JOIN control.org_memberships m ON m.user_id = u.id WHERE p.email = $1 ORDER BY m.id LIMIT 1`,
      [email],
    )).rows[0],
  );
  return withTx({ kind: 'org', orgId: who.org_id, partyId: who.party_id }, fn);
}

describe('案件列表與案件詳情的步驟相同', () => {
  for (const email of ['a.admin@example.com', 'b.admin@example.com', 'c.admin@example.com', 'd.admin@example.com']) {
    it(`${email} 主辦的每一件案件：步驟、到簽約的進度、被擋住的前提一致`, async () => {
      const compared = await inOrgOf(email, async (tx) => {
        const rows = await loadCaseListRows(tx, NOW);
        const out: Array<{ id: string; list: unknown; detail: unknown }> = [];
        for (const row of rows) {
          const detail = await readCaseDetail(tx, { caseId: row.id, now: NOW });
          expect(detail, row.id).not.toBeNull();
          if (detail!.scope !== 'host') continue;
          out.push({
            id: row.id,
            list: { step: row.step, progress: row.progress, blockedBy: row.blockedBy },
            // 前提只在生效之前擋住案件（deriveBlockers），所以只比對草稿與簽署中
            detail: { step: detail!.step, progress: detail!.progress, blockedBy: detail!.state === 'draft' || detail!.state === 'signing' ? detail!.prerequisites.filter((p) => !p.effective).map((p) => p.caseName) : [] },
          });
        }
        return out;
      });
      expect(compared.length).toBeGreaterThan(0);
      for (const c of compared) expect(c.detail, c.id).toEqual(c.list);
    });
  }
});

describe('共有的案件：主辦組織的案件詳情和屋主讀到的項目數相同（#1378）', () => {
  it('屋主列出共有人同意書的別家主辦案件，主辦組織的詳情也列出，到簽約的進度相同', async () => {
    // 屋主自己的組織名稱從資料庫讀，不寫死：種子改名時這個測試不受影響
    const ownOrg = await inOrgOf('chen.ming@example.com', async (tx) =>
      (await tx.query<{ name: string }>(`SELECT o.name FROM control.orgs o WHERE o.id = current_setting('app.org_id', true)`)).rows[0].name,
    );
    const ownerRows = (await inOrgOf('chen.ming@example.com', (tx) => loadCaseListRows(tx, NOW))).filter(
      (r) => r.host !== ownOrg && r.documents.some((d) => d.title === '共有人同意書'),
    );
    expect(ownerRows.length).toBeGreaterThan(0);
    for (const row of ownerRows) {
      const hostEmail = await kit.asOwner(async (db) =>
        (await db.query<{ email: string }>(
          `SELECT p.email FROM control.orgs o JOIN control.org_memberships m ON m.org_id = o.id JOIN control.users u ON u.id = m.user_id
             JOIN control.parties p ON p.id = u.party_id WHERE o.name = $1 ORDER BY m.id LIMIT 1`,
          [row.host],
        )).rows[0].email,
      );
      const detail = await inOrgOf(hostEmail, (tx) => readCaseDetail(tx, { caseId: row.id, now: NOW }));
      expect(detail?.scope, row.id).toBe('host');
      const items = [...detail!.signingItems, ...detail!.otherItems].filter((i) => i.status !== 'not_applicable');
      expect(items.map((i) => i.title), row.id).toContain('共有人同意書');
      expect(detail!.progress, row.id).toEqual(row.progress);
    }
  });
});
