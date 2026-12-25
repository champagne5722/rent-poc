import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyChain } from '../../audit';
import { parseObjectKey } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { useTxDriver as installTxDriver, withTx } from '../../pg/database';
import { pgliteDriver } from '../../pg/drivers';
import type { TxDriver } from '../../pg/executor';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import type { CaseRec, LeaseCase } from './cases';
import type { CaseCode, OrgCode } from './codes';
import type { ListingRec } from './listings';
import { planOf, prepareAtOf } from './seed/case-flow';
import { buildOps, runOps } from './seed/chronicle';
import { ensureCoOwnerConsents } from './seed/consents';
import { leasePatch, upstreamPatch } from './seed/contract-fields';
import { contractIdOfCase, fillAndDeliver } from './seed/contract-flow';
import type { SeedCtx, SeedStepResult } from './seed/ctx';
import { createSeedCtx, runMockSeedWith } from './seed/run';
import { seedSigning } from './seed/signing';

// 示範種子：仲介成交的租約 L-05b、L-05c、L-05d 走完不動產說明書、簽約到生效，含依附的修繕與刊登（#1206）。
// 入住點交與入帳由 seed.handover-ledger.test.ts 與 seed.run-dates.test.ts 一起驗（後者用四個執行日）。
// 法律依據：說明書由經紀人簽章（經紀業條例第 22 條第 1 項第 5 款），向承租人解說前先經出租人簽章（第 23 條第 2 項），
// 簽訂租賃契約時由承租人在說明書上簽章（第 24 條第 1 項）。所以順序是經紀人、出租人、承租人，全部早於租約簽署。

const BROKERED = ['L-05b', 'L-05c', 'L-05d'] as const;
const NOW = new Date();

let kit: RouteDb;
let storeRoot: string;
let ctx: SeedCtx;
let first: SeedStepResult[];
let second: SeedStepResult[];
let writesFirst: Record<string, number>;
let writesSecond: Record<string, number>;
/** 種子寫席位的每一個交易，寫席位之前鎖合約的查詢，依序。 */
const seatWriteLocks: string[][] = [];

function recordSeatWriteLocks(driver: TxDriver): TxDriver {
  return {
    close: () => driver.close(),
    async acquire() {
      const lease = await driver.acquire();
      let locks: string[] = [];
      let recorded = false;
      return {
        release: (broken) => lease.release(broken),
        conn: {
          exec: (sql) => lease.conn.exec(sql),
          async query<T>(sql: string, params?: unknown[]) {
            if (/FROM org\.contracts/.test(sql) && /FOR UPDATE/.test(sql)) locks = [...locks, sql];
            if (!recorded && /DELETE FROM org\.case_members/.test(sql) && /slot IS NOT NULL/.test(sql)) {
              recorded = true;
              seatWriteLocks.push(locks);
            }
            return lease.conn.query<T>(sql, params);
          },
        },
      };
    },
  };
}

const recOf = <T extends CaseRec = CaseRec>(code: string) => (ctx.data.cases as readonly CaseRec[]).find((c) => c.code === code) as T;
const inOrg = async <T extends Record<string, unknown>>(code: OrgCode, sql: string, params: unknown[] = []): Promise<T[]> => {
  const org = ctx.orgs.get(code)!;
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => (await tx.query<T>(sql, params)).rows);
};
const inCase = <T extends Record<string, unknown>>(code: string, sql: string) => inOrg<T>(recOf(code).host, sql, [ctx.cases.get(code as CaseCode)]);
const taipeiDay = (at: Date) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
const orgIds = () => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string; name: string }>('SELECT id, name FROM control.orgs WHERE NOT is_platform ORDER BY name')).rows);

