import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendAudit } from '../../audit';
import { createContractSubscriber } from '../../contract-signing';
import { getContract, saveDraft, setReviewDelivery } from '../../contracts';
import { createCaseDraftFromProperty } from '../../contracts/create-draft';
import { refreshFieldsForSend } from '../../contracts/send-check';
import { sendContractForSigning } from '../../contracts/send';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setSeedClock } from '../../pg/seed-clock';
import type { OrgTx } from '../../pg/with-tx';
import { createSubletUnit } from '../../properties';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { createMockProvider } from '../../signing-module/mock-adapter';
import { createSigningModule } from '../../signing-module/module';
import type { ContractFields } from '../../types';
import { ACCEPTANCE_ORG_NAME, ensureOrg, ensureVerifiedProperty, seedAcceptance, type OwnerSpec } from './seed/acceptance';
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

/** 和 scripts/migrate.mjs 相同：一個檔一個交易，交易內是 app_owner。回傳交易結束前的 lock_timeout。 */
const runMigration = () =>
  kit.asOwner((db) =>
    db.transaction(async (tx) => {
      await tx.exec(MIGRATION);
      return (await tx.query<{ lock_timeout: string }>('SHOW lock_timeout')).rows[0].lock_timeout;
    }),
  );
type Row = { landlord: string; delivered: string | null; changed: string | null; updated: string | null };
const ROW_SQL = `SELECT fields->>'landlordName' AS landlord, review_delivered_on::text AS delivered, changed_after_delivery_on::text AS changed, updated_at::text AS updated FROM org.contracts WHERE id = $1`;
const row = async (id: string) => (await inOrg<Row>(ROW_SQL, [id]))[0];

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
    expect(await row(ids[1])).toEqual({ ...before, landlord: '周文生' });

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
    await expect(seed(3)).resolves.toBeDefined();
    const now = (await delivered()).map((r) => r.id);
    expect(now).toHaveLength(3);
    expect(now).not.toContain(ids[0]);
    expect(now).toContain(ids[2]);
  });

  it('種子寫的草稿，出租人姓名不是舊版種子的遮罩姓名（例如組織名稱）時不改', async () => {
    const [target] = (await delivered()).map((r) => r.id).filter((id) => id !== ids[2]);
    await makeLegacy([target], '周先生');
    const before = await row(target);
    await runMigration();
    expect(await row(target)).toEqual(before);
  });

  it('換的姓名和 0461 給驗收組織送件的相同', () => {
    const of0461 = fs.readFileSync(path.join(process.cwd(), 'db/migrations/0461_demo_owner_full_names.sql'), 'utf8');
    expect(of0461).toContain('"周○生": "周文生"');
    expect(MIGRATION).toContain(`c_masked constant text := '周○生'`);
    expect(MIGRATION).toContain(`c_full   constant text := '周文生'`);
  });

  it('等鎖有上限（5 秒），只在這個檔的交易內有效', async () => {
    expect(await runMigration()).toBe('5s');
    expect((await kit.asOwner((db) => db.query<{ lock_timeout: string }>('SHOW lock_timeout'))).rows[0].lock_timeout).toBe('0');
  });
});

// 範圍（#1286 審查退回）：只改能舉證由種子寫入的草稿。示範站的登入頁不列驗收帳號，但任何人都能輸入它的 email，
// 驗證碼在 /demo/otp 看得到（外層 Basic Auth 之內），所以使用者能登入驗收組織、自己擬約與記交付日。

const SU: OwnerSpec = { email: 'su.other@example.com', orgName: '蘇先生（測試）', holder: '蘇○明', ownerName: '蘇志明', address: { city: '臺北市', district: '大安區', line: '和平東路三段 70 號', buildingNo: '98003' } };
type Ctx = { kind: 'org'; orgId: string; partyId: string };
const taipeiDaysAgo = (days: number) => new Date(Date.now() + 8 * 3_600_000 - days * 86_400_000).toISOString().slice(0, 10);

/**
 * 在 propertyId 新增一個租賃單位、擬一份租賃契約、出租人填 name、記交付日（記法同 POST /api/contracts/[id]/review-delivery）。
 * bySeed 時用種子的身分，每個交易撥時鐘（同 seed/signing.ts 的 inOrg），稽核鏈裡每一筆都有 demo_seed.write；否則是網站的身分（使用者）。
 */
