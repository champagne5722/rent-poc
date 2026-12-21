import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyChain } from '../../audit';
import { missingFieldsForSendOf } from '../../contract-types';
import { listContracts } from '../../contracts';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { listAssets, movableLineage } from '../../movables';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import type { OrgTx } from '../../pg/with-tx';
import { listOrgTitleholders } from '../../titleholders';
import type { Contract, LeaseContractFields } from '../../types';
import type { CaseRec, LeaseCase, ManagementCase } from './cases';
import type { CaseCode, OrgCode } from './codes';
import { addDays, type SpecDate } from './dates';
import { buildOps, runOps } from './seed/chronicle';
import type { SeedCtx, SeedStepResult } from './seed/ctx';
import { createSeedCtx, runMockSeedWith, taipeiDate } from './seed/run';
import { seedSigning } from './seed/signing';

// 示範種子和規格的故事一致（#1231）：重送的合約 L-04、草稿的內容 L-03、P-03、R-03、提前終止 M-06b、
// 退租點交的冷氣故障與之後的汰換 L-06a、合夥人、詢問者與刊登的文字、代建報修的代操作標示。
// 執行日從今天往回找，不寫死，理由見 seed.run-dates.test.ts。

const TODAY = taipeiDate(new Date());
const latest = (match: (day: SpecDate) => boolean): SpecDate => {
  let day = TODAY;
  while (!match(day)) day = addDays(day, -1);
  return day;
};
const isFirst = (day: SpecDate) => day.endsWith('-01');
const RUN_DATES = [
  { day: TODAY, what: '今天' },
  { day: latest(isFirst), what: '月初' },
  { day: latest((d) => isFirst(addDays(d, 1))), what: '月底' },
];

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 120_000);
afterAll(() => kit.close());

const taipeiDay = (at: Date) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
const orgIds = () => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string; name: string }>('SELECT id, name FROM control.orgs WHERE NOT is_platform ORDER BY name')).rows);

/** 每個組織每張表的筆數，加上建立、複製與修改資料的稽核筆數。撥時鐘的紀錄（seed.clock）每次執行都有，不算。 */
async function snapshot(): Promise<Record<string, number>> {
  const tables = await kit.asOwner(async (db) =>
    (await db.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id'
        WHERE c.relkind = 'r' AND n.nspname = 'org' AND has_table_privilege('app_rw', c.oid, 'SELECT') ORDER BY 1`,
    )).rows.map((r) => r.t),
  );
  const out: Record<string, number> = {};
  for (const org of await orgIds()) {
    await withTx({ kind: 'org', orgId: org.id }, async (tx) => {
      for (const t of tables) out[`${org.name}/${t}`] = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.${t} WHERE org_id = current_setting('app.org_id', true)`)).rows[0].n;
      for (const r of (await tx.query<{ k: string; n: number }>(`SELECT coalesce(payload->>'kind', action) AS k, count(*)::int AS n FROM audit.events WHERE action LIKE 'contract.%' OR action LIKE 'movable%' OR action LIKE 'titleholder%' OR action LIKE 'repair.%' OR payload->>'kind' LIKE 'contract.%' GROUP BY 1`)).rows) out[`${org.name}/audit/${r.k}`] = r.n;
    });
  }
  return out;
}