/** 全部組織裡，說明書、指派經紀人與修繕的稽核筆數與資料筆數。 */
async function writes(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const org of await orgIds()) {
    await withTx({ kind: 'org', orgId: org.id }, async (tx) => {
      const { rows } = await tx.query<{ k: string; n: number }>(
        `SELECT coalesce(payload->>'kind', action) AS k, count(*)::int AS n FROM audit.events
          WHERE action IN ('case.broker_assign', 'case.disclosure_submit', 'repair.create', 'repair.start', 'repair.forward')
             OR (action = 'demo_seed.write' AND (payload->>'kind' LIKE 'brokering.%' OR payload->>'kind' LIKE 'disclosure.%' OR payload->>'kind' LIKE 'repair.%')) GROUP BY 1
         UNION ALL SELECT 'org.documents', count(*)::int FROM org.documents
         UNION ALL SELECT 'org.repair_records', count(*)::int FROM org.repair_records
         UNION ALL SELECT 'org.sign_tasks', count(*)::int FROM org.sign_tasks`,
      );
      for (const r of rows) out[r.k] = (out[r.k] ?? 0) + r.n;
    });
  }
  return out;
}

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  installTxDriver(recordSeatWriteLocks(await kit.asOwner(async (db) => pgliteDriver(db))));
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-brokered-'));
  ctx = createSeedCtx({ now: NOW, store: createLocalFileStore(storeRoot) });
  first = await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
  writesFirst = await writes();
  ctx.steps = [];
  second = await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
  writesSecond = await writes();
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

describe('不動產說明書與租約（#1206）', () => {
  // 只鎖自己的那一份再寫席位時，同一件案件有兩份草稿就會和改席位、送簽互等（#1639、#1641）
  it('種子改席位：先依編號鎖住案件的全部草稿，和改席位的 route、送簽同一個順序', () => {
    expect(seatWriteLocks.length).toBeGreaterThan(0);
    for (const locks of seatWriteLocks) expect(locks[0]).toMatch(/ORDER BY c\.id FOR UPDATE OF c/);
  });

  it.each(BROKERED)('%s：說明書由經紀人、出租人、承租人依序簽完，日期照規格，完成之後租約才送簽；租約已生效', async (code) => {
    const spec = recOf<LeaseCase>(code).propertyDisclosure!;
    const signedOn = (role: string) => spec.filter((s) => s.role === role).map((s) => s.signedOn as string).sort().at(-1)!;
    const signers = await inCase<{ role: string; email: string; status: string; signed_at: Date }>(
      code,
      `SELECT g.role, g.email, g.status, g.signed_at FROM org.documents d JOIN org.sign_tasks t ON t.subject_id = d.id JOIN org.signers g ON g.sign_task_id = t.id
        WHERE d.case_id = $1 AND d.document_type = 'property_disclosure' ORDER BY g.position`,
    );
    expect(signers.map((s) => [s.role, s.status, taipeiDay(s.signed_at)])).toEqual([
      ['practitioner', 'signed', signedOn('經紀人')],
      ['party_a', 'signed', signedOn('出租人')],
      ['party_b', 'signed', signedOn('承租人')],
    ]);
    expect(signers[0].email).toBe(recOf<LeaseCase>(code).brokerage!.broker);
    const times = signers.map((s) => s.signed_at.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));

    const [row] = await inCase<{ state: string; contract: string; document: string; completed_at: Date; sent_at: Date; first_signed: Date }>(
      code,
      `SELECT k.state, c.status AS contract, d.status AS document, d.completed_at, t.created_at AS sent_at,
              (SELECT min(g.signed_at) FROM org.signers g WHERE g.sign_task_id = t.id) AS first_signed
         FROM org.cases k JOIN org.contracts c ON c.case_id = k.id JOIN org.sign_tasks t ON t.subject_id = c.id
         JOIN org.documents d ON d.case_id = k.id AND d.document_type = 'property_disclosure' WHERE k.id = $1`,
    );
    expect(row).toMatchObject({ state: 'active', contract: 'completed', document: 'completed' });
    expect(row.completed_at.getTime()).toBeGreaterThanOrEqual(times[2]);
    expect(row.completed_at.getTime()).toBeLessThan(row.sent_at.getTime());
    expect(row.sent_at.getTime()).toBeLessThan(row.first_signed.getTime());
  });

  it.each(BROKERED)('%s：上傳的說明書存在租約所屬的組織底下，經紀人的簽章紀錄在簽署當下可簽章', async (code) => {
    const [file] = await inCase<{ file_key: string }>(code, `SELECT file_key FROM org.documents WHERE case_id = $1 AND document_type = 'property_disclosure'`);
    expect(file.file_key).toContain(ctx.orgs.get(recOf(code).host)!.orgId);
    expect(await createLocalFileStore(storeRoot).exists(parseObjectKey(file.file_key))).toBe(true);
    const records = await inCase<{ signable: boolean }>(
      code,
      `SELECT (r.snapshot_at_sign->'result'->>'signable')::boolean AS signable FROM org.signature_records r JOIN org.documents d ON d.id = r.document_id WHERE d.case_id = $1`,
    );
    expect(records).toEqual([{ signable: true }]);
  });

  it('L-05c 同時連到代管（A 的 M-05c）與居間（C 的 R-05c）兩件前提案件', async () => {
    const links = await inCase<{ kind: string; prerequisite_case_id: string }>('L-05c', 'SELECT kind, prerequisite_case_id FROM org.case_links WHERE case_id = $1 ORDER BY kind');
    expect(links).toEqual([
      { kind: 'brokered_under', prerequisite_case_id: ctx.cases.get('R-05c') },
      { kind: 'managed_under', prerequisite_case_id: ctx.cases.get('M-05c') },
    ]);
  });
});