async function draftIn(ctx: Ctx, propertyId: string, name: string, bySeed: boolean): Promise<string> {
  const inTx = <T,>(fn: (tx: OrgTx) => Promise<T>) =>
    withTx(ctx, async (tx) => {
      if (bySeed) await setSeedClock(tx, new Date());
      return fn(tx);
    });
  const run = async () => {
    const unit = await inTx((tx) => createSubletUnit(tx, propertyId, { label: `測試房 ${++tick}`, floor: null, name: null, type: '雅房', confirmed: true }));
    if (unit.kind !== 'created') throw new Error(`新增租賃單位失敗：${unit.kind}`);
    const id = await inTx(async (tx) => {
      const created = await createCaseDraftFromProperty(tx, { orgId: ctx.orgId, partyId: ctx.partyId, hasPracticeEntity: false }, { propertyId: unit.id, caseKind: 'lease' });
      if (created.kind !== 'created') throw new Error(`擬約失敗：${JSON.stringify(created)}`);
      return created.contractId;
    });
    await inTx(async (tx) => {
      const current = (await getContract(tx, id, 'update'))!;
      await saveDraft(tx, id, { fields: { ...current.fields, landlordName: name } as ContractFields, signature_fields: current.signature_fields });
    });
    await recordDelivery(inTx, id, taipeiDaysAgo(9));
    return id;
  };
  return bySeed ? kit.asSeed(run) : run();
}

async function recordDelivery(inTx: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>, id: string, deliveredOn: string) {
  await inTx(async (tx) => {
    if (!(await setReviewDelivery(tx, id, deliveredOn))) throw new Error('記不了交付日');
    await appendAudit(tx, { action: 'contract.review_delivery', object: { type: 'contract', id }, payload: { deliveredOn } });
  });
}

const rowIn = async (ctx: Ctx, id: string) => (await withTx(ctx, async (tx) => (await tx.query<Row>(ROW_SQL, [id])).rows))[0];

describe('0471 只改能舉證由種子寫入的草稿', () => {
  let userDraft = '';

  it('驗收組織以外的種子組織：種子寫的草稿印對照表上的遮罩姓名、記了交付日，不改', async () => {
    tick += 60_000;
    const ctx = createSeedCtx({ now: new Date(NOW.getTime() + tick), store });
    const org = await kit.asSeed(async () => {
      await runMockSeedWith(ctx, { upTo: 'memberships' });
      const handle = await ensureOrg(ctx, SU);
      return { handle, propertyId: await ensureVerifiedProperty(ctx, handle, SU) };
    });
    const su: Ctx = { kind: 'org', orgId: org.handle.orgId, partyId: org.handle.admin.partyId };
    const id = await draftIn(su, org.propertyId, '蘇○明', true);
    const before = await rowIn(su, id);
    expect(before).toMatchObject({ landlord: '蘇○明', delivered: taipeiDaysAgo(9), changed: null });

    await runMigration();
    expect(await rowIn(su, id)).toEqual(before);
  });

  it('驗收組織裡使用者自己擬的草稿：出租人填遮罩姓名、自己記交付日，不改', async () => {
    const ctx = await orgCtx();
    const [{ id: propertyId }] = await inOrg<{ id: string }>(`SELECT id FROM org.properties WHERE org_id = current_setting('app.org_id', true) ORDER BY created_at LIMIT 1`);
    const id = await draftIn(ctx, propertyId, '周○生', false);
    userDraft = id;
    const before = await row(id);
    expect(before).toMatchObject({ landlord: '周○生', delivered: taipeiDaysAgo(9), changed: null });

    await runMigration();
    expect(await row(id)).toEqual(before);
  });

  it('驗收組織裡種子擬的草稿，交付日是使用者後來重新記的：不改', async () => {
    const [target] = (await delivered()).map((r) => r.id).filter((id) => id !== userDraft);
    await makeLegacy([target]);
    const ctx = await orgCtx();
    await recordDelivery((fn) => withTx(ctx, fn), target, taipeiDaysAgo(8));
    const before = await row(target);
    expect(before).toMatchObject({ landlord: '周○生', delivered: taipeiDaysAgo(8) });

    await runMigration();
    expect(await row(target)).toEqual(before);
  });
});