describe.each(RUN_DATES)('執行日 $day（$what）', ({ day }) => {
  let ctx: SeedCtx;
  let storeRoot: string;
  let first: SeedStepResult[];
  let second: SeedStepResult[];
  let before: Record<string, number>;
  let after: Record<string, number>;

  const recOf = <T extends CaseRec = CaseRec>(code: CaseCode) => (ctx.data.cases as readonly CaseRec[]).find((c) => c.code === code) as T;
  const inOrg = <T>(code: OrgCode, fn: (tx: OrgTx) => Promise<T>): Promise<T> => {
    const org = ctx.orgs.get(code)!;
    return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, fn);
  };
  const rowsOf = <T extends Record<string, unknown>>(code: CaseCode, sql: string) => inOrg(recOf(code).host, async (tx) => (await tx.query<T>(sql, [ctx.cases.get(code)])).rows);
  /** 案件的合約，舊的在前。讀法與合約列表相同。 */
  const contractsOf = (code: CaseCode) =>
    inOrg(recOf(code).host, async (tx) => {
      const ids = (await tx.query<{ id: string }>('SELECT id FROM org.contracts WHERE case_id = $1 ORDER BY created_at, id', [ctx.cases.get(code)])).rows.map((r) => r.id);
      const all = await listContracts(tx);
      return ids.map((id) => all.find((c) => c.id === id)!);
    });
  const fieldsOf = (c: Contract) => c.fields as unknown as Record<string, unknown>;

  beforeAll(async () => {
    await kit.reset();
    storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-story-'));
    const now = day === TODAY ? new Date() : new Date(`${day}T23:00:00+08:00`);
    const store = createLocalFileStore(storeRoot);
    ctx = createSeedCtx({ now, store });
    first = await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
    before = await snapshot();
    ctx = createSeedCtx({ now, store });
    second = await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
    after = await snapshot();
  }, 300_000);
  afterAll(() => fs.rmSync(storeRoot, { recursive: true, force: true }));

  it('L-04：第一份的租金打錯，承租人拒簽並寫明理由；複製成新草稿改正後重送，兩份都在合約列表', async () => {
    const [rejected, resent, ...rest] = await contractsOf('L-04');
    expect(rest).toEqual([]);
    expect(rejected).toMatchObject({ status: 'declined', declined_reason: '租金打錯成 15,000' });
    expect((rejected.fields as LeaseContractFields).rent).toBe(15000);
    expect((resent.fields as LeaseContractFields).rent).toBe(11500);
    const history = ctx.data.contracts.find((c) => c.case === 'L-04')!.history;
    const on = (event: string) => history.filter((h) => h.event === event).map((h) => h.on as string);
    const events = await rowsOf<{ contract_id: string; type: string; actor: string; note: string | null; at: Date }>(
      'L-04',
      `SELECT e.contract_id, e.type, e.actor, e.note, e.created_at AS at FROM org.contract_events e JOIN org.contracts c ON c.id = e.contract_id WHERE c.case_id = $1 ORDER BY e.created_at, e.id`,
    );
    const timeline = events.map((e) => [e.contract_id === rejected.id ? 1 : 2, e.type, taipeiDay(e.at)]);
    expect(timeline).toEqual([
      [1, 'created', on('created')[0]],
      [1, 'sent', on('sent_for_signing')[0]],
      [1, 'declined', on('rejected')[0]],
      [2, 'created', on('copied_as_new_draft')[0]],
      [1, 'copied', on('copied_as_new_draft')[0]],
      [2, 'sent', on('sent_for_signing')[1]],
    ]);
    expect(events.find((e) => e.type === 'declined')).toMatchObject({ actor: 'party_b', note: '租金打錯成 15,000' });
    expect(resent.review_delivered_on).toBe(recOf('L-04').delivery!.deliveredOn);
  });

  it('L-04 重送之後輪到承租人簽，案件在簽署中；S-04 輪到次承租人簽', async () => {
    for (const code of ['L-04', 'S-04'] as const) {
      const rec = recOf(code);
      const tenant = ctx.data.tenants.find((t) => rec.awaiting?.kind === 'party' && t.code === rec.awaiting.party)!;
      const signers = await rowsOf<{ email: string; status: string }>(
        code,
        `SELECT g.email, g.status FROM org.signers g JOIN org.sign_tasks t ON t.id = g.sign_task_id JOIN org.contracts c ON c.id = t.subject_id WHERE c.case_id = $1 AND t.status = 'in_progress' ORDER BY g.position`,
      );
      expect(signers.find((s) => s.status === 'pending')?.email, JSON.stringify(signers)).toBe(tenant.email);
      expect(await rowsOf(code, 'SELECT state FROM org.cases WHERE id = $1'), code).toEqual([{ state: 'signing' }]);
    }
  });

  it('L-04 的案件歷程：送簽、被拒簽、新合約、再送簽', async () => {
    const types = (await rowsOf<{ type: string }>('L-04', `SELECT type FROM org.case_events WHERE case_id = $1 AND type LIKE 'contract_%' ORDER BY occurred_at, id`)).map((r) => r.type);
    expect(types).toEqual(['contract_attached', 'contract_sent', 'contract_declined', 'contract_attached', 'contract_sent']);
  });

  it('每件案件至多一位有效的承租人（#1268）', async () => {
    let cases = 0;
    for (const org of await orgIds()) {
      const { rows } = await withTx({ kind: 'org', orgId: org.id }, (tx) =>
        tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.case_members WHERE org_id = current_setting('app.org_id', true) AND relation = 'lessee' AND upper_inf(valid_period) GROUP BY case_id`),
      );
      cases += rows.length;
      expect(rows.filter((r) => r.n > 1), org.name).toEqual([]);
    }
    expect(cases).toBeGreaterThan(0);
  });

  it('L-03：草稿有當事人、租金、押金與期間，內容填齊，只差交付日', async () => {
    const rec = recOf<LeaseCase>('L-03');
    const [draft, ...rest] = await contractsOf('L-03');
    expect(rest).toEqual([]);
    expect(draft).toMatchObject({ status: 'draft', review_delivered_on: null });
    expect(fieldsOf(draft)).toMatchObject({ tenantName: '吳佩珊', tenantEmail: 't.wu@example.com', rent: 9500, deposit: 19000, startDate: rec.termStart, endDate: rec.termEnd });
    expect(fieldsOf(draft).landlordName).toBeTruthy();
    expect(missingFieldsForSendOf(draft)).toEqual([]);
    expect(await rowsOf('L-03', 'SELECT state FROM org.cases WHERE id = $1')).toEqual([{ state: 'draft' }]);
  });

  it('P-03：草稿有雙方當事人、包租租金與期間，附件還沒填，停在準備合約', async () => {
    const rec = recOf('P-03');
    const [draft] = await contractsOf('P-03');
    expect(draft).toMatchObject({ status: 'draft', review_delivered_on: null });
    expect(fieldsOf(draft)).toMatchObject({ rent: 16000, startDate: rec.termStart, endDate: rec.termEnd });
    for (const key of ['landlordName', 'landlordEmail', 'tenantName', 'tenantEmail']) expect(fieldsOf(draft)[key], key).toBeTruthy();
    expect(missingFieldsForSendOf(draft).length).toBeGreaterThan(0);
  });

  it('R-03：草稿有委託人與受託人、委託租金、服務報酬與期間，停在準備合約', async () => {
    const rec = recOf('R-03');
    const [draft] = await contractsOf('R-03');
    expect(draft).toMatchObject({ status: 'draft' });
    // 服務報酬 11,500 是月租金 23,000 的半個月
    expect(fieldsOf(draft)).toMatchObject({ rent: 23000, feeMonths: 0.5, termStart: rec.termStart, termEnd: rec.termEnd, mandataryName: '大城不動產經紀股份有限公司' });
    expect(fieldsOf(draft).mandatorName).toBeTruthy();
    expect(missingFieldsForSendOf(draft).length).toBeGreaterThan(0);
  });

  it('M-06b：合約期間到原訂的結束日，提前終止那天結束', async () => {
    const rec = recOf<ManagementCase>('M-06b');
    const [contract] = await contractsOf('M-06b');
    expect(fieldsOf(contract).termEnd).toBe(rec.originalTermEnd);
    expect(await rowsOf('M-06b', `SELECT state, to_char(term_end, 'YYYY-MM-DD') AS ended, to_char(original_term_end, 'YYYY-MM-DD') AS original FROM org.cases WHERE id = $1`)).toEqual([
      { state: 'terminated', ended: rec.termEnd, original: rec.originalTermEnd },
    ]);
    expect(rec.originalTermEnd! > rec.termEnd!).toBe(true);
  });

  it('L-06a 的退租點交記錄一台冷氣故障，其他設備正常；同一天汰換的就是這筆冷氣拆出的一台', async () => {
    const rec = recOf<LeaseCase>('L-06a');
    const [moveOut] = await rowsOf<{ rows: { movableId: string; name: string; quantity: number; condition: string }[]; note: string; on: string }>(
      'L-06a',
      `SELECT equipment_rows AS rows, note, to_char(inspected_on, 'YYYY-MM-DD') AS on FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_out'`,
    );
    const faulty = moveOut.rows.filter((r) => r.condition.includes('故障'));
    expect(faulty).toEqual([expect.objectContaining({ movableId: ctx.movables.get('MV-01'), name: '冷氣', quantity: 3, condition: expect.stringContaining('一台故障') })]);
    expect(moveOut.rows.filter((r) => r !== faulty[0]).map((r) => r.condition)).toEqual(moveOut.rows.slice(1).map(() => '使用正常'));
    expect(moveOut).toMatchObject({ note: '一台冷氣故障，之後汰換', on: rec.moveOut!.on });
    const [moveIn] = await rowsOf<{ rows: { condition: string }[] }>('L-06a', `SELECT equipment_rows AS rows FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_in'`);
    expect(new Set(moveIn.rows.map((r) => r.condition))).toEqual(new Set(['使用正常']));

    const replaced = await inOrg('OW-LIN', async (tx) =>
      (await tx.query(`SELECT id, split_from_id, quantity, retired_reason, to_char(retired_on, 'YYYY-MM-DD') AS on FROM org.movables WHERE status = 'retired' AND retired_reason = 'replaced'`)).rows,
    );
    expect(replaced).toEqual([{ id: ctx.movables.get('MV-02'), split_from_id: ctx.movables.get('MV-01'), quantity: 1, retired_reason: 'replaced', on: rec.moveOut!.on }]);
    expect(await inOrg('OW-LIN', (tx) => movableLineage(tx, ctx.movables.get('MV-02')!))).toEqual({ replaced: [], currentId: ctx.movables.get('MV-03') });
  });

  it('汰換之後才建立的 L-05a，設備附件是剩下的兩台冷氣與換上的一台（規格 3.2）', async () => {
    const [contract] = await contractsOf('L-05a');
    const annex = (fieldsOf(contract).equipmentAnnex as { movableId: string; quantity: number }[]).map((r) => [r.movableId, r.quantity]);
    expect(new Map(annex as [string, number][])).toEqual(new Map(([['MV-01', 2], ['MV-03', 1], ['MV-04', 1], ['MV-05', 1], ['MV-06', 1]] as const).map(([code, n]) => [ctx.movables.get(code)!, n])));
  });

  it('組織 E 的兩位合夥人是組織自己的所有權人；除濕機仍是歸屬待確認', async () => {
    const holders = await inOrg('E', (tx) => listOrgTitleholders(tx));
    expect(holders.map((h) => [h.name, h.kind, h.relation])).toEqual([['曾○傑', 'natural_person', 'own'], ['羅○婷', 'natural_person', 'own']]);
    const assets = await inOrg('E', (tx) => listAssets(tx, { assetType: 'movable' }));
    expect(assets.map((a) => [a.displayName, a.unconfirmed])).toEqual([[expect.stringContaining('除濕機'), true]]);
  });

  it('刊登標題與詢問者的 email 照資料檔，不帶「示範」與內部代號', async () => {
    const titles: string[] = [];
    const emails: string[] = [];
    for (const org of await orgIds()) {
      await withTx({ kind: 'org', orgId: org.id }, async (tx) => {
        titles.push(...(await tx.query<{ v: string }>(`SELECT title AS v FROM org.listings WHERE org_id = current_setting('app.org_id', true)`)).rows.map((r) => r.v));
        emails.push(...(await tx.query<{ v: string }>(`SELECT email AS v FROM org.listing_inquiries WHERE org_id = current_setting('app.org_id', true)`)).rows.map((r) => r.v));
      });
    }
    expect(titles.sort()).toEqual(ctx.data.listings.map((l) => l.title as string).sort());
    expect(emails.sort()).toEqual(ctx.data.inquiries.map((i) => i.email as string).sort());
    expect(titles.filter((t) => t.includes('示範'))).toEqual([]);
  });

  it('RP-03：代管業者代建與開始處理，稽核和網站一樣標示代操作；自管的 RP-05 沒有標示', async () => {
    const audits = (code: CaseCode) =>
      rowsOf<{ action: string; on_behalf: string | null }>(code, `SELECT action, payload->>'onBehalf' AS on_behalf FROM audit.events WHERE action LIKE 'repair.%' AND payload->>'caseId' = $1 ORDER BY seq`);
    expect(await audits('L-05b')).toEqual([{ action: 'repair.create', on_behalf: 'true' }, { action: 'repair.start', on_behalf: 'true' }]);
    expect(await audits('L-05a')).toEqual([{ action: 'repair.create', on_behalf: null }, { action: 'repair.start', on_behalf: null }]);
  });

  it('缺口清單寫明正式函式做不到的部分：拒簽後複製的合約沒有連結欄位、合夥商號的型態與公同共有', () => {
    const left = first.filter((s) => s.result === 'blocked');
    expect(left.find((s) => s.step.startsWith('合約'))?.reason).toContain('ADR-0006');
    expect(left.find((s) => s.step.startsWith('組織'))?.reason).toContain('公同共有');
    expect(left.filter((s) => /退租與結案|合約簽署|合約草稿/.test(s.step))).toEqual([]);
  });

  it('第二次執行不新增任何資料，也不多寫稽核', () => {
    expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
    expect(after).toEqual(before);
    for (const key of ['全方位租賃股份有限公司/audit/contract.copy', '林小姐/audit/movable.replace', '小日子租賃工作室/audit/titleholder.create']) expect(before[key], key).toBeGreaterThan(0);
  });

  it('每個組織的稽核鏈驗證通過', async () => {
    for (const org of await orgIds()) expect(await withTx({ kind: 'org', orgId: org.id }, (tx) => verifyChain(tx)), org.name).toMatchObject({ ok: true });
  });
});

