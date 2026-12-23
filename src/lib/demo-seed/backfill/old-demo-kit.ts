import { setReviewDelivery } from '../../contracts';
import type { CaseRec, LeaseCase } from '../mock-data/cases';
import type { CaseCode } from '../mock-data/codes';
import { shiftDate } from '../mock-data/dates';
import { assignPractitioners, planOf, prepareAtOf } from '../mock-data/seed/case-flow';
import { buildOps, RANK, runOps, type Op } from '../mock-data/seed/chronicle';
import { leasePatch } from '../mock-data/seed/contract-fields';
import { contractIdOfCase, fillAndDeliver } from '../mock-data/seed/contract-flow';
import type { MockSeedDeps, SeedCtx } from '../mock-data/seed/ctx';
import { seedHostMovables } from '../mock-data/seed/movables';
import { seedRepairs } from '../mock-data/seed/repairs';
import { createSeedCtx, runMockSeedWith } from '../mock-data/seed/run';
import { seedSigning } from '../mock-data/seed/signing';

// 測試用：重現 #1205、#1206、#1207 之前的種子建好的示範站（#1214）。
// 和真的舊版種子的差別由 scripts/demo-backfill/rehearse-local.sh 把關：演練直接執行舊版 commit 的種子。
// 舊版沒有：入住點交、入帳、代辦申請與 M-01、待核對的紙本同意書、承租人回報的修繕、組織 E 的合夥人、步驟 3 草稿的內容。
// 仲介成交的 L-05b、L-05c、L-05d 停在草稿：內容與交付日已填、執業人員已指派，送簽被「先完成不動產說明書」擋下。

const LATER_OPS = /^(入住點交|入帳確認|代辦申請|紙本同意書|管理方的動產)|^案件 M-01$|^合約 L-05[bcd]$|^草稿 (L-03|P-03|R-03)$/;

async function fillBrokeredDraft(ctx: SeedCtx, rec: LeaseCase): Promise<void> {
  const s = seedSigning(ctx, rec.host);
  const contractId = await contractIdOfCase(s, ctx.cases.get(rec.code as CaseCode)!);
  const plan = planOf(ctx, rec);
  const at = prepareAtOf(plan);
  s.setClock(at);
  s.useRegistry();
  try {
    await fillAndDeliver(s, contractId, await leasePatch(ctx, rec, s, contractId), { sentAt: plan.sentAt, signedAt: [] }, at);
    await assignPractitioners(ctx, s, contractId, rec, at);
    // 指派改了欄位：交付日排最後記，才不會被清空、也不會早於改動日（#1312）
    if (plan.deliveredOn) await s.inOrg((tx) => setReviewDelivery(tx, contractId, plan.deliveredOn!));
  } finally {
    s.releaseRegistry();
  }
}

export async function buildOldDemo(deps: MockSeedDeps): Promise<SeedCtx> {
  const ctx = createSeedCtx(deps);
  const cases = ctx.data.cases as unknown as CaseRec[];
  // 舊版種子的 L-05a 在 8 月 20 日建立，#1231 改成 9 月 1 日
  cases.find((c) => c.code === 'L-05a')!.createdOn = shiftDate('2026-08-20', ctx.offsetDays);
  await runMockSeedWith(ctx, { upTo: 'movables' });
  const all = buildOps(ctx);
  const ops: Op[] = all.filter((op) => !LATER_OPS.test(op.label));
  for (const rec of cases.filter((c): c is LeaseCase => ['L-05b', 'L-05c', 'L-05d'].includes(c.code))) {
    ops.push({ at: prepareAtOf(planOf(ctx, rec)), rank: RANK.contract, label: `合約 ${rec.code}`, run: () => fillBrokeredDraft(ctx, rec) });
  }
  const movables = all.find((op) => op.label === '管理方的動產')!;
  ops.push({
    ...movables,
    run: async () => {
      await seedHostMovables(ctx, new Date(movables.at.getTime() + 3_600_000));
      ctx.clockAt = null;
    },
  });
  await runOps(ops);
  const data = ctx.data as { repairs: unknown };
  data.repairs = ctx.data.repairs.filter((r) => r.code === 'RP-05');
  await seedRepairs(ctx);
  return ctx;
}
