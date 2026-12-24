import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { createDottedSignProvider, type DottedSignRequest } from '../../signing-module/dottedsign-adapter';
import type { CaseCode } from '../mock-data/codes';
import type { SeedCtx } from '../mock-data/seed/ctx';
import { createSeedCtx, runMockSeedWith } from '../mock-data/seed/run';
import { runDemoBackfill, type BackfillReport } from './run';

// 補示範資料遇到 #1287 之前送出的業者合約（PR 1411 第二輪審查的必改 1）。
// 舊版的示範站：業者那一方的當事人欄位是簽署人的名字，沒有簽署人姓名（signatoryName），包租與轉租沒有包租業代表人姓名。
// 補資料把簽署中的合約撤回、複製、沿用交付日、重新送簽。送簽前會帶入公司登記名稱與簽署人姓名，內容改變時資料庫清空交付日，
// 所以複製時就要先帶入；包租與轉租缺代表人姓名時重新送簽一定被擋，撤回之前就要發現，不撤回。
// 情境（示範種子的案件）：M-04 委託管理、R-04 委託租賃有代表人姓名；P-04 包租、S-04 轉租沒有。
// 資料庫是 PGlite（app_rw，RLS 生效），點點簽用假的服務商。

const NOW = new Date();
const DAY = 86_400_000;

let taskNo = 7000;
const fakeRequest: DottedSignRequest = async (requestPath, init) => {
  const method = init?.method ?? 'GET';
  if (requestPath === '/v1/sign_tasks' && method === 'POST') return { data: { task_id: (taskNo += 1) } };
  if (requestPath === '/v1/sign_tasks/void') return { data: {} };
  // 額度查詢（#1445）：這個情境的沙盒往回 24 小時沒有任務，改送不受門檻限制。超過門檻的情境在 backfill.quota.test.ts
  if (requestPath.startsWith('/v1/sign_tasks/list')) return { data: { total_pages: 1, current_page: 1, tasks: [] } };
  throw new Error(`假的點點簽不認得：${method} ${requestPath}`);
};
const signingProvider = createDottedSignProvider({ request: fakeRequest, clientSecret: 'test-secret' });

interface ContractRow {
  id: string;
  status: string;
  contract_type: string;
  fields: Record<string, unknown>;
  review_delivered_on: string | null;
  derived_from: string | null;
}
interface Before {
  contractId: string;
  deliveredOn: string | null;
  /** 改回舊樣子之前的當事人名稱：新版種子帶入的公司登記名稱。 */
  registeredName: unknown;
}

let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let ctx: SeedCtx;
let first: BackfillReport;
let second: BackfillReport;
const before = new Map<CaseCode, Before>();

const orgIdOf = (code: CaseCode) => ctx.orgs.get(ctx.data.cases.find((c) => c.code === code)!.host)!.orgId;
const inHost = <T>(code: CaseCode, sql: string, params: unknown[]): Promise<T[]> => withTx({ kind: 'org', orgId: orgIdOf(code) }, async (tx) => (await tx.query<T>(sql, params)).rows);
const contractsOf = (code: CaseCode) =>
  inHost<ContractRow>(code, `SELECT id, status, contract_type, fields, review_delivered_on::text, derived_from FROM org.contracts WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) ORDER BY created_at, id`, [ctx.cases.get(code)!]);
const tasksOf = (code: CaseCode, contractId: string) =>
  inHost<{ provider: string; status: string }>(code, `SELECT provider, status FROM org.sign_tasks WHERE subject_type = 'contract' AND subject_id = $1 AND org_id = current_setting('app.org_id', true) ORDER BY created_at, id`, [contractId]);

/**
 * 把簽署中的合約改回 #1287 之前的樣子：當事人欄位是簽署人的名字，沒有簽署人姓名；包租與轉租沒有代表人姓名。
 * 簽署中的合約欄位由觸發器鎖住，測試以擁有者身分暫停觸發器改寫。
 */
