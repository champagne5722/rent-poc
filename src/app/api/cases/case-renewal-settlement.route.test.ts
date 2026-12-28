import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openCaseLedger } from '@/lib/case-ledger';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { addDays } from '@/lib/contracts/renewal-draft';
import { DATA_DIR } from '@/lib/db';
import { confirmReceipt } from '@/lib/ledger/receipts';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getCaseHistory } from '../properties/[id]/case-history/route';
import { GET as getLedger } from './[id]/ledger/route';
import { DEPOSIT, ids, json, renewalRouteKit, RENT, req, today } from './case-renewal-settlement-test-kit';
import { GET as getCases } from './route';

// 新約起租日到了，上一件案件自動結束並轉入押金（#1557，規格 #1553）。
// 接縫是真正的入口：每日排程（runScanTimers 配正式的註冊處）與簽完的回報；看的是案件詳情、案件列表、帳務 API 與租賃單位履歷的回應。
// 規則的細節在 src/lib/case-store/renewal-settlement-suite.ts；走這些入口的並行在 case-renewal-settlement.pg.test.ts（真實 PostgreSQL）。
// 資料準備在 case-renewal-settlement-test-kit.ts，兩個檔共用。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-renewal-settlement-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const { inA, seed: seedPair, sign, shiftEarlier, daily } = renewalRouteKit(() => kit);
/** 上一件案件（生效中、租金收足），與它的續約草稿。 */
const seed = (startIn: number, deposit = DEPOSIT) => seedPair(startIn, { deposit });

async function detail(caseId: string) {
  const loaded = await loadCaseDetailNext(caseId, new Date());
  if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
  return loaded.detail;
}
const ledger = async (caseId: string) => (await json(await getLedger(req(), ids(caseId)))).data;

describe('簽完時起租日已過', () => {
  it('當下就結束上一件，押金轉入續約案件', async () => {
    const s = await seed(-3);
    await sign(s);
    expect((await detail(s.renewalId)).state).toBe('active');
    expect(await detail(s.sourceId)).toMatchObject({ state: 'closed', endSource: 'renewal' });
    expect(await ledger(s.renewalId)).toMatchObject({ depositBalance: DEPOSIT, depositCollected: DEPOSIT });
    expect(await ledger(s.sourceId)).toMatchObject({ depositBalance: 0 });
    // 之後的每日排程不再做一次
    await daily();
    const closed = await inA(async (tx) => (await tx.query(`SELECT 1 FROM org.case_events WHERE case_id = $1 AND type = 'closed'`, [s.sourceId])).rows);
    expect(closed).toHaveLength(1);
  });

  it('案件列表與租賃單位履歷：結束原因是續約，履歷的結束日期是新約起租日，不是簽完的那一天', async () => {
    const s = await seed(-3);
    await sign(s);
    const rows = (await json(await getCases(new NextRequest('http://localhost/api/cases')))).data as { id: string; endSource?: unknown }[];
    expect(rows.find((r) => r.id === s.sourceId)?.endSource).toBe('renewal');
    const history = (await json(await getCaseHistory(req(), ids(s.propertyId)))).data as Record<string, unknown>[];
    expect(JSON.stringify(history)).toContain(s.start);
    const [row] = (await kit.asOwner(async (db) => (await db.query(`SELECT end_reason, to_char(ended_on, 'YYYY-MM-DD') AS ended_on FROM registry.rental_unit_history WHERE case_id = $1`, [s.sourceId])).rows)) as Record<string, unknown>[];
    expect(row).toEqual({ end_reason: 'renewal', ended_on: s.start });
  });
});

describe('簽完時起租日還沒到，由每日排程處理', () => {
  it('起租日前不結束；到了那一天結束', async () => {
    const s = await seed(5);
    await sign(s);
    await daily();
    expect((await detail(s.sourceId)).state).toBe('active');
    // 起租日到了的樣子：把兩件的租期往前移，等於過了 5 天
    await shiftEarlier(s, 5);
    const result = await daily();
    expect(result.failures).toEqual([]);
    expect(await detail(s.sourceId)).toMatchObject({ state: 'closed', endSource: 'renewal' });
    expect(await ledger(s.renewalId)).toMatchObject({ depositBalance: DEPOSIT });
  });
});

describe('上一件沒有登錄過押金', () => {
  it('照樣結束；續約案件的下一步提醒登錄，登錄之後提醒消失', async () => {
    const s = await seed(0, 0);
    await sign(s);
    expect((await detail(s.sourceId)).state).toBe('closed');
    const before = await detail(s.renewalId);
    expect(before.renewal?.depositToRecord).toBe(true);
    expect(before.nextStep).toMatchObject({ tone: 'warning', headline: expect.stringContaining('登錄') });
    const [{ id: accountId }] = await inA(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.payment_accounts WHERE name = '收租帳戶'`)).rows);
    const recorded = await inA((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId: s.renewalId, purpose: 'security_deposit', amount: DEPOSIT, valueDate: today(), paymentAccountId: accountId, recordedByPartyId: TEST_PARTY_ID, onBehalf: false }),
    );
    expect(recorded.ok).toBe(true);
    const after = await detail(s.renewalId);
    expect(after.renewal?.depositToRecord).toBe(false);
    expect(after.nextStep.headline).not.toContain('沒有押金轉入');
  });
});

describe('續約案件已登錄押金，上一件也還有押金', () => {
  it('每日排程不結束也不轉，請屋主核對一次；隔天再跑不重複通知', async () => {
    const s = await seed(0);
    // 上線前的樣子：簽完時還沒有自動結束，屋主自己在續約案件登錄了押金
    const [{ id: accountId }] = await inA(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.payment_accounts WHERE name = '收租帳戶'`)).rows);
    await inA((tx) => openCaseLedger(tx, s.renewalId, { deposit: DEPOSIT, startDate: s.start, endDate: addDays(s.start, 364), payDay: 5, rent: RENT }));
    const recorded = await inA((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId: s.renewalId, purpose: 'security_deposit', amount: DEPOSIT, valueDate: today(), paymentAccountId: accountId, recordedByPartyId: TEST_PARTY_ID, onBehalf: false }),
    );
    expect(recorded.ok).toBe(true);
    await sign(s);
    for (const day of [today(), addDays(today(), 1)]) expect((await daily(day)).failures).toEqual([]);
    expect((await detail(s.sourceId)).state).toBe('active');
    expect(await ledger(s.sourceId)).toMatchObject({ depositBalance: DEPOSIT });
    expect(await ledger(s.renewalId)).toMatchObject({ depositBalance: DEPOSIT });
    const notices = await inA(async (tx) => (await tx.query(`SELECT 1 FROM org.notifications WHERE kind = 'case.renewal_on_hold'`)).rows);
    expect(notices).toHaveLength(1);
  });
});
