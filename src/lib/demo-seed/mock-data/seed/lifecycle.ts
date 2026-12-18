import { dispatch } from '../../../case-store/dispatch';
import { assertClock } from '../../../pg/clock';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { CaseRec } from '../cases';
import type { CaseCode } from '../codes';
import { addDays, type SpecDate } from '../dates';
import { blocked, orgOf, record, type SeedCtx } from './ctx';

// 案件走到生命週期的後段：委託到期、委託終止、退租中。每一步都是案件的正式轉移（dispatch），時間用規格的日期，
// 資料庫只對 demo_seeder 放行回溯的時間，並記在稽核鏈（ADR-0115）。已經在目標狀態的案件不再動。

const at = (date: string, hour: number) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00+08:00`);

type Step = { input: Parameters<typeof dispatch>[2]; when: Date; label: string };

/** 這件案件要做的轉移與時間。沒有就是 null。 */
export function lifecycleOf(ctx: SeedCtx, rec: CaseRec): Step | null {
  switch (rec.state) {
    case 'expired':
      // 期限最後一天含，隔天起屆滿（案件模組的規則）
      return rec.termEnd ? { input: { type: 'mandate_expired' }, when: at(addDays(rec.termEnd, 1), 2), label: '委託到期' } : null;
    case 'terminated':
      return rec.termEnd ? { input: { type: 'terminate_mandate', reason: '屋主與業者協議提前終止' }, when: at(rec.termEnd, 15), label: '委託終止' } : null;
    case 'move_out':
      // 規格的退租點交日前 30 天發起退租（沒有退租日的用三天前）
      return {
        input: { type: 'start_move_out' },
        when: at('moveOut' in rec && rec.moveOut ? addDays(rec.moveOut.on, -30) : addDays(ctx.now.toISOString().slice(0, 10) as SpecDate, -3), 10),
        label: '發起退租',
      };
    default:
      return null;
  }
}

export async function runLifecycle(ctx: SeedCtx, rec: CaseRec, step: Step): Promise<void> {
  const caseId = ctx.cases.get(rec.code as CaseCode);
  if (!caseId) return;
  const org = orgOf(ctx, rec.host);
  const actorParty = org.admin.partyId;
  const result = await withTx({ kind: 'org', orgId: org.orgId, partyId: actorParty }, async (tx) => {
    const { rows } = await tx.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting(\'app.org_id\', true)', [caseId]);
    if (!rows[0]) return 'missing' as const;
    if (rows[0].state === rec.state) return 'exists' as const;
    if (rows[0].state !== 'active') return `state:${rows[0].state}` as const;
    await setSeedClock(tx, step.when);
    // 轉移直接寫案件歷程，沒有資料庫函式把關，所以進場先記稽核
    await assertClock(tx, `case.${step.input.type}`, step.when);
    const dispatched = await dispatch(tx, caseId, step.input, { now: step.when, actor: { partyId: actorParty } as never });
    return dispatched.ok ? ('done' as const) : (`rejected:${JSON.stringify((dispatched as { reason?: unknown }).reason ?? '')}` as const);
  });
  if (result === 'done') record(ctx, `案件狀態：${rec.code} ${step.label}`, true);
  else if (result === 'exists') record(ctx, `案件狀態：${rec.code} ${step.label}`, false);
  else if (result !== 'missing') blocked(ctx, `案件狀態：${rec.code} 應為 ${rec.state}`, `${step.label}被案件規則擋下（${result}）`);
}
