import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createContractSubscriber } from '../../contract-signing';
import { getContract } from '../../contracts';
import { refreshFieldsForSend } from '../../contracts/send-check';
import { sendContractForSigning } from '../../contracts/send';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/test-tx';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { createMockProvider } from '../../signing-module/mock-adapter';
import { createSigningModule } from '../../signing-module/module';
import { ACCEPTANCE_ORG_NAME, seedAcceptance } from './seed/acceptance';
import { createSeedCtx, runMockSeedWith, taipeiDate } from './seed/run';

// 部署 #1286（PR 1368）之後示範站的部署後驗收送簽失敗：「無法送簽：請先記錄交付契約全文的日期」。
// 示範站的驗收合約是舊版種子建的：出租人印謄本的遮罩姓名「周○生」，交付日已記錄。0461 把送件的姓名改成「周文生」，
// 但沒有改契約草稿；送簽前重新帶入核對過的姓名，內容改變，資料庫清空交付日，送簽被擋下。
// 測試先用現在的種子建驗收合約，再把出租人姓名改回舊版的樣子（交付日不動），重現示範站的資料。
// 這個修正不改既有資料：補示範資料把交付日被清空、而且改動日晚於種子要記的交付日的草稿當成用掉的，另建新的（seed/acceptance.ts）。
// 每個測試各自重建資料庫並補到 3 份，不用前一個測試留下的資料（#1435）。

const NOW = new Date();
let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let tick = 0;

/** 下一次 seed() 用的時間，以及它要記的交付日（種子記 9 天前的台北日期）。 */
const nextNow = () => new Date(NOW.getTime() + tick + 60_000);
const nextDeliveredOn = () => taipeiDate(new Date(nextNow().getTime() - 9 * 24 * 60 * 60 * 1000));

async function seed(target: number) {
  tick += 60_000;
  const ctx = createSeedCtx({ now: new Date(NOW.getTime() + tick), store });
  return kit.asSeed(async () => {
    await runMockSeedWith(ctx, { upTo: 'memberships' });
    return seedAcceptance(ctx, target);
  });
}

const orgId = () => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [ACCEPTANCE_ORG_NAME])).rows[0].id);
async function orgCtx() {
  const id = await orgId();
  const party = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ party_id: string }>(`SELECT u.party_id FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id WHERE m.org_id = $1 LIMIT 1`, [id])).rows[0].party_id);
  return { kind: 'org' as const, orgId: id, partyId: party, role: 'admin' as const };
}
async function inOrg<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return withTx(await orgCtx(), async (tx) => (await tx.query<T>(sql, params)).rows);
}
const delivered = () => inOrg<{ id: string }>(`SELECT id FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND status = 'draft' AND review_delivered_on IS NOT NULL ORDER BY id`);

/** 把已交付的驗收草稿改回舊版的樣子：出租人印遮罩姓名，交付日照舊。只有測試這樣寫（繞過觸發器）。 */
async function makeLegacy(ids: readonly string[]) {
  await kit.asOwner(async (db) => {
    await db.exec('ALTER TABLE org.contracts DISABLE TRIGGER contracts_review_delivery_guard');
    try {
      const id = await orgId();
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [id]);
      await db.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{landlordName}', to_jsonb('周○生'::text)) WHERE id = ANY($1)`, [ids]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    } finally {
      await db.exec('ALTER TABLE org.contracts ENABLE TRIGGER contracts_review_delivery_guard');
    }
  });
}

async function send(id: string) {
  const ctx = await orgCtx();
  const signing = createSigningModule({
    provider: createMockProvider({}),
    subscribers: { contract: createContractSubscriber({}) },
    files: store,
    db: { requestOrg: async () => ctx, inOrg: (c, fn) => withTx(c, fn), inControl: (fn) => withTx({ kind: 'control' }, fn) },
  });
  return sendContractForSigning({ inOrg: (fn) => withTx(ctx, fn), signing }, id, 'online');
}

type Row = { landlord: string; delivered: string | null; changed: string | null };
const ROW_SQL = `SELECT fields->>'landlordName' AS landlord, review_delivered_on::text AS delivered, changed_after_delivery_on::text AS changed FROM org.contracts WHERE id = $1`;
const row = async (id: string) => (await inOrg<Row>(ROW_SQL, [id]))[0];