async function toPre1287(orgId: string, contractId: string, type: string): Promise<void> {
  const mandatary = `fields #- '{mandatary,signatoryName}' || jsonb_build_object('mandataryName', fields #>> '{mandatary,signatoryName}')`;
  const sql: Record<string, string> = {
    management: mandatary,
    letting_mandate: mandatary,
    sublease: `fields #- '{terms,partyA,signatoryName}' #- '{terms,partyA,representative}' || jsonb_build_object('landlordName', fields #>> '{terms,partyA,signatoryName}')`,
    master_lease: `fields #- '{terms,partyB,signatoryName}' #- '{terms,partyB,representative}' || jsonb_build_object('tenantName', fields #>> '{terms,partyB,signatoryName}')`,
  };
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    await db.exec('ALTER TABLE org.contracts DISABLE TRIGGER USER');
    try {
      const updated = await db.query(`UPDATE org.contracts SET fields = ${sql[type]} WHERE id = $1`, [contractId]);
      expect(updated.affectedRows).toBe(1);
    } finally {
      await db.exec('ALTER TABLE org.contracts ENABLE TRIGGER USER');
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
}

const CODES: CaseCode[] = ['M-04', 'R-04', 'P-04', 'S-04'];

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-backfill-practice-'));
  store = createLocalFileStore(storeRoot);
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    // 舊版的示範站：模擬簽署服務商、前一天建的
    ctx = createSeedCtx({ now: new Date(NOW.getTime() - DAY), store });
    await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
    for (const code of CODES) {
      const signing = (await contractsOf(code)).find((c) => c.status.startsWith('awaiting_'))!;
      await toPre1287(orgIdOf(code), signing.id, signing.contract_type);
      before.set(code, { contractId: signing.id, deliveredOn: signing.review_delivered_on, registeredName: signing.fields.mandataryName });
    }
    first = await kit.asSeed(() => runDemoBackfill({ now: NOW, store, signingProvider }));
    second = await kit.asSeed(() => runDemoBackfill({ now: new Date(NOW.getTime() + 60_000), store, signingProvider }));
  } finally {
    spy.mockRestore();
  }
}, 600_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

describe('補示範資料：#1287 之前送出、有代表人姓名的委託管理與委託租賃', () => {
  it('前提：合約是舊的樣子（沒有簽署人姓名），而且記過交付日', async () => {
    for (const code of ['M-04', 'R-04'] as const) {
      const old = (await contractsOf(code)).find((c) => c.id === before.get(code)!.contractId)!;
      expect(old.fields.mandatary, code).not.toHaveProperty('signatoryName');
      expect(old.fields.mandataryName, code).not.toBe(before.get(code)!.registeredName);
      expect(before.get(code)!.deliveredOn, code).not.toBeNull();
    }
  });

  it('撤回、複製、沿用交付日、重新送簽成功：新合約在點點簽簽署中，交付日是撤回前的那一天', async () => {
    for (const code of ['M-04', 'R-04'] as const) {
      const rows = await contractsOf(code);
      const old = rows.find((c) => c.id === before.get(code)!.contractId)!;
      expect(old.status, code).toBe('voided');
      const copy = rows.find((c) => c.derived_from === old.id)!;
      expect(copy.status, code).toMatch(/^awaiting_/);
      expect(copy.review_delivered_on, code).toBe(before.get(code)!.deliveredOn);
      expect(await tasksOf(code, copy.id), code).toEqual([{ provider: 'dottedsign', status: 'in_progress' }]);
    }
  });

  it('送出的新合約帶入公司登記名稱與簽署人姓名', async () => {
    for (const code of ['M-04', 'R-04'] as const) {
      const copy = (await contractsOf(code)).find((c) => c.derived_from === before.get(code)!.contractId)!;
      expect((copy.fields.mandatary as { signatoryName?: string }).signatoryName, code).toBeTruthy();
      expect(copy.fields.mandataryName, code).toBe(before.get(code)!.registeredName);
    }
  });
});

describe('補示範資料：沒有包租業代表人姓名的包租與轉租', () => {
  it('不撤回：合約留在模擬服務商的簽署中，沒有複製出新草稿', async () => {
    for (const code of ['P-04', 'S-04'] as const) {
      const rows = await contractsOf(code);
      const old = rows.find((c) => c.id === before.get(code)!.contractId)!;
      expect(old.status, code).toMatch(/^awaiting_/);
      expect(rows.filter((c) => c.derived_from === old.id), code).toEqual([]);
      expect(await tasksOf(code, old.id), code).toEqual([{ provider: 'mock', status: 'in_progress' }]);
    }
  });

  it('記成略過，不記成失敗：回報有這一類的筆數，失敗是 0', () => {
    expect(first.skipped['包租業代表人姓名沒填，重新送簽會被擋下，沒有撤回']).toBe(2);
    expect(Object.keys(first.skipped).filter((reason) => reason.startsWith('重新送簽被擋下'))).toEqual([]);
    expect(first.failed).toBe(0);
  });
});

describe('補示範資料：跑第二次', () => {
  it('沒有失敗，略過的合約照樣略過，沒有要補的項目', () => {
    expect(second.failed).toBe(0);
    expect(second.skipped['包租業代表人姓名沒填，重新送簽會被擋下，沒有撤回']).toBe(2);
    expect(second.empty).toBe(true);
  });
});
