import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createContractSubscriber } from '../../contract-signing';
import { createCaseDocumentSubscriber } from '../../case-documents/subscriber';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/test-tx';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { createDottedSignProvider, type DottedSignRequest } from '../../signing-module/dottedsign-adapter';
import { createSigningModule } from '../../signing-module/module';
import { runMockSeed } from './seed/run';
import { unattendedOrg } from '../../pg/with-tx';

// 示範站在點點簽沙盒模式（live）下的種子（#973）。點點簽用假的服務商（不連真的沙盒）：
// 假的 request 記下每次呼叫，回傳遞增的任務編號與簽署連結。
// 規則：還在簽署中的文件，在 live 模式向點點簽建真的任務（服務商記成 dottedsign）；已完成的歷史照舊用模擬服務商。
// 沙盒無法替前面的簽署人簽，規格要求前面的人已簽的狀態不得建出來，逐項列在 blocked，畫面不做示範專用的標示。

const NOW = new Date();
const SANDBOX_REASON = '點點簽沙盒無法替前面的簽署人簽';

interface DsCall {
  path: string;
  method: string;
  body?: { stages?: { email: string }[] };
}

let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let first: Awaited<ReturnType<typeof runMockSeed>>;
let second: Awaited<ReturnType<typeof runMockSeed>>;
let thirdMock: Awaited<ReturnType<typeof runMockSeed>> | Error;
let callsAfterFirst = 0;
const calls: DsCall[] = [];

