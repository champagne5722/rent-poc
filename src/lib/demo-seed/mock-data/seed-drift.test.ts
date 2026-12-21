import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildLiveAssetRows } from '../../asset-list/live-rows';
import { readLiveAssetInput } from '../../asset-list/live-load';
import type { PropertyAssetRow } from '../../asset-list/row';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { ACCOUNTS, ORGANIZATIONS } from './organizations';
import { assetDriftOf, KNOWN_SEED_DRIFT, type AssetDrift } from './seed-drift';
import { PROPERTIES } from './properties';
import { SPEC_ASSET_ACCOUNTS, specEstablishedProperties, specUnitFlow } from './seed-drift-spec';
import { createSeedCtx, runMockSeedWith } from './seed/run';
import type { SeedCtx } from './seed/ctx';
import type { CaseRec } from './cases';
import type { AccountEmail, OrgCode, UnitCode } from './codes';

// 畫面版（示範資料規格，由 seed-drift-spec.ts 推導）與資料庫種子推導的狀態一致（#937）：種子建好後，用每個示範帳號讀資料庫的資產列表，
// 和規格同一個帳號的物件逐物件比對健康度與各租賃單位的案件狀態。不一致時列出物件代號與兩邊的值。
// 種子做不到、畫面版已標明暫時不同的項目，登記在 seed-drift.ts 的 KNOWN_SEED_DRIFT；登記了卻已一致，也算失敗。

const NOW = new Date();

let kit: RouteDb;
let storeRoot: string;
let ctx: SeedCtx;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-drift-'));
  ctx = createSeedCtx({ now: NOW, store: createLocalFileStore(storeRoot) });
  await kit.asSeed(() => runMockSeedWith(ctx));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const ACCOUNT_LIST = ACCOUNTS as readonly { email: AccountEmail; memberships: readonly { org: OrgCode; role: string }[] }[];
const orgOfAccount = (email: AccountEmail): OrgCode => ACCOUNT_LIST.find((a) => a.email === email)!.memberships[0]!.org;
/** 每個示範組織的第一位管理員：比對涵蓋每個組織看得到的每個物件。 */
const ORG_ADMINS: AccountEmail[] = [...new Map(ACCOUNT_LIST.filter((a) => a.memberships[0]?.role === 'admin').map((a) => [a.memberships[0]!.org, a.email])).values()];

async function liveRowsOf(email: AccountEmail): Promise<PropertyAssetRow[] | null> {
  const org = ctx.orgs.get(orgOfAccount(email));
  const account = ctx.accounts.get(email);
  if (!org || !account) return null;
  const input = await withTx({ kind: 'org', orgId: org.orgId, partyId: account.partyId }, (tx) => readLiveAssetInput(tx, org.orgId, NOW, { cases: true, movables: true }));
  return buildLiveAssetRows(input).filter((r): r is PropertyAssetRow => r.view === 'property');
}

describe('種子補上的項目（#937）', () => {
  it('R-04：D 主辦的委託租賃在羅斯福路物件上簽署中，下一位要簽的是委託人林○萱', async () => {
    const caseId = ctx.cases.get('R-04');
    expect(caseId, 'R-04 沒有建立').toBeDefined();
    const d = ctx.orgs.get('D')!;
    const rows = await withTx({ kind: 'org', orgId: d.orgId, partyId: d.admin.partyId }, async (tx) => {
      const kase = (await tx.query<{ state: string; case_kind: string }>('SELECT state, case_kind FROM org.cases WHERE id = $1', [caseId])).rows[0];
      const signers = (
        await tx.query<{ role: string; email: string; status: string }>(
          `SELECT g.role, g.email, g.status FROM org.signers g JOIN org.sign_tasks t ON t.id = g.sign_task_id
            JOIN org.contracts c ON c.id = t.subject_id WHERE c.case_id = $1 ORDER BY g.position`,
          [caseId],
        )
      ).rows;
      return { kase, signers };
    });
    expect(rows.kase).toEqual({ state: 'signing', case_kind: 'letting_mandate' });
    const next = rows.signers.find((s) => s.status === 'pending');
    expect(next?.email, JSON.stringify(rows.signers)).toBe('lin@example.com');
    // 委託人是簽署順序的第一位，所以還沒有人簽
    expect(rows.signers.filter((s) => s.status === 'signed')).toEqual([]);
  });

  it('規格寫「輪到某個組織簽」的簽署中案件（M-04、P-04、R-04）：下一位要簽的是那個組織的人', async () => {
    const signing = (ctx.data.cases as readonly CaseRec[]).filter((c) => c.state === 'signing' && c.awaiting?.kind === 'org' && c.awaiting.action === 'sign');
    expect(signing.map((c) => c.code).sort()).toEqual(['M-04', 'P-04', 'R-04']);
    for (const rec of signing) {
      const host = ctx.orgs.get(rec.host)!;
      const signers = await withTx({ kind: 'org', orgId: host.orgId, partyId: host.admin.partyId }, async (tx) =>
        (await tx.query<{ email: string; status: string }>(
          `SELECT g.email, g.status FROM org.signers g JOIN org.sign_tasks t ON t.id = g.sign_task_id
            JOIN org.contracts c ON c.id = t.subject_id WHERE c.case_id = $1 ORDER BY g.position`,
          [ctx.cases.get(rec.code)],
        )).rows,
      );
      const awaited = rec.awaiting?.kind === 'org' ? rec.awaiting.org : null;
      const members = ACCOUNT_LIST.filter((a) => a.memberships.some((m) => m.org === awaited)).map((a) => a.email as string);
      const next = signers.find((g) => g.status === 'pending');
      expect(members, `${rec.code}：${JSON.stringify(signers)}`).toContain(next?.email);
    }
  });

  it('RP-05：林小姐用電話代建的報修在 L-05a 上處理中，報修日是規格的日期（平移後）', async () => {
    const lin = ctx.orgs.get('OW-LIN')!;
    const caseId = ctx.cases.get('L-05a');
    const rows = await withTx({ kind: 'org', orgId: lin.orgId, partyId: lin.admin.partyId }, async (tx) =>
      (await tx.query<{ state: string; report_channel: string; reported_on: string }>(
        `SELECT state, report_channel, to_char(reported_on, 'YYYY-MM-DD') AS reported_on FROM org.repair_records WHERE case_id = $1`,
        [caseId],
      )).rows,
    );
    const spec = ctx.data.repairs.find((r) => r.code === 'RP-05')!;
    expect(rows).toEqual([{ state: 'in_progress', report_channel: 'phone', reported_on: spec.reportedOn }]);
  });
});

