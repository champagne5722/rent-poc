import { displayNameFromEmail } from '../../../auth/email';
import { getContract } from '../../../contracts';
import { getAssignments, replaceAssignments } from '../../../practitioner-assignment/repository';
import { loadSeatOptions, resolveAssignmentFacts, validateAssignments } from '../../../practitioner-assignment/service';
import { getPracticeRegistry } from '../../../practice-registry';
import { refreshPracticeFields } from '../../../practice-platform-fields';
import { withSignatory } from '../../../contract-types/signatory';
import { saveDraft, setReviewDelivery } from '../../../contracts';
import { loadContractRoutingFacts } from '../../../signature-routing/repository';
import type { OrgTx } from '../../../pg/with-tx';
import type { PractitionerAssignmentInput } from '../../../practitioner-assignment/seats';
import type { CaseRec } from '../cases';
import { addDays, type SpecDate } from '../dates';
import { accountOf, blocked, orgOf, type SeedCtx } from './ctx';
import { contractIdOfCase, FlowBlocked, sendAndSign, fillAndDeliver } from './contract-flow';
import type { SeedSigning } from './signing';
import { ensureCoOwnerConsents } from './consents';
import { driveSubleaseConsent } from './sublease-consent';
import { driveRejection, type RejectionPlan } from './rejection';
import { assignDisclosureBroker, disclosurePlanOf, driveDisclosure, type DisclosurePlan } from './disclosure';

// 一件案件的合約，從草稿走到規格要的狀態（送簽、簽署中、完成）。時間照規格的日期推：
// 規格的合約歷程有日期的用它，沒有的依案件建立日與審閱期（交付後滿三個曆日才能線上送簽）推。

