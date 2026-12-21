import { displayNameFromEmail } from '../../../auth/email';
import { authorize, Forbidden } from '../../../authorize';
import type { ActionId } from '../../../access';
import { assignBroker, brokerCandidates, brokeredCaseOrg, submitDisclosure } from '../../../brokering';
import { disclosureFileProblem } from '../../../case-documents/disclosure-pdf';
import { prepareDisclosure, sendDisclosure } from '../../../case-documents/property-disclosure';
import { currentDocument } from '../../../case-documents/repository';
import { buildObjectKey, getFileStore, sha256Hex } from '../../../file-store';
import { createPdfWriter } from '../../../pdf';
import { withTx } from '../../../pg/database';
import type { OrgTx } from '../../../pg/with-tx';
import { newUlid } from '../../../pg/ulid';
import { getAssignments } from '../../../practitioner-assignment/repository';
import { BROKER_SLOT } from '../../../practitioner-assignment/broker-slot';
import { documentSubject } from '../../../signing-module';
import type { CaseRec, DisclosureSignature, LeaseCase } from '../cases';
import type { CaseCode } from '../codes';
import type { SpecDate } from '../dates';
import { FlowBlocked } from './contract-flow';
import { orgContextOf, type SeedCtx } from './ctx';
import { asOrg, at } from './move-out';
import type { SeedSigning } from './signing';

// 仲介成交租約的不動產說明書（#1206，ADR-0112 決議 6）。每一步都是正式的函式，和 route 呼叫同一組，先過同一個權限檢查：
// 1. 經紀業者指派自家的經紀人（PUT /api/cases/[id]/brokering/[leaseCaseId]/broker）。
// 2. 經紀業者上傳說明書（POST 同一層的 disclosure）。
// 3. 主辦組織送簽（POST /api/cases/[id]/documents/property-disclosure/send）。
// 4. 依序由經紀人、出租人、承租人簽章。
// 法律依據：經紀業條例第 22 條第 1 項第 5 款（經紀人簽章）、第 23 條第 2 項（解說前先經出租人簽章）、第 24 條第 1 項（承租人簽章）。
// 所以說明書在租賃契約書送簽之前完成，時間由 case-flow.ts 的 planOf 保證。
// 能重複執行：每一步先看說明書與席位現在的狀態，做過的不再做，不寫檔、不寫稽核。

export interface DisclosurePlan {
  uploadAt: Date;
  sentAt: Date;
  /** 依簽署順序：經紀人、出租人、承租人。 */
  signAt: readonly [Date, Date, Date];
  completedAt: Date;
  /** 完成的臺北日期。 */
  completedOn: SpecDate;
}

/** 說明書的時間：規格每位簽署人的日期。出租人有好幾位共有人時，平台上由一位簽，取最後一天。沒有說明書的案件回 null。 */
export function disclosurePlanOf(rec: CaseRec): DisclosurePlan | null {
  if (rec.kind !== 'lease' || !rec.propertyDisclosure) return null;
  const lastOf = (role: DisclosureSignature['role']) => rec.propertyDisclosure!.filter((s) => s.role === role).map((s) => s.signedOn).sort().at(-1)!;
  const [broker, lessor, tenant] = [lastOf('經紀人'), lastOf('出租人'), lastOf('承租人')];
  return {
    uploadAt: at(broker, 8, 30),
    sentAt: at(broker, 9),
    // 出租人和經紀人同一天簽時排在經紀人之後；隔天簽時排在承租人之前
    signAt: [at(broker, 10), lessor === broker ? at(lessor, 11) : at(lessor, 8), tenant === broker ? at(tenant, 12) : at(tenant, 9)],
    completedAt: tenant === broker ? at(tenant, 12, 30) : at(tenant, 9, 30),
    completedOn: tenant,
  };
}

/** route 的權限檢查。被拒絕時丟 FlowBlocked，記成做不到。 */
const allowed = (action: ActionId, object: { type: 'case' | 'contract'; id: string }) => async (tx: OrgTx) => {
  try {
    await authorize(tx, action, object);
  } catch (error) {
    if (error instanceof Forbidden) throw new FlowBlocked(`${action} 被權限檢查擋下（${error.reason}）`);
    throw error;
  }
};

/** 居間的經紀業者、簽章的經紀人與委託租賃案件。 */
function brokerageOf(ctx: SeedCtx, rec: CaseRec) {
  const brokerage = (rec as LeaseCase).brokerage;
  const prerequisite = rec.links.find((l) => l.kind === 'brokered_under')?.prerequisite;
  const mandateCaseId = prerequisite ? ctx.cases.get(prerequisite as CaseCode) : undefined;
  if (!brokerage || !mandateCaseId) throw new FlowBlocked('找不到居間的委託租賃案件');
  return { ...brokerage, mandateCaseId };
}