describe('刊登自動下架（#1206）', () => {
  it.each([['LS-06', 'L-05d'], ['LS-07', 'L-05c']] as const)('%s 在租約（%s）進入簽署時自動下架，日期照規格', async (listing, lease) => {
    const spec = (ctx.data.listings as readonly ListingRec[]).find((l) => l.code === listing)!;
    const rows = await inOrg<{ status: string; reason: string; at: Date }>('C', 'SELECT status, unlisted_reason AS reason, unlisted_at AS at FROM org.listings WHERE id = $1', [ctx.listings.get(listing)]);
    expect(rows.map((r) => [r.status, r.reason, taipeiDay(r.at)]), lease).toEqual([['unlisted', 'case_signing', spec.delistedOn]]);
  });
});

describe('依附的修繕（#1206）', () => {
  const repairsOf = (code: string) =>
    inCase<{ id: string; record_kind: string; state: string; channel: string; relation: string; on: string; related: string | null; notified: string | null; response: string }>(
      code,
      `SELECT id, record_kind, state, report_channel AS channel, reporter_relation AS relation, to_char(reported_on, 'YYYY-MM-DD') AS on, related_record_id AS related,
              to_char(lessor_notified_on, 'YYYY-MM-DD') AS notified, lessor_response AS response
         FROM org.repair_records WHERE case_id = $1 ORDER BY id`,
    );

  it('RP-03：D 用電話代建，處理中', async () => {
    const spec = ctx.data.repairs.find((r) => r.code === 'RP-03')!;
    expect(await repairsOf('L-05b')).toEqual([expect.objectContaining({ record_kind: 'repair', state: 'in_progress', channel: 'phone', relation: 'host', on: spec.reportedOn })]);
  });

  it('RP-04：承租人用報修連結回報，A 記下已轉知屋主、由屋主處理；報修日照規格', async () => {
    const spec = ctx.data.repairs.find((r) => r.code === 'RP-04')!;
    const [report, forward, ...rest] = await repairsOf('L-05c');
    expect(rest).toEqual([]);
    expect(report).toMatchObject({ record_kind: 'repair', state: 'reported', channel: 'platform', relation: 'lessee', on: spec.reportedOn });
    expect(forward).toMatchObject({ record_kind: 'forwarded_to_owner', related: report.id, notified: spec.reportedOn, response: '由屋主處理' });
    // 平台判定的處理者仍是代管業者：委託管理契約的範圍一定含修繕，所以報修通知送到 A，由 A 轉知屋主（缺口清單的「修繕紀錄」）
    const audit = await inOrg<{ to: string }>('A', `SELECT payload->>'notifiedTo' AS to FROM audit.events WHERE action = 'repair.create' AND object_id = $1`, [report.id]);
    expect(audit).toEqual([{ to: 'host' }]);
  });
});