/** 假的點點簽 HTTP：建任務回遞增編號，簽署連結與作廢都成功。 */
const fakeRequest: DottedSignRequest = async (requestPath, init) => {
  const method = init?.method ?? 'GET';
  calls.push({ path: requestPath, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
  if (requestPath === '/v1/sign_tasks' && method === 'POST') return { data: { task_id: 9000 + calls.filter((c) => c.path === '/v1/sign_tasks').length } };
  if (requestPath.startsWith('/v1/sign_tasks/share_link')) return { data: { share_link: `https://sandbox.example/sign/${requestPath.match(/task_ids=(\d+)/)?.[1]}` } };
  if (requestPath === '/v1/sign_tasks/void') return { data: {} };
  throw new Error(`假的點點簽不認得：${method} ${requestPath}`);
};
const createdTasks = () => calls.filter((c) => c.path === '/v1/sign_tasks' && c.method === 'POST');

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-live-'));
  store = createLocalFileStore(storeRoot);
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const signingProvider = createDottedSignProvider({ request: fakeRequest, clientSecret: 'test-secret' });
    first = await kit.asSeed(() => runMockSeed({ now: NOW, store, signingProvider }));
    callsAfterFirst = createdTasks().length;
    second = await kit.asSeed(() => runMockSeed({ now: new Date(NOW.getTime() + 60_000), store, signingProvider }));
    // 同一個資料庫換成 mock 模式重跑：沙盒任務不得被代簽
    thirdMock = await kit.asSeed(() => runMockSeed({ now: new Date(NOW.getTime() + 120_000), store })).catch((e: Error) => e);
  } finally {
    spy.mockRestore();
  }
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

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

type TaskRow = { subject_type: string; subject_id: string; provider: string; status: string; signed: number; total: number };
const taskRows = () =>
  inEveryOrg<TaskRow>(
    `SELECT t.subject_type, t.subject_id, t.provider, t.status,
            (SELECT count(*)::int FROM org.signers g WHERE g.sign_task_id = t.id AND g.status = 'signed') AS signed,
            (SELECT count(*)::int FROM org.signers g WHERE g.sign_task_id = t.id) AS total
       FROM org.sign_tasks t WHERE t.org_id = current_setting('app.org_id', true)`,
  );

describe('live 模式的種子：簽署中的文件改建點點簽任務（#973）', () => {
  it('簽署中的文件（合約、附件二）都是點點簽任務，服務商記成 dottedsign；已完成的歷史仍是模擬服務商', async () => {
    const rows = await taskRows();
    const inProgress = rows.filter((r) => r.status === 'in_progress');
    expect(inProgress.length).toBeGreaterThan(0);
    expect(inProgress.filter((r) => r.provider !== 'dottedsign')).toEqual([]);
    expect(inProgress.some((r) => r.subject_type === 'contract')).toBe(true);
    // 包租 P-04 的附件二與契約書同一個動作送出，也是點點簽任務
    expect(inProgress.some((r) => r.subject_type === 'sublease_consent')).toBe(true);
    const completed = rows.filter((r) => r.status === 'completed');
    expect(completed.length).toBeGreaterThan(0);
    expect(completed.filter((r) => r.provider !== 'mock')).toEqual([]);
    // 每個點點簽任務都真的向（假的）點點簽建過一次
    expect(createdTasks()).toHaveLength(inProgress.length);
  });

  it('簽署中的合約數與案件的簽署中數相同：R-04 一類的案件沒有被漏掉', async () => {
    const signingContracts = await inEveryOrg<{ id: string }>(`SELECT id FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND status IN ('awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord')`);
    const tasks = (await taskRows()).filter((r) => r.status === 'in_progress' && r.subject_type === 'contract');
    expect(tasks.map((t) => t.subject_id).sort()).toEqual(signingContracts.map((c) => c.id).sort());
  });

  it('示範站上對這些文件按「取得簽署連結」拿得到連結（網站的簽署模組，點點簽用假的服務商）', async () => {
    const providerForSite = createDottedSignProvider({ request: fakeRequest, clientSecret: 'test-secret' });
    const tasks = (await taskRows()).filter((r) => r.status === 'in_progress');
    expect(tasks.length).toBeGreaterThan(0);
    const orgIds = new Map<string, string>();
    for (const t of await inEveryOrg<{ id: string }>('SELECT id FROM org.sign_tasks')) orgIds.set(t.id, t.orgId);
    for (const task of tasks) {
      const site = createSigningModule({
        provider: providerForSite,
        subscribers: {
          contract: createContractSubscriber(),
          sublease_consent: createCaseDocumentSubscriber('sublease_consent'),
        },
        files: store,
        db: {
          requestOrg: async () => unattendedOrg(task.orgId),
          inOrg: (c, fn) => withTx(c, fn),
          inControl: (fn) => withTx({ kind: 'control' }, fn),
        },
      });
      const result = await site.getSignLink({ type: task.subject_type as 'contract' | 'sublease_consent', id: task.subject_id });
      expect(result.url, `${task.subject_type} ${task.subject_id}`).toMatch(/^https:\/\/sandbox\.example\/sign\/\d+$/);
    }
    expect(orgIds.size).toBeGreaterThan(0);
  });

  it('沙盒的任務沒有任何簽署人已簽；簽署中的案件輪到的都是第一位，沒有沙盒做不到的項目', async () => {
    const tasks = (await taskRows()).filter((r) => r.status === 'in_progress');
    expect(tasks.filter((t) => t.signed !== 0)).toEqual([]);
    const sandboxBlocked = first.filter((s) => s.result === 'blocked' && s.reason?.includes(SANDBOX_REASON));
    // R-04、M-04、P-04 輪到的組織（#937），L-04、S-04 輪到的承租人與次承租人（#1231），都是第一位簽署人，沙盒做得到
    expect(sandboxBlocked).toEqual([]);
  });

  it('L-04：被拒簽的第一份是歷史，用模擬服務商；重送的那一份是點點簽任務，只建一次（#1231）', async () => {
    const rows = await inEveryOrg<{ provider: string; status: string; reason: string | null }>(
      `SELECT t.provider, t.status, c.declined_reason AS reason FROM org.sign_tasks t JOIN org.contracts c ON c.id = t.subject_id
        WHERE c.org_id = current_setting('app.org_id', true) AND c.fields->>'tenantName' = '許志偉' ORDER BY t.created_at`,
    );
    expect(rows.map(({ provider, status, reason }) => ({ provider, status, reason }))).toEqual([
      { provider: 'mock', status: 'declined', reason: '租金打錯成 15,000' },
      { provider: 'dottedsign', status: 'in_progress', reason: null },
    ]);
  });

  it('種子跑兩次，第二次不重複建立點點簽任務，也不新增任何資料', () => {
    expect(createdTasks().length).toBe(callsAfterFirst);
    expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
    const blockedOf = (steps: typeof first) => steps.filter((s) => s.result === 'blocked').map((s) => s.step);
    expect(blockedOf(second)).toEqual(blockedOf(first));
  });
});

describe('同一個資料庫先 live 後 mock 重跑（#973 審查）', () => {
  it('重跑不出錯，點點簽任務維持沒有人已簽，服務商不變', async () => {
    expect(thirdMock).not.toBeInstanceOf(Error);
    const inProgress = (await taskRows()).filter((r) => r.status === 'in_progress');
    expect(inProgress.length).toBeGreaterThan(0);
    expect(inProgress.filter((r) => r.provider !== 'dottedsign' || r.signed !== 0)).toEqual([]);
    expect(createdTasks().length).toBe(callsAfterFirst);
  });
});

describe('畫面不得有示範專用的標示（docs/agents/ui.md 規則第 2 條）', () => {
  it('src/app 與 src/components 的畫面沒有「示範資料，無法簽署」一類的標示', () => {
    const roots = ['src/app', 'src/components'].map((r) => path.join(process.cwd(), r));
    const hits: string[] = [];
    for (const root of roots) {
      for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.(tsx|ts)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
        const file = path.join(entry.parentPath, entry.name);
        if (/示範資料，無法簽署|示範資料無法簽署|demoUnsignable/.test(fs.readFileSync(file, 'utf8'))) hits.push(path.relative(process.cwd(), file));
      }
    }
    expect(hits).toEqual([]);
  });
});