/** 經紀業者指派規格的經紀人。已有經紀人的不動。 */
export async function assignDisclosureBroker(ctx: SeedCtx, s: SeedSigning, rec: CaseRec, leaseCaseId: string, contractId: string, when: Date): Promise<void> {
  if ((await s.inOrg((tx) => getAssignments(tx, contractId))).some((a) => a.slot === BROKER_SLOT)) return;
  const { org, broker, mandateCaseId } = brokerageOf(ctx, rec);
  const actorPartyId = orgContextOf(ctx, org).partyId;
  await asOrg(ctx, org, when, 'brokering.assign', allowed('mandate.broker_lease', { type: 'case', id: mandateCaseId }), async (tx) => {
    const candidate = (await brokerCandidates(tx, when)).find((c) => c.name === displayNameFromEmail(broker));
    if (!candidate) throw new FlowBlocked('經紀業者沒有可簽章的指定經紀人');
    if (!(await assignBroker(tx, { leaseCaseId, mandateCaseId, employmentId: candidate.employmentId, actorPartyId, now: when }))) throw new FlowBlocked('指派經紀人被擋下');
  });
}

/** 示範的不動產說明書：一頁 PDF，沒有地址、姓名與其他個資。 */
async function disclosurePdf(): Promise<Uint8Array> {
  const w = await createPdfWriter();
  w.center('不動產說明書', 18, 16);
  w.text('示範資料，不是真實的不動產說明書。');
  return w.doc.save();
}

async function upload(ctx: SeedCtx, rec: CaseRec, leaseCaseId: string, when: Date): Promise<void> {
  const { org, mandateCaseId } = brokerageOf(ctx, rec);
  const check = allowed('mandate.broker_lease', { type: 'case', id: mandateCaseId });
  const bytes = await disclosurePdf();
  const problem = await disclosureFileProblem(bytes);
  if (problem) throw new Error(problem);
  const owner = await withTx(orgContextOf(ctx, org), (tx) => brokeredCaseOrg(tx, leaseCaseId));
  if (!owner) throw new FlowBlocked('租約已送簽，或不是居間這件案件的租約');
  // 寫檔在交易外（與 route 相同）。登記沒成功時刪掉，不留孤兒檔
  const store = ctx.deps.store ?? getFileStore('general');
  const key = buildObjectKey(owner, 'case-documents', `${newUlid()}.pdf`);
  await store.write(key, bytes, { contentType: 'application/pdf' });
  try {
    await asOrg(ctx, org, when, 'disclosure.submit', check, async (tx) => {
      const saved = await submitDisclosure(tx, { leaseCaseId, mandateCaseId, file: { key, sha256: sha256Hex(bytes), name: '不動產說明書.pdf', byteSize: bytes.byteLength }, now: when });
      if (!saved) throw new FlowBlocked('不動產說明書簽署中或已完成，不能換檔');
    });
  } catch (error) {
    await store.delete(key);
    throw error;
  }
}

/** 把說明書推進到「直到 until 為止該做的事」：上傳、送簽、三方簽章、完成。回傳有沒有做事。 */
export async function driveDisclosure(ctx: SeedCtx, s: SeedSigning, rec: CaseRec, caseId: string, plan: DisclosurePlan, until: Date): Promise<boolean> {
  const due = (when: Date) => until.getTime() >= when.getTime();
  const load = () => s.inOrg((tx) => currentDocument(tx, caseId, 'property_disclosure'));
  let acted = false;
  let document = await load();
  if (document?.status === 'completed') return false;
  if (!document || document.status === 'declined' || document.status === 'voided') {
    if (!due(plan.uploadAt)) return false;
    await upload(ctx, rec, caseId, plan.uploadAt);
    document = (await load())!;
    acted = true;
  }
  if (document.status === 'draft') {
    if (!due(plan.sentAt)) return acted;
    s.setClock(plan.sentAt);
    const contractId = await s.inOrg(async (tx) => (await tx.query<{ id: string }>('SELECT org.case_contract_id(org_id, id) AS id FROM org.cases WHERE id = $1', [caseId])).rows[0].id);
    const prepared = await asOrg(ctx, rec.host, plan.sentAt, 'disclosure.send', allowed('contract.draft_send', { type: 'contract', id: contractId }), (tx) => s.withRegistryIn(tx, () => prepareDisclosure(tx, caseId, plan.sentAt)));
    if (!prepared.ok) throw new FlowBlocked(`不動產說明書送不出去：${prepared.message}`);
    await sendDisclosure(prepared, { signing: s.signing, at: plan.sentAt, files: ctx.deps.store });
    acted = true;
  }
  const documentId = document.id;
  const subject = documentSubject('property_disclosure', documentId);
  const signed = await s.inOrg(async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.signers g JOIN org.sign_tasks t ON t.id = g.sign_task_id WHERE t.subject_id = $1 AND g.status = 'signed'`, [documentId])).rows[0].n);
  for (const when of plan.signAt.slice(signed)) {
    if (!due(when)) return acted;
    s.setClock(when);
    await s.signing.simulateEvent(subject, 'signed', undefined, { at: when });
    acted = true;
  }
  if (!due(plan.completedAt) || (await load())?.status === 'completed') return acted;
  s.setClock(plan.completedAt);
  await s.signing.simulateEvent(subject, 'completed', undefined, { at: plan.completedAt });
  return true;
}