describe('缺口清單與重複執行（#1206）', () => {
  it('仲介成交的租約不再列在做不到的項目', () => {
    const left = first.filter((s) => s.result === 'blocked');
    for (const word of ['L-05b', 'L-05c', 'L-05d', '不動產說明書']) expect(left.filter((s) => `${s.step} ${s.reason}`.includes(word)), word).toEqual([]);
    expect(left.filter((s) => s.step.includes('RP-03'))).toEqual([]);
  });

  it('第二次執行不新增資料，也不再記說明書、指派與修繕的稽核', () => {
    expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
    expect(writesSecond).toEqual(writesFirst);
    for (const kind of ['brokering.assign', 'disclosure.submit', 'disclosure.send', 'repair.report', 'repair.forward', 'case.broker_assign', 'case.disclosure_submit']) expect(writesFirst[kind] ?? 0, kind).toBeGreaterThan(0);
  });

  it('每個組織的稽核鏈驗證通過', async () => {
    const orgs = await orgIds();
    expect(orgs.length).toBeGreaterThanOrEqual(11);
    for (const org of orgs) expect(await withTx({ kind: 'org', orgId: org.id }, (tx) => verifyChain(tx)), org.name).toMatchObject({ ok: true });
  });
});

// 這一段重建資料庫，所以排在最後
describe('中途中斷後重跑（#1206）', () => {
  it('合約已填好欄位與簽名框、還沒指派管理人員與經紀人就中斷：重跑會補指派，租約照樣生效', async () => {
    await kit.reset();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-brokered-resume-'));
    try {
      ctx = createSeedCtx({ now: NOW, store: createLocalFileStore(root) });
      await kit.asSeed(async () => {
        await runMockSeedWith(ctx, { upTo: 'movables' });
        const ops = buildOps(ctx);
        let from = 0;
        // 依時間由舊到新：三件租約只有經紀人的席位，委託管理 M-05c（L-05c 的前提）有管理人員的席位
        for (const code of ['L-05b', 'L-05d', 'M-05c', 'L-05c'] as const) {
          const rec = recOf(code);
          const plan = planOf(ctx, rec);
          const at = prepareAtOf(plan);
          await runOps(ops.filter((op) => op.at.getTime() >= from && op.at.getTime() < at.getTime()));
          from = at.getTime();
          await ensureCoOwnerConsents(ctx, rec, new Date(at.getTime() - 3_600_000));
          const s = seedSigning(ctx, rec.host);
          s.setClock(at);
          const contractId = await contractIdOfCase(s, ctx.cases.get(code)!);
          await fillAndDeliver(s, contractId, rec.kind === 'lease' ? await leasePatch(ctx, rec, s, contractId) : await upstreamPatch(ctx, rec, s, contractId), { deliveredOn: plan.deliveredOn, sentAt: plan.sentAt, signedAt: [] }, at);
        }
        await runOps(ops.filter((op) => op.at.getTime() >= from));
      });
      for (const code of [...BROKERED, 'M-05c']) {
        expect(ctx.steps.filter((x) => x.result === 'blocked' && x.step.includes(code)), code).toEqual([]);
        expect(await inCase(code, 'SELECT state FROM org.cases WHERE id = $1'), code).toEqual([{ state: 'active' }]);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