describe('畫面版與資料庫種子的物件狀態一致（#937）', () => {
  it('每個示範帳號看到的每個物件：健康度與各租賃單位的案件狀態兩邊相同', async () => {
    const drift: AssetDrift[] = [];
    // 規格 4.4 的八個帳號都是組織的管理員，所以都在 ORG_ADMINS 裡
    expect(SPEC_ASSET_ACCOUNTS.every((a) => ORG_ADMINS.includes(a.email))).toBe(true);
    for (const email of ORG_ADMINS) {
      const mock = specEstablishedProperties(email);
      const live = await liveRowsOf(email);
      if (live === null) {
        if (mock.length > 0) drift.push({ key: `${email} 帳號`, text: `${email}：畫面版看得到 ${mock.length} 個物件，種子沒有建立這個帳號或組織` });
        continue;
      }
      drift.push(...assetDriftOf(email, mock, live));
    }
    const known = new Set(KNOWN_SEED_DRIFT.map((d) => d.key));
    const unexpected = drift.filter((d) => !known.has(d.key)).map((d) => d.text);
    expect(unexpected, '畫面版與資料庫不一致的物件').toEqual([]);
    const seen = new Set(drift.map((d) => d.key));
    const stale = KNOWN_SEED_DRIFT.filter((d) => !seen.has(d.key)).map((d) => d.key);
    expect(stale, '登記為暫時不同、但兩邊已一致的項目（從 KNOWN_SEED_DRIFT 移除）').toEqual([]);
  });

  // 只比對屋主組織：流動狀況由租賃單位上的全部案件推導，屋主讀得到全部案件；業者只讀得到自己主辦的案件，
  // 推導結果和規格不同（a.admin 的 RE-08、c.admin 的 RE-05、RE-06、RE-08：規格出租中，業者讀到的是閒置或招租中），
  // 這是還沒決定怎麼處理的既有差異（#1242 回報），沒有登記進 KNOWN_SEED_DRIFT。
  it('每個屋主看到的每個租賃單位：流動狀況和規格推導的相同（#1242）', async () => {
    const ownerSide = (email: AccountEmail) => ORGANIZATIONS.find((o) => o.code === orgOfAccount(email))!.side === 'owner';
    const codeOf = new Map<string, UnitCode>(PROPERTIES.flatMap((p) => p.units.map((u) => [`${p.city}${p.district}${p.address}|${u.label}`, u.code as UnitCode] as const)));
    const diffs: string[] = [];
    for (const email of ORG_ADMINS.filter(ownerSide)) {
      for (const row of (await liveRowsOf(email)) ?? []) {
        for (const u of row.units) {
          const code = codeOf.get(`${row.title}|${u.label}`);
          if (!code) continue;
          const expected = specUnitFlow(code);
          if (u.flow !== expected) diffs.push(`${email} ${code}：規格 ${expected}，資料庫 ${u.flow}`);
        }
      }
    }
    expect(diffs, '租賃單位的流動狀況，資料庫和規格不一致').toEqual([]);
  });

  it('RE-02 的需要注意來自空置，RE-01 的需要注意來自修繕（林小姐的帳號）', async () => {
    const rows = (await liveRowsOf('lin@example.com'))!;
    const byTitle = (part: string) => rows.find((r) => r.title.includes(part))!;
    expect(byTitle('松仁路').health).toBe('attention');
    expect(byTitle('松仁路').healthReasons.join()).toContain('空置');
    expect(byTitle('和平東路').health).toBe('attention');
    expect(byTitle('和平東路').healthReasons.join()).toContain('修繕');
  });
});