const taipei = (date: string, hour: number, minute = 0) => new Date(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`);

export interface CasePlan {
  deliveredOn: string;
  sentAt: Date;
  /** 每位簽署人簽署的日期（依簽署順序）。 */
  signedOn: string[];
  /** 簽署人簽完後合約完成的日期。沒有時只推進到 signedOn。 */
  completedOn?: string;
  /** 規格的合約歷程有拒簽：第一份合約送簽、被拒簽，複製成新草稿後再送簽（rejection.ts）。全部早於 deliveredOn 那一天的填寫時間。 */
  rejection?: RejectionPlan;
  /** 仲介成交的租約：不動產說明書的時間。全部早於 sentAt。 */
  disclosure?: DisclosurePlan;
}

function historyOf(ctx: SeedCtx, code: string) {
  return ctx.data.contracts.find((c) => c.case === code);
}

/**
 * 案件的建立時間：規格的建立日中午。下游案件（代管、居間、包租之下）的前提案件要先生效才建得出來，
 * 規格的建立日早於前提案件生效日時，順延到前提案件生效之後一小時。
 */
export function createAtOf(ctx: SeedCtx, rec: CaseRec): Date {
  let at = new Date(`${rec.createdOn}T12:00:00+08:00`);
  for (const link of rec.links) {
    const prerequisite = (ctx.data.cases as readonly CaseRec[]).find((c) => c.code === link.prerequisite);
    if (!prerequisite || prerequisite.state === 'draft') continue;
    const ready = new Date(completeAtOf(planOf(ctx, prerequisite)).getTime() + 3_600_000);
    if (ready.getTime() > at.getTime()) at = ready;
  }
  return at;
}

export function planOf(ctx: SeedCtx, rec: CaseRec): CasePlan {
  const contract = historyOf(ctx, rec.code);
  const history = contract?.history ?? [];
  const on = (event: string, last = true) => {
    const found = history.filter((h) => h.event === event).map((h) => h.on);
    return (last ? found[found.length - 1] : found[0]) as SpecDate | undefined;
  };
  const createdDate = createAtOf(ctx, rec).toISOString();
  const createdTaipei = new Date(new Date(createdDate).getTime() + 8 * 3_600_000).toISOString().slice(0, 10) as SpecDate;
  const wantDelivered = (on('delivered') ?? rec.delivery?.deliveredOn ?? addDays(rec.createdOn, 1)) as SpecDate;
  const delivered = (wantDelivered > createdTaipei ? wantDelivered : addDays(createdTaipei, 1)) as SpecDate;
  // 線上送簽要在交付全文後滿三個曆日（審閱期）。規格的送簽日早於這個日期時，順延到最早可送簽的那一天
  const earliest = addDays(delivered, 4) as SpecDate;
  const given = on('sent_for_signing') as SpecDate | undefined;
  let sent = (given && given >= earliest ? given : earliest) as SpecDate;
  // 仲介成交的租約：說明書完成之後租約才送簽（經紀業條例第 23、24 條，ADR-0112 決議 6）。排在完成之前時順延到隔天
  const disclosure = disclosurePlanOf(rec);
  if (disclosure && taipei(sent, 10).getTime() <= disclosure.completedAt.getTime()) sent = addDays(disclosure.completedOn, 1);
  const signedDates = ((contract?.signing ?? []) as ReadonlyArray<{ status: string; signedOn?: string }>).filter((s) => s.status === 'signed' && s.signedOn).map((s) => s.signedOn!).sort();
  const completed = on('completed');
  const plan: CasePlan = {
    deliveredOn: delivered,
    sentAt: taipei(sent, 10),
    signedOn: signedDates,
    ...(completed ? { completedOn: completed } : {}),
    ...(disclosure ? { disclosure } : {}),
  };
  const previous = contract && 'derivedFrom' in contract ? contract.derivedFrom : undefined;
  if (previous) {
    const firstDelivered = addDays(createdTaipei, 1);
    const firstSent = [on('sent_for_signing', false)!, addDays(firstDelivered, 4)].sort().at(-1)!;
    plan.rejection = {
      deliveredOn: firstDelivered,
      prepareAt: taipei(firstDelivered, 12),
      sentAt: taipei(firstSent, 10),
      rejectedAt: taipei(previous.rejectedOn, 11),
      copiedAt: taipei(on('copied_as_new_draft')!, 10),
      rejectedBy: ctx.data.tenants.find((t) => t.code === previous.rejectedBy)!.email,
      reason: previous.reason,
      rent: previous.rent,
    };
  }
  return plan;
}

/** 簽署人的 email，依簽署順序（兼任合併後）。 */
async function signerEmailsOf(s: SeedSigning, contractId: string): Promise<string[]> {
  return s.inOrg(async (tx) =>
    (await tx.query<{ email: string }>('SELECT g.email FROM org.signers g JOIN org.sign_tasks t ON t.id = g.sign_task_id WHERE t.subject_id = $1 ORDER BY g.position', [contractId])).rows.map((r) => r.email),
  );
}

/**
 * 只送到簽署中的合約要先簽幾位。規格寫了「輪到某個組織簽」時，簽到那個組織的第一位簽署人之前為止（#937：R-04 輪到委託人簽，委託人是第一位）。
 * 規格寫了輪到承租人或次承租人簽時，簽到他之前為止（#1231：L-04 的承租人、S-04 的次承租人都是第一位）。
 * 沒寫時照規格已簽的人數，至少一位、最多到最後一位之前。
 */
export function signedBeforeAwaited(ctx: SeedCtx, rec: CaseRec, emails: readonly string[], specSigned: number): number {
  const awaiting = rec.awaiting;
  if (awaiting?.kind === 'org' && awaiting.action === 'sign') {
    const members = new Set(ctx.data.accounts.filter((a) => a.memberships.some((m) => m.org === awaiting.org)).map((a) => a.email as string));
    const index = emails.findIndex((e) => members.has(e));
    if (index >= 0) return index;
  }
  if (awaiting?.kind === 'party' && awaiting.action === 'sign') {
    const tenant = ctx.data.tenants.find((t) => t.code === awaiting.party);
    const index = emails.findIndex((e) => e === tenant?.email);
    if (index >= 0) return index;
  }
  const count = emails.length;
  return Math.min(Math.max(specSigned, count > 1 ? 1 : 0), Math.max(count - 1, 0));
}

/**
 * 當事人簽署人：先取與承辦人是同一個人的成員。簽署人的姓名要有核對來源（#1287），只有持有已驗證證書與任職的人有，
 * 示範資料裡就是承辦的執業人員。找不到同名的成員時取第一位（送簽前檢查會說明姓名沒有核對過）。
 */
function partySignerOf<S extends { id: string; name: string }>(entity: { partySigners: readonly S[] }, practitioner: { name: string }): S | undefined {
  return entity.partySigners.find((s) => s.name === practitioner.name) ?? entity.partySigners[0];
}

/** 執業人員席位：自家的執業主體與案件承辦人（找不到同名時取第一位）。經紀人席位由經紀業者自己指派，不在這裡。席位都已指派時不動。 */
export async function assignPractitioners(ctx: SeedCtx, s: SeedSigning, contractId: string, rec: CaseRec, at: Date): Promise<void> {
  const loaded = await s.inOrg((tx) => loadContractRoutingFacts(tx, contractId));
  if (!loaded.ok) throw new FlowBlocked(loaded.reason);
  const resolution = getPracticeRegistry();
  const options = await loadSeatOptions(loaded.facts, resolution, at.toISOString());
  if (!options.available) throw new FlowBlocked(options.reason);
  const wanted = displayNameFromEmail(rec.assignee);
  const assignments: PractitionerAssignmentInput[] = [];
  for (const seat of options.seats) {
    if (seat.external) continue;
    const entity = seat.entities.find((e) => !e.blockedReason);
    if (!entity) throw new FlowBlocked(`席位 ${seat.label} 沒有可選的執業主體`);
    const practitioner = entity.practitioners.find((p) => p.name === wanted) ?? entity.practitioners[0];
    if (!practitioner) throw new FlowBlocked(`席位 ${seat.label} 沒有可簽署的執業人員`);
    assignments.push({ slot: seat.ruleId, entityId: entity.id, practitionerId: practitioner.id, partySignerId: seat.partyRole ? (partySignerOf(entity, practitioner)?.id ?? null) : null });
  }
  const stored = await s.inOrg((tx) => getAssignments(tx, contractId));
  if (assignments.every((a) => stored.some((x) => x.slot === a.slot))) return;
  const error = await validateAssignments(loaded.facts, assignments, resolution, stored);
  if (error) throw new FlowBlocked(error);
  const resolved = await resolveAssignmentFacts(loaded.facts, assignments, resolution);
  if (!resolved.ok) throw new FlowBlocked(resolved.error);
  await s.inOrg(async (tx: OrgTx) => {
    const locked = await getContract(tx, contractId, 'update');
    if (!locked || locked.status !== 'draft') return;
    await replaceAssignments(tx, contractId, assignments, resolved.value.seats);
    let fields = locked.fields;
    for (const fill of resolved.value.partyFills) fields = withSignatory({ contract_type: locked.contract_type, fields }, fill.role, { name: fill.name, email: fill.email });
    fields = await refreshPracticeFields(tx, locked, fields);
    await saveDraft(tx, contractId, { fields, signature_fields: locked.signature_fields }, at);
  });
}

export interface DriveInput {
  ctx: SeedCtx;
  rec: CaseRec;
  caseId: string;
  /** 合約欄位的補值：依案件種類算出的當事人、租金、租期。 */
  patch: (s: SeedSigning, contractId: string) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** 簽到哪裡：signing 只送簽（與規格已簽的人數），completed 全員簽完。 */
  target: 'signing' | 'completed';
}

/** 每個簽署事件的時間：規格有日期的用它，沒有的接在最後一個日期（或送簽日）之後，每位多一天。 */
export function signAtOf(plan: CasePlan, index: number): Date {
  const dates = plan.signedOn;
  const date = dates[index] ?? addDays((dates[dates.length - 1] ?? (plan.sentAt.toISOString().slice(0, 10) as SpecDate)) as SpecDate, dates.length === 0 ? index + 1 : index - dates.length + 1);
  return taipei(date, 11 + index);
}

export function prepareAtOf(plan: CasePlan): Date {
  return taipei(plan.deliveredOn, 12);
}

export function completeAtOf(plan: CasePlan): Date {
  // 簽署人數在送簽之後才知道（最多 3 位），完成時間用保守的下限，下游案件的建立時間靠它排在前提案件生效之後
  const lastSign = signAtOf(plan, Math.max(plan.signedOn.length, 3) - 1);
  const floor = lastSign.getTime() + 3_600_000;
  return new Date(plan.completedOn ? Math.max(taipei(plan.completedOn, 15).getTime(), floor) : floor);
}

/** 這件案件的合約在哪些時間點有事要做。 */
export function contractMoments(plan: CasePlan, target: 'signing' | 'completed'): Date[] {
  const times = [prepareAtOf(plan), plan.sentAt];
  if (plan.rejection) times.push(plan.rejection.prepareAt, plan.rejection.sentAt, plan.rejection.rejectedAt, plan.rejection.copiedAt);
  if (plan.disclosure) times.push(plan.disclosure.uploadAt, plan.disclosure.sentAt, ...plan.disclosure.signAt, plan.disclosure.completedAt);
  const signers = target === 'completed' ? 5 : Math.max(plan.signedOn.length, 1);
  for (let i = 0; i < signers; i += 1) times.push(signAtOf(plan, i));
  if (target === 'completed') times.push(completeAtOf(plan), new Date(signAtOf(plan, 4).getTime() + 3_600_000));
  return times;
}

/** 把合約推進到「直到 until 為止該做的事」。能重複呼叫：每一步先看合約現在的狀態。 */
export async function advanceContract(s: SeedSigning, input: DriveInput, until: Date): Promise<'advanced' | 'exists'> {
  const { ctx, rec, caseId, target } = input;
  const rejection = planOf(ctx, rec).rejection;
  let acted = false;
  if (rejection) {
    const previous = await driveRejection(ctx, s, input, rejection, until);
    acted = previous.acted;
    if (!previous.done) return acted ? 'advanced' : 'exists';
  }
  const contractId = await contractIdOfCase(s, caseId);
  const contract = await s.inOrg((tx) => getContract(tx, contractId));
  if (!contract) throw new FlowBlocked(`${rec.code} 讀不到合約 ${contractId}`);
  if (contract.status === 'completed') return 'exists';
  const plan = planOf(ctx, rec);
  s.useRegistry();
  try {
    if (contract.status === 'draft') {
      if (until.getTime() < prepareAtOf(plan).getTime()) return acted ? 'advanced' : 'exists';
      // 從拒簽的合約複製來的草稿帶著舊的簽名框與寫錯的租金，要改正
      const copied = plan.rejection && (contract.fields as { rent?: unknown }).rent === plan.rejection.rent;
      if (contract.signature_fields.length === 0 || copied) {
        s.setClock(prepareAtOf(plan));
        await ensureCoOwnerConsents(ctx, rec, new Date(prepareAtOf(plan).getTime() - 3_600_000));
        // 交付日排在指派之後記：指派改欄位，記錄過的交付日會被清空，重記的日期不得早於改動日（#1312）
        await fillAndDeliver(s, contractId, await input.patch(s, contractId), { sentAt: plan.sentAt, signedAt: [] }, prepareAtOf(plan));
        acted = true;
      }
      // 指派不和填欄位綁在一起：上次停在兩者之間時，重跑要補得上
      s.setClock(prepareAtOf(plan));
      await assignPractitioners(ctx, s, contractId, rec, prepareAtOf(plan));
      // 內容（含指派）都改完才記交付日；已經記過的（上次跑到一半）不重記
      const redelivered = await s.inOrg(async (tx) => (await getContract(tx, contractId))!.review_delivered_on === null && (await setReviewDelivery(tx, contractId, plan.deliveredOn), true));
      acted ||= redelivered;
      if (plan.disclosure) {
        acted = (await assignDisclosureBroker(ctx, s, rec, caseId, contractId, prepareAtOf(plan))) || acted;
        acted = (await driveDisclosure(ctx, s, rec, { caseId, contractId }, plan.disclosure, until)) || acted;
      }
      if (until.getTime() < plan.sentAt.getTime()) return acted ? 'advanced' : 'exists';
      s.setClock(plan.sentAt);
      const sent = await sendAndSign(s, contractId, { sentAt: plan.sentAt, signedAt: [] }, target);
      if (sent.kind !== 'sent') throw new FlowBlocked(`${describeSendFailure(sent)}（交付日 ${plan.deliveredOn}，送簽 ${plan.sentAt.toISOString()}）`);
      acted = true;
    }
    // 包租契約書送簽的同一個動作送出附件二，出租人在第一個簽署時點簽完（只送到簽署中的案件不簽）
    if (rec.kind === 'master_lease') {
      const consentSent = new Date(plan.sentAt.getTime() + 5 * 60_000);
      const consentDone = target === 'completed' ? new Date(Math.max(signAtOf(plan, 0).getTime() - 30 * 60_000, consentSent.getTime() + 60_000)) : null;
      acted = (await driveSubleaseConsent(s, caseId, { sentAt: consentSent, completeAt: consentDone }, until)) || acted;
    }
    const emails = await signerEmailsOf(s, contractId);
    const specSigned = target === 'completed' ? emails.length : signedBeforeAwaited(ctx, rec, emails, plan.signedOn.length);
    // 簽署任務是點點簽沙盒的真任務時，不論這次是 live 還是 mock 模式，一律不代簽：沙盒無法替簽署人簽，
    // 模擬服務商也碰不到它（同一個資料庫先 live 後 mock 重跑，也不會把沙盒任務標成已簽）。規格要求前面的人已簽時，逐項列出做不到
    const provider = await s.inOrg(async (tx) => (await tx.query<{ provider: string }>('SELECT provider FROM org.sign_tasks WHERE subject_id = $1', [contractId])).rows[0]?.provider);
    if (provider === 'dottedsign') {
      if (specSigned > 0) blockedBySandbox(ctx, rec, specSigned);
      return acted ? 'advanced' : 'exists';
    }
    const toSign = specSigned;
    const done = await s.inOrg(async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.signers g JOIN org.sign_tasks t ON t.id = g.sign_task_id WHERE t.subject_id = $1 AND g.status = 'signed'`, [contractId])).rows[0].n);
    const subject = { type: 'contract', id: contractId } as const;
    let last = plan.sentAt;
    for (let i = done; i < toSign; i += 1) {
      const at = new Date(Math.max(signAtOf(plan, i).getTime(), last.getTime() + 60_000));
      if (until.getTime() < at.getTime()) return acted ? 'advanced' : 'exists';
      s.setClock(at);
      await s.signing.simulateEvent(subject, 'signed', undefined, { at });
      last = at;
      acted = true;
    }
    if (target === 'completed') {
      const at = new Date(Math.max(completeAtOf(plan).getTime(), last.getTime() + 60_000));
      if (until.getTime() < at.getTime()) return acted ? 'advanced' : 'exists';
      const now = (await s.inOrg(async (tx) => (await getContract(tx, contractId))!.status)) as string;
      if (now !== 'completed') {
        s.setClock(at);
        await s.signing.simulateEvent(subject, 'completed', undefined, { at });
        acted = true;
      }
    }
    return acted ? 'advanced' : 'exists';
  } finally {
    s.releaseRegistry();
  }
}

/** 規格要求前面 n 位簽署人已簽，但沙盒無法替他們簽：記進做不到的項目，同一案件只記一次。 */
function blockedBySandbox(ctx: SeedCtx, rec: CaseRec, signedBefore: number): void {
  const step = `合約簽署（點點簽沙盒）：${rec.code}（${rec.state}）`;
  if (ctx.steps.some((entry) => entry.step === step)) return;
  blocked(ctx, step, `規格要求前面 ${signedBefore} 位簽署人已簽、輪到後面的人。點點簽沙盒無法替前面的簽署人簽，所以這份合約送簽後沒有人簽署，目前輪到第一位簽署人，示範時可用「取得簽署連結」真的簽`);
}

function describeSendFailure(result: { kind: string } & Record<string, unknown>): string {
  if (result.kind === 'refused') return `${String(result.message)}${result.extra ? JSON.stringify(result.extra) : ''}`;
  if (result.kind === 'reasons') return `${String(result.error)} ${JSON.stringify(result.reasons)}`;
  return `${result.kind} ${JSON.stringify(result.error ?? '')}`;
}

export { accountOf, orgOf };