beforeAll(async () => {
  kit = await setupRouteDb();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-stale-owner-'));
  store = createLocalFileStore(storeRoot);
}, 300_000);
beforeEach(async () => {
  await kit.reset();
  await seed(3);
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

/** 一份草稿整列的內容（含狀態、欄位、各日期），用來比對補示範資料前後有沒有被動過。 */
const snapshot = async (id: string) => (await inOrg<{ c: unknown }>(`SELECT to_jsonb(c) AS c FROM org.contracts c WHERE id = $1`, [id]))[0].c;

/** 把一份已交付的驗收草稿做成示範站的樣子：出租人印遮罩姓名，送簽被擋、交付日被清空。回傳三份草稿的編號，第一份是被清空的。 */
async function makeStale(): Promise<string[]> {
  const ids = (await delivered()).map((r) => r.id);
  expect(ids).toHaveLength(3);
  await makeLegacy(ids);
  const blocked = await send(ids[0]);
  expect(JSON.stringify(blocked)).toContain('review_not_delivered');
  return ids;
}

describe('#1286 之前交付的示範驗收草稿：出租人姓名是遮罩姓名', () => {
  it('送簽被擋（review_not_delivered），交付日被清空。示範站的部署後驗收就是這樣失敗', async () => {
    const ids = (await delivered()).map((r) => r.id);
    expect(ids).toHaveLength(3);
    await makeLegacy(ids);

    const blocked = await send(ids[0]);
    expect(blocked.kind).not.toBe('sent');
    expect(JSON.stringify(blocked)).toContain('review_not_delivered');
    expect(await row(ids[0])).toMatchObject({ landlord: '周文生', delivered: null });
    expect((await row(ids[0])).changed).not.toBeNull();
  });

  it('交付日已被清空的草稿：補示範資料把它當成用掉的，另建新的，不丟出例外；新的草稿送簽前帶入不改內容，送得出去', async () => {
    const ids = await makeStale();
    await expect(seed(3)).resolves.toBeDefined();
    const now = (await delivered()).map((r) => r.id);
    expect(now).toHaveLength(3);
    expect(now).not.toContain(ids[0]);
    expect(now).toEqual(expect.arrayContaining([ids[1], ids[2]]));
    expect(await row(ids[0])).toMatchObject({ delivered: null });

    const [fresh] = now.filter((id) => !ids.includes(id));
    expect(await row(fresh)).toMatchObject({ landlord: '周文生', changed: null });
    const ctx = await orgCtx();
    const unchanged = await withTx(ctx, async (tx) => {
      const contract = (await getContract(tx, fresh))!;
      return { stored: contract.fields, refreshed: await refreshFieldsForSend(tx, contract) };
    });
    expect(unchanged.refreshed).toEqual(unchanged.stored);
    const sent = await send(fresh);
    expect(sent.kind, JSON.stringify(sent)).toBe('sent');
  });

  it('被當成用掉的草稿，補示範資料前後整列不變（內容、狀態、交付日、改動日都一樣）', async () => {
    const ids = await makeStale();
    const before = await snapshot(ids[0]);
    expect(before).toMatchObject({ status: 'draft', review_delivered_on: null });

    await seed(3);

    expect(await snapshot(ids[0])).toEqual(before);
  });

  it('界線：改動日等於種子要記的交付日時，不算用掉的；種子把交付日記回去，不另建新的', async () => {
    const ids = (await delivered()).map((r) => r.id);
    expect(ids).toHaveLength(3);
    const boundary = nextDeliveredOn();
    await kit.asOwner(async (db) => {
      await db.exec('ALTER TABLE org.contracts DISABLE TRIGGER contracts_review_delivery_guard');
      try {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [await orgId()]);
        await db.query(`UPDATE org.contracts SET review_delivered_on = NULL, review_delivered_at = NULL, review_delivered_by_party_id = NULL, changed_after_delivery_on = $2::date WHERE id = $1`, [ids[0], boundary]);
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      } finally {
        await db.exec('ALTER TABLE org.contracts ENABLE TRIGGER contracts_review_delivery_guard');
      }
    });
    expect(await row(ids[0])).toMatchObject({ delivered: null, changed: boundary });

    await seed(3);

    expect((await delivered()).map((r) => r.id)).toEqual([...ids].sort());
    expect((await row(ids[0])).delivered).toBe(boundary);
  });
});
