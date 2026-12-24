import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContractSubscriber } from '../../contract-signing';
import { getContract } from '../../contracts';
import { refreshFieldsForSend } from '../../contracts/send-check';
import { sendContractForSigning } from '../../contracts/send';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { createMockProvider } from '../../signing-module/mock-adapter';
import { createSigningModule } from '../../signing-module/module';
import { ACCEPTANCE_ORG_NAME, seedAcceptance } from './seed/acceptance';
import { createSeedCtx, runMockSeedWith } from './seed/run';

// 部署 #1286（PR 1368）之後示範站的部署後驗收送簽失敗：「無法送簽：請先記錄交付契約全文的日期」。
// 示範站的驗收合約是舊版種子建的：出租人印謄本的遮罩姓名「周○生」，交付日已記錄。0461 把送件的姓名改成「周文生」，
// 但沒有改契約草稿；送簽前重新帶入核對過的姓名，內容改變，資料庫清空交付日，送簽被擋下。
// 測試先用現在的種子建驗收合約，再把出租人姓名改回舊版的樣子（交付日不動），重現示範站的資料。

const NOW = new Date();
const MIGRATION_FILE = path.join(process.cwd(), 'db/migrations/0471_demo_draft_owner_names.sql');
const MIGRATION = fs.readFileSync(MIGRATION_FILE, 'utf8');
let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let tick = 0;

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
  return { kind: 'org' as const, orgId: id, partyId: party };
}
async function inOrg<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return withTx(await orgCtx(), async (tx) => (await tx.query<T>(sql, params)).rows);
}
const delivered = () => inOrg<{ id: string }>(`SELECT id FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND status = 'draft' AND review_delivered_on IS NOT NULL ORDER BY id`);

/** 把已交付的驗收草稿改回舊版的樣子：出租人印 name（舊版種子是遮罩姓名），交付日照舊。只有測試這樣寫（繞過觸發器）。 */
async function makeLegacy(ids: readonly string[], name = '周○生') {
  await kit.asOwner(async (db) => {
    await db.exec('ALTER TABLE org.contracts DISABLE TRIGGER contracts_review_delivery_guard');
    try {
      const id = await orgId();
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [id]);
      await db.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{landlordName}', to_jsonb($2::text)) WHERE id = ANY($1)`, [ids, name]);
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

const runMigration = () => kit.asOwner((db) => db.exec(MIGRATION));
const row = async (id: string) => (await inOrg<{ landlord: string; delivered: string | null; changed: string | null }>(`SELECT fields->>'landlordName' AS landlord, review_delivered_on::text AS delivered, changed_after_delivery_on::text AS changed FROM org.contracts WHERE id = $1`, [id]))[0];

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-stale-owner-'));
  store = createLocalFileStore(storeRoot);
  await seed(3);
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

describe('#1286 之前交付的示範驗收草稿：出租人姓名是遮罩姓名', () => {
  let ids: string[] = [];

  it('0471 之前：送簽被擋（review_not_delivered），交付日被清空。示範站的部署後驗收就是這樣失敗', async () => {
    ids = (await delivered()).map((r) => r.id);
    expect(ids).toHaveLength(3);
    await makeLegacy(ids);

    const blocked = await send(ids[0]);
    expect(blocked.kind).not.toBe('sent');
    expect(JSON.stringify(blocked)).toContain('review_not_delivered');
    expect(await row(ids[0])).toMatchObject({ landlord: '周文生', delivered: null });
    expect((await row(ids[0])).changed).not.toBeNull();
  });

  it('0471 之後：其餘舊草稿印完整的假姓名，交付日不動，送簽前帶入不再改內容，送得出去', async () => {
    const before = await row(ids[1]);
    await runMigration();
    expect(await row(ids[1])).toEqual({ landlord: '周文生', delivered: before.delivered, changed: before.changed });

    const ctx = await orgCtx();
    for (const id of ids.slice(1)) {
      const unchanged = await withTx(ctx, async (tx) => {
        const contract = (await getContract(tx, id))!;
        return { stored: contract.fields, refreshed: await refreshFieldsForSend(tx, contract) };
      });
      expect(unchanged.refreshed).toEqual(unchanged.stored);
    }
    const sent = await send(ids[1]);
    expect(sent.kind, JSON.stringify(sent)).toBe('sent');
  });

  it('交付日已被清空的草稿：0471 不恢復交付日；補示範資料把它當成用掉的，另建新的，不丟出例外', async () => {
    expect((await row(ids[0])).delivered).toBeNull();
    await expect(seed(3)).resolves.toBeDefined();
    const now = (await delivered()).map((r) => r.id);
    expect(now).toHaveLength(3);
    expect(now).not.toContain(ids[0]);
    expect(now).toContain(ids[2]);
    expect((await row(ids[0])).delivered).toBeNull();
  });

  it('不是舊版種子寫的姓名（舊版網站印組織名稱或顯示名稱）不改；重跑沒有動作', async () => {
    const [target] = (await delivered()).map((r) => r.id).filter((id) => id !== ids[2]);
    await makeLegacy([target], '周先生');
    await runMigration();
    expect((await row(target)).landlord).toBe('周先生');
    expect((await row(target)).delivered).not.toBeNull();
    const fixed = await row(ids[2]);
    await runMigration();
    expect(await row(ids[2])).toEqual(fixed);
  });

  it('對照表和 0461 的相同（舊種子的每一個遮罩姓名）', () => {
    const map = (sql: string) => [...sql.matchAll(/"([^"]+)": "([^"]+)"/g)].map((m) => `${m[1]}=${m[2]}`).sort();
    const of0461 = fs.readFileSync(path.join(process.cwd(), 'db/migrations/0461_demo_owner_full_names.sql'), 'utf8');
    expect(map(MIGRATION)).toEqual(map(of0461));
    expect(map(MIGRATION).length).toBeGreaterThan(10);
  });
});
