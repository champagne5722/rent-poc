import { NextRequest } from 'next/server';
import { expect } from 'vitest';
import { listPeriods } from '@/lib/case-ledger';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { activateCase } from '@/lib/case-store/entry-test-kit';
import { taiwanDate } from '@/lib/cases';
import { addDays } from '@/lib/contracts/renewal-draft';
import { runScanTimers } from '@/lib/jobs/scan-timers';
import { timerRegistry } from '@/lib/jobs/timers';
import { confirmReceipt } from '@/lib/ledger/receipts';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { registerPaymentAccount } from '@/lib/payment-accounts';
import { withTx } from '@/lib/pg/database';
import { TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { openSignedCaseLedger } from '@/lib/pg/signed-contract-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST as send } from '../contracts/[id]/send/route';
import { POST as postContract } from '../contracts/route';
import { POST as mockAdvance } from '../mock/advance/route';
import { POST as postRenewal } from './[id]/renewal/route';

// 續約結束上一件的測試共用的資料準備（#1557）。只給測試用。
// PGlite 的路由測試（case-renewal-settlement.route.test.ts）與真實 PostgreSQL 的並行測試（case-renewal-settlement.pg.test.ts）都用它，
// 兩邊建出來的案件走同一條路：建約、續約、送簽與簽完都呼叫正式的 route。
// 呼叫的測試檔必須自己 vi.mock '@/lib/db'（DATA_DIR）與 '@/lib/current-request-context'，並且已經指定是誰送出的。

export const TENANT = { tenantName: '王小明', tenantEmail: 'tenant@example.com' };
export const DEPOSIT = 40_000;
export const RENT = 20_000;

export interface Seeded {
  sourceId: string;
  renewalId: string;
  renewalContractId: string;
  propertyId: string;
  /** 上一件登錄入帳用的收款帳戶。 */
  accountId: string;
  /** 新約起租日。 */
  start: string;
}

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

export const ids = (id: string) => ({ params: Promise.resolve({ id }) });
export const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
export const req = (method = 'GET', body?: unknown) => new NextRequest('http://localhost/api/x', { method, body: body === undefined ? undefined : JSON.stringify(body) });
export const today = () => taiwanDate(new Date());

/** 管理連線：PGlite 與 pg 的 Client 都有這個形狀。 */
interface OwnerDb {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface SeedOptions {
  /** 登錄多少押金。0 是沒有登錄過。 */
  deposit?: number;
  /** 上一件的租金少收多少。0 是剛好收足。 */
  rentShort?: number;
}

/** kit 只用到組織與管理連線，所以 PGlite 的 RouteDb 與真實 PostgreSQL 的替身都能傳。 */
export function renewalRouteKit(getKit: () => Pick<RouteDb, 'orgA' | 'asOwner'>) {
  const kit = () => getKit() as RouteDb;
  const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit().orgA, partyId: TEST_PARTY_ID }, fn);
  const ownerSql = (sql: string, params: unknown[] = []) =>
    kit().asOwner(async (db) => {
      const owner = db as unknown as OwnerDb;
      await owner.query(`SELECT set_config('app.org_id', $1, false)`, [kit().orgA]);
      try {
        return (await owner.query(sql, params)).rows;
      } finally {
        await owner.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });

  /** 上一件案件（生效中），與它的續約草稿。續約的起租日是上一件迄日的隔天。 */
  async function seed(startIn: number, options: SeedOptions = {}): Promise<Seeded> {
    const deposit = options.deposit ?? DEPOSIT;
    const start = addDays(today(), startIn);
    const term = { startDate: addDays(start, -90), endDate: addDays(start, -1) };
    const propertyId = await createPropertyAt(kit(), 'verified', { orgId: kit().orgA });
    const created = await postContract(req('POST', { property_id: propertyId, case_kind: 'lease' }));
    expect(created.status).toBe(201);
    const { id: contractId, case_id: sourceId } = (await json(created)).data as { id: string; case_id: string };
    await ownerSql(`UPDATE org.contracts SET fields = fields || $2::jsonb WHERE id = $1`, [contractId, JSON.stringify({ ...TENANT, rent: RENT, deposit: DEPOSIT, ...term })]);
    await inA(async (tx) => {
      await insertCaseMember(tx, sourceId, { partyId: await findOrCreateParty(tx, TENANT.tenantEmail, TENANT.tenantName), relation: 'lessee' }, new Date());
    });
    await activateCase(kit(), kit().orgA, sourceId, term);
    // 入帳日的下限看簽約日（#1721）：上一件的合約先簽完再開帳，和正式流程的結果相同
    const opened = await inA((tx) => openSignedCaseLedger(tx, sourceId, { deposit: DEPOSIT, ...term, payDay: 5, rent: RENT }));
    if (!opened.opened) throw new Error('開帳務失敗');
    const account = await inA((tx) => registerPaymentAccount(tx, { name: '收租帳戶', holderKind: 'other', holderName: '測試屋主', method: 'bank', bankCode: '812', accountLast4: '0123' }, null));
    if (!account.ok) throw new Error('登錄收款帳戶失敗');
    const receive = async (purpose: 'rent' | 'security_deposit', amount: number) => {
      const result = await inA((tx) =>
        confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId: sourceId, purpose, amount, valueDate: today(), paymentAccountId: account.id, recordedByPartyId: TEST_PARTY_ID, onBehalf: false }),
      );
      if (!result.ok) throw new Error(JSON.stringify(result.failure));
    };
    // 剛好收足，最後不滿一個月的那一期照比例；多收會變成預收租金，系統就不會自動結束
    const owed = await inA(async (tx) => (await listPeriods(tx, sourceId)).reduce((sum, p) => sum + p.amount, 0));
    await receive('rent', owed - (options.rentShort ?? 0));
    if (deposit > 0) await receive('security_deposit', deposit);

    const renewed = await postRenewal(req('POST'), ids(sourceId));
    expect(renewed.status, await renewed.clone().text()).toBe(201);
    const { case_id: renewalId, contract_id: renewalContractId } = (await json(renewed)).data as { case_id: string; contract_id: string };
    return { sourceId, renewalId, renewalContractId, propertyId, accountId: account.id, start };
  }

  /** 續約契約送簽，走真正的 route。回來時還沒有人簽。 */
  async function sendForSigning(s: Seeded): Promise<void> {
    const [{ fields }] = (await ownerSql('SELECT fields FROM org.contracts WHERE id = $1', [s.renewalContractId])) as { fields: Record<string, unknown> }[];
    expect((await putContract(req('PUT', { fields, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ids(s.renewalContractId))).status).toBe(200);
    await deliverDraft(s.renewalContractId);
    const sent = await send(req('POST', { method: 'online' }), ids(s.renewalContractId));
    expect(sent.status, await sent.clone().text()).toBe(200);
  }

  /** 簽署服務回報一個事件（mock 模式，和真的 webhook 走同一套轉移）。回 HTTP 狀態。 */
  const advance = async (s: Seeded, event: 'signed' | 'completed') => (await mockAdvance(req('POST', { contract_id: s.renewalContractId, event }))).status;

  /** 續約契約送簽並由雙方簽完。 */
  async function sign(s: Seeded): Promise<void> {
    await sendForSigning(s);
    for (const event of ['signed', 'completed'] as const) expect(await advance(s, event)).toBe(200);
  }

  /**
   * 起租日到了的樣子：把兩件的租期往前移 days 天，等於過了這麼多天。
   * 先移上一件，再移續約案件：同一個租賃單位的租期不得重疊。上一件的應收期別一起移，期別才蓋得滿移動後的租期。
   */
  async function shiftEarlier(s: Seeded, days: number): Promise<void> {
    for (const id of [s.sourceId, s.renewalId]) await ownerSql(`UPDATE org.cases SET term_start = term_start - $2::int, term_end = term_end - $2::int WHERE id = $1`, [id, days]);
    await ownerSql('ALTER TABLE org.receivable_periods DISABLE TRIGGER USER');
    await ownerSql(`UPDATE org.receivable_periods SET period_start = period_start - $2::int, period_end = period_end - $2::int, due_date = due_date - $2::int WHERE case_id = $1`, [s.sourceId, days]);
    await ownerSql('ALTER TABLE org.receivable_periods ENABLE TRIGGER USER');
  }

  /** 每日排程：正式的計時器註冊處配 runScanTimers，和 /api/internal/jobs/scan-timers 驗證身分之後呼叫的是同一個函式。 */
  const daily = (day = today()) => runScanTimers(timerRegistry, { today: day, limit: 100 });

  return { inA, ownerSql, seed, sendForSigning, advance, sign, shiftEarlier, daily };
}
