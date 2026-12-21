import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { completeLogin, requestLoginCode, resolveRequestContext } from '../auth/login-flow';
import { Unauthenticated } from '../request-context';
import type { FileStore } from '../file-store';
import { createLocalFileStore } from '../file-store/local-file-store';
import { createMockMailer } from '../mailer/mock-mailer';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { demoLoginAccounts } from './login-accounts';
import { loginAccountProblems, type LoginIdentityKind } from './login-accounts-check';
import { ACCOUNTS } from './mock-data/organizations';
import { createSeedCtx, runMockSeedWith } from './mock-data/seed/run';

// 登入頁的示範帳號清單與實際帳號一致（#1132）：用種子建好的資料庫，清單上每個帳號都走真實的登入流程，
// 登入後必須有身分；標為平台營運者的帳號必須有營運者身分並能通過設計系統展示站的權限判斷。
// 種子只做到組織與成員（帳號、營運者、組織、成員都在這之前建好），比照 acceptance-org.test.ts。

const cookieStore = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'rp_session' && cookieStore.value !== undefined ? { name, value: cookieStore.value } : undefined),
  }),
}));
vi.mock('next/server', () => ({ connection: async () => undefined }));

const { requestContext } = await import('../current-request-context');
const { designSystemAccess } = await import('../design-system/load');

const NOW = new Date();
let kit: RouteDb;
let storeRoot: string;
let store: FileStore;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'login-accounts-seed-'));
  store = createLocalFileStore(storeRoot);
  const ctx = createSeedCtx({ now: NOW, store });
  await kit.asSeed(() => runMockSeedWith(ctx, { upTo: 'memberships' }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

/** 走真實的登入流程（驗證碼、成員資格重查），回傳 token。環境變數不給：身分只能來自種子建好的資料。 */
const tokens = new Map<string, string | null>();
/** 驗證碼有發送頻率限制，所以每個帳號只登入一次，其他測試沿用同一個 session。 */
async function loginToken(email: string): Promise<string | null> {
  if (!tokens.has(email)) tokens.set(email, await login(email));
  return tokens.get(email) ?? null;
}

async function login(email: string): Promise<string | null> {
  const mailer = createMockMailer();
  const deps = { now: new Date(), secret: 'test-secret', mailer, env: {} };
  await requestLoginCode(email, deps);
  const code = mailer.sent.at(-1)?.text.match(/\d{6}/)?.[0];
  if (!code) return null;
  const result = await completeLogin(email, code, deps);
  return result.status === 'ok' ? result.token : null;
}

async function identityKindOf(email: string): Promise<LoginIdentityKind> {
  const token = await loginToken(email);
  if (!token) return 'none';
  try {
    return (await resolveRequestContext(token, new Date(), 'login-accounts-check')).kind === 'operator' ? 'operator' : 'org';
  } catch (error) {
    if (error instanceof Unauthenticated) return 'none';
    throw error;
  }
}

const expectations = () => demoLoginAccounts().map((a) => ({ email: a.email, operator: ACCOUNTS.some((x) => x.email === a.email && 'operator' in x && Boolean(x.operator)) }));

describe('登入頁示範帳號清單與種子建好的帳號一致', () => {
  it('清單上每個帳號都能登入、有身分，身分種類和帳號定義相符', async () => {
    expect(await loginAccountProblems(expectations(), identityKindOf)).toEqual([]);
  }, 120_000);

  it('清單有平台營運者與組織成員兩種帳號（測試沒有只驗到一種）', () => {
    const list = expectations();
    expect(list.some((a) => a.operator)).toBe(true);
    expect(list.some((a) => !a.operator)).toBe(true);
  });

  it('標為平台營運者的帳號能通過設計系統展示站的權限判斷，其餘帳號不能', async () => {
    for (const { email, operator } of expectations()) {
      cookieStore.value = (await loginToken(email)) ?? undefined;
      expect(await designSystemAccess(), email).toBe(operator ? 'ok' : 'forbidden');
    }
  }, 120_000);

  it('requestContext 與 resolveRequestContext 一致：營運者帳號的脈絡是 operator', async () => {
    const operator = expectations().find((a) => a.operator)!;
    cookieStore.value = (await loginToken(operator.email)) ?? undefined;
    expect((await requestContext()).kind).toBe('operator');
  });
});