// 這一段重建資料庫，所以排在最後
describe('重送的合約：中斷後重跑，與舊版種子建的資料', () => {
  const contractsOf = async (ctx: SeedCtx) => {
    const d = ctx.orgs.get('D')!;
    return withTx({ kind: 'org', orgId: d.orgId, partyId: d.admin.partyId }, async (tx) =>
      (await tx.query<{ status: string; rent: number }>(`SELECT status, (fields->>'rent')::int AS rent FROM org.contracts WHERE case_id = $1 ORDER BY created_at, id`, [ctx.cases.get('L-04')])).rows,
    );
  };
  const withStore = async (fn: (store: ReturnType<typeof createLocalFileStore>) => Promise<void>) => {
    await kit.reset();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-story-resume-'));
    try {
      await fn(createLocalFileStore(root));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };

  it('在第一份送簽後、拒簽後、複製後中斷，重跑都接著做，最後只有兩份合約', async () => {
    await withStore(async (store) => {
      const ctx = createSeedCtx({ now: new Date(), store });
      await kit.asSeed(() => runMockSeedWith(ctx, { upTo: 'movables' }));
      const history = ctx.data.contracts.find((c) => c.case === 'L-04')!.history;
      const day = (event: string) => history.find((h) => h.event === event)!.on;
      const until = (at: string) => kit.asSeed(() => runOps(buildOps(ctx).filter((op) => op.at.getTime() < Date.parse(at))));
      await until(`${day('sent_for_signing')}T23:00:00+08:00`);
      expect(await contractsOf(ctx)).toEqual([{ status: 'awaiting_tenant', rent: 15000 }]);
      await until(`${day('rejected')}T23:00:00+08:00`);
      expect(await contractsOf(ctx)).toEqual([{ status: 'declined', rent: 15000 }]);
      await until(`${day('copied_as_new_draft')}T11:00:00+08:00`);
      expect(await contractsOf(ctx)).toEqual([{ status: 'declined', rent: 15000 }, { status: 'draft', rent: 15000 }]);
      await kit.asSeed(() => runOps(buildOps(ctx)));
      expect(await contractsOf(ctx)).toEqual([{ status: 'declined', rent: 15000 }, { status: 'awaiting_tenant', rent: 11500 }]);
    });
  }, 180_000);

  it('舊版種子建的 L-04 只有一份簽署中的合約：重跑不拒簽、不改它', async () => {
    await withStore(async (store) => {
      const now = new Date();
      const old = createSeedCtx({ now, store });
      old.data = { ...old.data, contracts: old.data.contracts.map((c) => (c.case === 'L-04' ? { ...c, derivedFrom: undefined } : c)) } as unknown as typeof old.data;
      await kit.asSeed(() => runMockSeedWith(old, { skipAcceptance: true }));
      const before = await contractsOf(old);
      expect(before).toEqual([{ status: 'awaiting_tenant', rent: 11500 }]);
      const ctx = createSeedCtx({ now, store });
      await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
      expect(await contractsOf(ctx)).toEqual(before);
    });
  }, 180_000);

  /** 示範站上有人替承租人按了拒簽：最新那一份簽署中的合約被拒簽。 */
  const declineLatest = async (ctx: SeedCtx) => {
    const d = ctx.orgs.get('D')!;
    const id = await withTx({ kind: 'org', orgId: d.orgId, partyId: d.admin.partyId }, async (tx) =>
      (await tx.query<{ id: string }>('SELECT id FROM org.contracts WHERE case_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [ctx.cases.get('L-04')])).rows[0].id,
    );
    await kit.asSeed(() => seedSigning(ctx, 'D').signing.simulateEvent({ type: 'contract', id }, 'declined', '改變主意', { at: ctx.now }));
  };

  it('重送的那一份在兩次執行之間被拒簽：重跑仍是兩份，不再複製', async () => {
    await withStore(async (store) => {
      const now = new Date();
      const ctx = createSeedCtx({ now, store });
      await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
      await declineLatest(ctx);
      const again = createSeedCtx({ now, store });
      await kit.asSeed(() => runMockSeedWith(again, { skipAcceptance: true }));
      expect(await contractsOf(again)).toEqual([{ status: 'declined', rent: 15000 }, { status: 'declined', rent: 11500 }]);
    });
  }, 180_000);

  it('舊版種子建的單一合約被拒簽：重跑仍是一份，不複製', async () => {
    await withStore(async (store) => {
      const now = new Date();
      const old = createSeedCtx({ now, store });
      old.data = { ...old.data, contracts: old.data.contracts.map((c) => (c.case === 'L-04' ? { ...c, derivedFrom: undefined } : c)) } as unknown as typeof old.data;
      await kit.asSeed(() => runMockSeedWith(old, { skipAcceptance: true }));
      await declineLatest(old);
      const ctx = createSeedCtx({ now, store });
      await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
      expect(await contractsOf(ctx)).toEqual([{ status: 'declined', rent: 11500 }]);
    });
  }, 180_000);
});
