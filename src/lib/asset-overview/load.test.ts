import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { demoAssetOverview } from '../demo-seed/mock-data/asset-overview';
import type { SpecDate } from '../demo-seed/mock-data/dates';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { countsOf } from './facts';
import { loadAssetOverviewFacts, readSigningContracts } from './load';

// 資產總覽讀真實資料（#916、#828）。資料庫是 PGlite（app_rw，RLS 生效），資料由示範資料寫入（runMockSeed，含第二批的生效中租約與簽署中的契約）。
// 看得到的範圍由登入者的組織脈絡決定：這裡逐一用不同組織的脈絡讀，確認互相看不到對方的資產。

const NOW = new Date();
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(NOW) as SpecDate;

let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'overview-load-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const orgIdOf = (name: string) => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [name])).rows[0].id);
const factsOf = async (orgName: string) => {
  const orgId = await orgIdOf(orgName);
  return withTx({ kind: 'org', orgId }, (tx) => loadAssetOverviewFacts(tx, NOW));
};

describe('loadAssetOverviewFacts：資料庫已有的資料', () => {
  it('林小姐：不動產 3 件、使用中的動產 7 件，與示範資料規格一致；地址相同，能開到資產詳情', async () => {
    const facts = await factsOf('林小姐');
    const demo = demoAssetOverview('lin@example.com', TODAY);
    expect(facts.properties).toHaveLength(3);
    expect(facts.movables).toBe(7);
    expect(facts.movables).toBe(demo.movables);
    expect(facts.properties.map((p) => p.address).sort()).toEqual(demo.properties.map((p) => p.address).sort());
    for (const p of facts.properties) {
      expect(p.href).toMatch(/^\/properties\/[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(p.address).not.toMatch(/RE-\d/);
      expect(p.registration).toBeNull();
    }
  });

  it('出租與空置來自資料庫的案件：生效中的租約算出租中，只有草稿的不算', async () => {
    const facts = await factsOf('林小姐');
    const byAddress = (keyword: string) => facts.properties.find((p) => p.address.includes(keyword))!;
    // 和平東路有生效中的租約
    expect(byAddress('和平東路').units).toEqual([{ label: null, rented: true, vacantDays: null }]);
    // 松仁路只有草稿與已中止的案件，有公開中的刊登：空置，天數從刊登日起算
    const draft = byAddress('松仁路').units[0];
    expect(draft.rented).toBe(false);
    expect(draft.vacantDays).toBeGreaterThanOrEqual(30);
    // 羅斯福路沒有案件也沒有刊登：空置，但算不出天數
    expect(byAddress('羅斯福路').units).toEqual([{ label: null, rented: false, vacantDays: null }]);
    expect(countsOf(facts)).toMatchObject({ rented: 1, vacant: 2 });
  });

  it('修繕與租約：未完成的修繕寫報修到今天的天數，生效中的租約寫到期日與剩幾天', async () => {
    const property = (await factsOf('林小姐')).properties.find((p) => p.address.includes('和平東路'))!;
    expect(property.repairs).toHaveLength(1);
    expect(property.repairs[0].openDays).toBeGreaterThan(14);
    expect(property.leases).toHaveLength(1);
    expect(property.leases[0]).toMatchObject({ unitLabel: null, renewing: false });
    expect(property.leases[0].endsOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(property.leases[0].daysLeft).toBeGreaterThan(90);
    expect(countsOf(await factsOf('林小姐'))).toMatchObject({ endingLeases: 0, openRepairs: 1 });
  });

  it('簽署中的契約：契約種類、輪到誰簽、送簽到今天的天數；分租的單位寫單位名稱', async () => {
    const facts = await factsOf('好室包租股份有限公司');
    const signings = facts.properties.flatMap((p) => p.signings.map((s) => ({ address: p.address, ...s })));
    expect(signings.map((s) => s.contract).sort()).toEqual(['master_lease', 'sublease']);
    const master = signings.find((s) => s.contract === 'master_lease')!;
    expect(master).toMatchObject({ unitLabel: null, turn: 'party_a' });
    expect(master.sentDaysAgo).toBeGreaterThanOrEqual(0);
    const sublease = signings.find((s) => s.contract === 'sublease')!;
    expect(sublease.unitLabel).toContain('套房');
    expect(sublease.sentDaysAgo).toBeGreaterThanOrEqual(0);
    // 簽署中的契約一份只列一次
    const orgId = await orgIdOf('好室包租股份有限公司');
    const contracts = await withTx({ kind: 'org', orgId }, (tx) => readSigningContracts(tx));
    expect(contracts).toHaveLength(2);
    expect(signings).toHaveLength(2);
  });

  it('看不到別的組織的簽署中契約', async () => {
    const orgId = await orgIdOf('林小姐');
    expect(await withTx({ kind: 'org', orgId }, (tx) => readSigningContracts(tx))).toEqual([]);
    expect(await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => readSigningContracts(tx))).toEqual([]);
  });

  it('黃小姐：登錄申請列在不動產裡，寫目前的步驟，不算出租或空置', async () => {
    const facts = await factsOf('黃小姐');
    const registration = facts.properties.find((p) => p.registration !== null)!;
    expect(registration).toMatchObject({ registration: 'under_review', units: [], repairs: [], leases: [], signings: [] });
    expect(countsOf(facts).rented + countsOf(facts).vacant).toBe(facts.properties.length - 1);
  });

  it('看得到的範圍依組織脈絡：陳家看不到林小姐的資產', async () => {
    const lin = new Set((await factsOf('林小姐')).properties.map((p) => p.address));
    const chen = await factsOf('陳家');
    for (const p of chen.properties) expect(lin.has(p.address)).toBe(false);
    expect(chen.properties.length).toBeGreaterThan(0);
  });

  it('沒有任何資產的組織是空的', async () => {
    expect(await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => loadAssetOverviewFacts(tx, NOW))).toEqual({ properties: [], movables: 0 });
  });

  it('沒有估值、報酬率、投資建議與承租人姓名的欄位', async () => {
    const facts = await factsOf('林小姐');
    const keys = new Set<string>();
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
          keys.add(k);
          walk(v);
        }
      }
    };
    walk(facts);
    for (const bad of ['value', 'valuation', 'roi', 'yield', 'price', 'rent', 'tenant', 'lessee', 'name']) expect(keys.has(bad), bad).toBe(false);
  });
});
