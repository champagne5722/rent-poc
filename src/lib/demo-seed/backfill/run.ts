import { appendAudit } from '../../audit';
import { attachContract } from '../../case-store';
import { currentDocument } from '../../case-documents/repository';
import { prepareConsentOfCase, sendSubleaseConsent } from '../../case-documents/sublease-consent';
import { OPERATOR_REPRESENTATIVE_LABEL, operatorRepresentativeIssues } from '../../contract-types/lease-family';
import { practiceRoleOf } from '../../contract-types/signatory';
import { copyContractAsDraft, getContract, getContractCaseId, saveDraft, setDraftSigningMethod, setReviewDelivery } from '../../contracts';
import { sendContractForSigning } from '../../contracts/send';
import { refreshFieldsForSend } from '../../contracts/send-check';
import { withTx } from '../../pg/database';
import { taipeiToday } from '../../jobs/dates';
import { loadMasterLeaseSendFacts } from '../../master-lease-validity/facts';
import { masterLeaseProblem } from '../../master-lease-validity/rules';
import { copyMandateItems } from '../../mandate-schedule/repository';
import { contractSubject, documentSubject } from '../../signing-module';
import type { SigningModule } from '../../signing-module/module';
import { AUTOMATION_TASK_THRESHOLD, TaskQuotaExceeded } from '../../signing-module/task-quota';
import { seedAcceptance } from '../mock-data/seed/acceptance';
import { seedAcceptanceMandates } from '../mock-data/seed/acceptance-mandate';
import { seedAcceptancePrepared } from '../mock-data/seed/acceptance-prepared';
import { seedRenewalDemo } from '../mock-data/seed/renewal-demo';
import { backfillHistory, type HistoryResult } from './history';
import { backfillListingPhotos, bump, demoListingStatus, type DemoListingStatus } from './listings';
import { createSeedCtx, runMockSeedWith } from '../mock-data/seed/run';
import type { MockSeedDeps, OrgHandle, SeedCtx, SeedStepResult } from '../mock-data/seed/ctx';
import { liveProviderOf, seedSigningFor, type SeedSigning } from '../mock-data/seed/signing';

// 示範站「只補不刪」（#1091）。示範站不清空，補齊新版種子有、示範站沒有的部分：
// 1. 補「新版種子有、示範站沒有」的部分：示範案件的點交、入帳、仲介成交的租約、修繕、代辦申請與同意書（#1214，history.ts），
//    以及驗收專用的組織與案件（#1059、#1188）。
//    刊登的照片與說明（#1327）：舊種子放的平面示意圖換成實景照片（listings.ts，只換確定是種子產生、使用者沒動過的）。
//    不整份重跑種子：案件、申請這些歷史資料依執行日平移，示範站建好之後換一天再跑，申請會送出失敗（租賃單位已被占用）。
//    所以只跑「帳號、組織」兩步建立脈絡（每一步先檢查再建，已存在的不改不刪），再逐項補。
//    之後種子新增的資料要能補進既有的示範站：和示範案件有關的加在 history.ts，其他的加在 backfillSeed，並在測試加對照。
// 2. 示範組織裡簽署中、掛在模擬服務商的合約與附件二，照產品的正常規則改送點點簽沙盒：
//    先撤回送簽，合約再複製為新草稿，記交付日，重新送簽到沙盒。全部走正式的函式，不直接改資料庫的狀態，稽核鏈連續。
// 能重複執行：第二次沒有任何要補的項目，不寫入任何資料，也不向沙盒建任務。
// 只處理示範組織（規格的組織代碼表）。使用者自己建的帳號與組織不碰。
// 回報只有筆數與類別，不含 ID、姓名、email 或地址。

/** 撤回原因。寫進合約歷程，也用來找出「撤回之後還沒重新送簽」的草稿，所以內容固定。 */
export const BACKFILL_VOID_REASON = '補示範資料：改送點點簽沙盒';
const VOID_NOTE = `撤回原因：${BACKFILL_VOID_REASON}`;
/** 包租與轉租缺包租業代表人姓名時不撤回的原因（#1287）。 */
const REPRESENTATIVE_MISSING = `${OPERATOR_REPRESENTATIVE_LABEL}沒填，重新送簽會被擋下，沒有撤回`;

/** 訊息固定、不含資料的錯誤（設定缺漏）。入口程式只印這一類的訊息；其他例外只印類別與錯誤碼，Actions 的紀錄是公開的。 */
export class BackfillError extends Error {}

export interface BackfillReport {
  /** 種子補上的資料，依類別（步驟名稱冒號前的詞）計筆數。 */
  seeded: Record<string, number>;
  /** 改送沙盒的文件數。 */
  rerouted: { contract: number; sublease_consent: number };
  /** 沒有處理的項目，依原因計筆數。 */
  skipped: Record<string, number>;
  /** 處理到一半失敗的項目數。大於 0 時，程式結束碼不是 0。 */
  failed: number;
  /** 這次沒有補任何項目，也沒有失敗。沒有處理的項目（使用者改動過的、正式流程不能補的）不影響它，照樣列在 skipped。 */
  empty: boolean;
  /** 示範刊登的狀態（#1327）：公開幾筆、不在前台幾筆與原因類別。只讀，不影響 empty。 */
  listings: DemoListingStatus;
}

/** 簽署中、服務商是模擬的任務。subject_id 是合約或附件二的編號。 */
async function mockTasksOf(org: OrgHandle): Promise<{ type: string; id: string; caseId: string | null }[]> {
  // 只讀，不經 s.inOrg：它撥時鐘並在稽核鏈記一筆 demo_seed.write，沒有要補的組織重跑時就不是「沒有任何寫入」
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) =>
    (
      await tx.query<{ type: string; id: string; caseId: string | null }>(
        `SELECT t.subject_type AS type, t.subject_id AS id, coalesce(k.case_id, d.case_id) AS "caseId" FROM org.sign_tasks t
           LEFT JOIN org.contracts k ON k.org_id = t.org_id AND k.id = t.subject_id
           LEFT JOIN org.documents d ON d.org_id = t.org_id AND d.id = t.subject_id
          WHERE t.org_id = current_setting('app.org_id', true) AND t.provider = 'mock' AND t.status = 'in_progress'
          ORDER BY t.created_at, t.id`,
      )
    ).rows,
  );
}

/** 撤回之後還沒重新送簽的草稿：上一次執行撤回了，複製或送簽失敗而停住的。只取案件目前的那一份，別的送不出去（#1276）。 */
async function pendingDrafts(org: OrgHandle): Promise<string[]> {
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) =>
    (
      await tx.query<{ id: string }>(
        `SELECT c.id FROM org.contracts c
          WHERE c.org_id = current_setting('app.org_id', true) AND c.status = 'draft' AND c.derived_from IS NOT NULL
            AND (c.case_id IS NULL OR c.id = org.case_contract_id(c.org_id, c.case_id))
            AND EXISTS (SELECT 1 FROM org.contract_events e WHERE e.contract_id = c.derived_from AND e.type = 'voided' AND e.note = $1)
          ORDER BY c.created_at, c.id`,
        [VOID_NOTE],
      )
    ).rows.map((r) => r.id),
  );
}

/** 撤回簽署中的合約，再複製為新草稿。複製的規則與 POST /api/contracts/[id]/copy 相同，之後再帶入送簽時會帶入的欄位與沿用交付日。回傳新草稿，不能複製或送不出去時回原因。 */
async function voidAndCopy(ctx: SeedCtx, org: OrgHandle, s: SeedSigning, contractId: string): Promise<{ ok: true; newId: string } | { ok: false; reason: string }> {
  // 撤回不可逆，所以先確認複製得出來、送得出去（只讀，不撥時鐘），不行時不撤回，留在簽署中，回報跳過：
  // - 轉租合約的包租已失效
  // - 包租與轉租沒有包租業代表人姓名（#1287 之前送出的合約）：複製不改業者填的欄位，重新送簽一定被擋
  const blocked = await withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx): Promise<string | null> => {
    const source = await getContract(tx, contractId);
    if (source?.contract_type === 'master_lease' || source?.contract_type === 'sublease') {
      // 包租業是哪一方，照 signatory.ts 的 practiceRoleOf：包租的乙方、轉租的甲方
      const side = practiceRoleOf(source.contract_type) === 'party_a' ? 'partyA' : 'partyB';
      if (operatorRepresentativeIssues(source.fields, side).length > 0) return REPRESENTATIVE_MISSING;
    }
    if (source?.contract_type !== 'sublease') return null;
    const facts = await loadMasterLeaseSendFacts(tx, source);
    return facts && masterLeaseProblem(facts.master, facts.sublease, taipeiToday(ctx.now)) ? '轉租的包租已失效，不能複製，沒有撤回' : null;
  });
  if (blocked) return { ok: false, reason: blocked };
  await s.signing.voidTask(contractSubject(contractId), { reason: BACKFILL_VOID_REASON });
  return s.inOrg(async (tx) => {
    const source = await getContract(tx, contractId, 'share');
    if (!source || source.status !== 'voided') return { ok: false as const, reason: '撤回後的合約不是已撤回' };
    const newId = await copyContractAsDraft(tx, contractId, ctx.now);
    if (!newId) return { ok: false as const, reason: '複製不出新草稿' };
    const caseId = await getContractCaseId(tx, contractId);
    if (caseId) await attachContract(tx, caseId, newId, { now: ctx.now, actor: { partyId: org.admin.partyId }, derivedFrom: (await getContract(tx, newId))?.derived_from ?? null });
    await copyMandateItems(tx, contractId, newId);
    // 複製不帶簽署方式（#1137）。撤回的是線上簽署的任務，新草稿也選線上，下面才送得出去
    await setDraftSigningMethod(tx, newId, 'online', ctx.now);
    // 送簽前會重新帶入的欄位，在沿用交付日之前先帶入（送簽用同一份 refreshFieldsForSend，記法與 POST /api/contracts/[id]/review-delivery 相同）：
    // #1287 之前送出的業者合約，當事人欄位是簽署人的名字，沒有簽署人姓名。送簽時才帶入公司登記名稱與簽署人姓名，內容改變，資料庫清空交付日，
    // 審閱期的合約就送不出去。新草稿還沒記過交付日，這裡改內容不會清空任何交付日，也不設交付日的下限
    const draft = await getContract(tx, newId);
    if (draft) {
      const fields = await refreshFieldsForSend(tx, draft);
      if (JSON.stringify(fields) !== JSON.stringify(draft.fields)) await saveDraft(tx, newId, { fields, signature_fields: draft.signature_fields }, ctx.now);
    }
    // 複製不帶交付日。審閱期的合約沿用撤回前的交付日（過去的日期，審閱期仍然已滿），記法與 POST /api/contracts/[id]/review-delivery 相同
    if (source.review_delivered_on && (await setReviewDelivery(tx, newId, source.review_delivered_on))) {
      await appendAudit(tx, { action: 'contract.review_delivery', object: { type: 'contract', id: newId }, payload: { deliveredOn: source.review_delivered_on } });
    }
    return { ok: true as const, newId };
  });
}

/**
 * 改送沙盒會不會超過自動流程的門檻（AUTOMATION_TASK_THRESHOLD）：往回 24 小時已用的份數加上這次要改送的份數超過門檻，或查不到額度時，回略過的原因。
 * 原因只有份數，不含任務內容。正式環境沒有沙盒的上限（不適用），不擋。
 */
async function quotaRefusal(sandbox: SigningModule, planned: number): Promise<string | null> {
  const quota = await sandbox.taskQuota().catch(() => null);
  if (!quota) return '查不到點點簽沙盒的任務額度，沒有撤回也沒有改送';
  if (!quota.applicable || quota.used + planned <= AUTOMATION_TASK_THRESHOLD) return null;
  return `點點簽沙盒往回 24 小時已用 ${quota.used} 份，再改送會超過自動流程的門檻 ${AUTOMATION_TASK_THRESHOLD} 份，沒有撤回也沒有改送`;
}

async function rerouteOrg(ctx: SeedCtx, org: OrgHandle, report: BackfillReport, unfinishedCaseIds: ReadonlySet<string>): Promise<void> {
  const s = seedSigningFor(ctx, org);
  s.setClock(ctx.now);
  if (!s.sandbox) throw new BackfillError('沒有點點簽沙盒的服務商，不能改送沙盒');
  // 仲介成交的租約補到一半（history.ts）時，簽署任務留在模擬服務商，下次執行接著簽完
  const tasks = (await mockTasksOf(org)).filter((t) => !t.caseId || !unfinishedCaseIds.has(t.caseId));
  for (const task of tasks) if (task.type !== 'contract' && task.type !== 'sublease_consent') bump(report.skipped, `其他文件（${task.type}）還在模擬服務商`);

  // 點點簽沙盒每 24 小時只能建 20 個任務，自動流程保留額度給人（#1445）：撤回之前先查額度，超過門檻或查不到時整個組織不撤回、不改送
  const planned = tasks.filter((t) => t.type === 'contract' || t.type === 'sublease_consent').length + (await pendingDrafts(org)).length;
  if (planned > 0) {
    const refusal = await quotaRefusal(s.sandbox, planned);
    if (refusal) {
      for (let i = 0; i < planned; i++) bump(report.skipped, refusal);
      return;
    }
  }

  // 附件二先撤回：包租契約書重新送簽時會一併送出新的附件二，上一份還在簽署中就送不出去
  const annexCases: string[] = [];
  for (const task of tasks.filter((t) => t.type === 'sublease_consent')) {
    const caseId = await s.inOrg(async (tx) => (await tx.query<{ case_id: string }>(`SELECT case_id FROM org.documents WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [task.id])).rows[0]?.case_id);
    await s.signing.voidTask(documentSubject('sublease_consent', task.id), { reason: BACKFILL_VOID_REASON });
    if (caseId) annexCases.push(caseId);
  }

  for (const task of tasks.filter((t) => t.type === 'contract')) {
    const copied = await voidAndCopy(ctx, org, s, task.id);
    if (!copied.ok) bump(report.skipped, copied.reason);
  }

  // 重新送簽：這次新複製的草稿，加上上一次執行停在草稿的
  s.useRegistry();
  // 這次執行有沒有被點點簽以額度用完擋下：契約書沒送出時，附件二也送不出去，同樣記成略過（#1445）
  let quotaHit = false;
  try {
    for (const draftId of await pendingDrafts(org)) {
      const sent = await sendContractForSigning({ inOrg: s.inOrg, signing: s.sandbox, now: ctx.now }, draftId, 'online');
      if (sent.kind === 'sent') report.rerouted.contract += 1;
      else if (sent.kind === 'signing_failed' && sent.error instanceof TaskQuotaExceeded) {
        // 查完額度之後才被點點簽擋下（同一個沙盒帳號另有人在用，#1445）：記成略過，不算失敗。草稿留著，下次執行接著送
        quotaHit = true;
        bump(report.skipped, '點點簽沙盒的任務額度已用完，合約留在草稿，下次補資料再送');
      } else {
        report.failed += 1;
        bump(report.skipped, `重新送簽被擋下（${sent.kind}）`);
      }
    }
    // 附件二：包租契約書重新送簽時已一併送出的不再送。契約書不是這次重送的（例如已完成），單獨重送附件二
    for (const caseId of annexCases) {
      const current = await s.inOrg((tx) => currentDocument(tx, caseId, 'sublease_consent'));
      if (current?.status === 'signing' || current?.status === 'completed') {
        if (current.status === 'signing') report.rerouted.sublease_consent += 1;
        continue;
      }
      const prepared = await s.inOrg((tx) => prepareConsentOfCase(tx, caseId, ctx.now));
      if (!prepared.ok) {
        if (quotaHit) {
          bump(report.skipped, '點點簽沙盒的任務額度已用完，附件二下次補資料再送');
          continue;
        }
        report.failed += 1;
        bump(report.skipped, '附件二送不出去');
        continue;
      }
      if (!prepared.done) {
        try {
          await sendSubleaseConsent(prepared, { signing: s.sandbox, at: ctx.now });
        } catch (e) {
          // 額度用完（#1445）：記成略過，不算失敗，下次執行再送；其他錯誤照舊往外丟
          if (!(e instanceof TaskQuotaExceeded)) throw e;
          bump(report.skipped, '點點簽沙盒的任務額度已用完，附件二下次補資料再送');
          continue;
        }
        report.rerouted.sublease_consent += 1;
      }
    }
  } finally {
    s.releaseRegistry();
  }
}

/** 補資料的種子部分：先建脈絡，再補新版種子多出來的項目。回傳這一段的步驟。 */
async function backfillSeed(ctx: SeedCtx): Promise<{ steps: SeedStepResult[]; history: HistoryResult }> {
  await runMockSeedWith(ctx, { upTo: 'organizations' });
  const history = await backfillHistory(ctx);
  await seedAcceptance(ctx);
  await seedAcceptanceMandates(ctx);
  return { steps: ctx.steps, history };
}

/**
 * 補示範資料。deps 與種子相同：必須帶點點簽沙盒的服務商，或環境變數 DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET。
 * 資料庫連線身分必須是 demo_seeder（種子與送簽帶時間的寫入，資料庫只對它放行）。
 */
export async function runDemoBackfill(deps: MockSeedDeps): Promise<BackfillReport> {
  const ctx = createSeedCtx(deps);
  if (!liveProviderOf(ctx)) throw new BackfillError('缺少點點簽沙盒的金鑰（DOTTEDSIGN_CLIENT_ID、DOTTEDSIGN_CLIENT_SECRET）：沒有它就不能把簽署中的文件改送沙盒');
  const { steps, history } = await backfillSeed(ctx);
  const report: BackfillReport = { seeded: {}, rerouted: { contract: 0, sublease_consent: 0 }, skipped: { ...history.skipped }, failed: history.failed, empty: false, listings: { public: 0, offFront: 0, reasons: {}, unrecognized: 0 } };
  for (const step of steps) if (step.result === 'created') bump(report.seeded, step.step.split('：')[0]);
  // 刊登的照片與說明（#1327）：換照片是只補不改不刪的例外，範圍在 listings.ts 的檔頭
  const photos = await backfillListingPhotos(ctx);
  if (photos.swapped > 0) report.seeded['刊登照片換成實景照片'] = photos.swapped;
  if (photos.described > 0) report.seeded['刊登說明換成新說明'] = photos.described;
  for (const [reason, n] of Object.entries(photos.skipped)) report.skipped[reason] = (report.skipped[reason] ?? 0) + n;
  report.failed += photos.failed;
  // 種子的 ctx.orgs 只有示範組織。使用者自己建的組織不在裡面
  for (const org of ctx.orgs.values()) await rerouteOrg(ctx, org, report, history.unfinishedCaseIds);
  report.listings = await demoListingStatus(ctx);
  // 續約的示範（#1475）。失敗時的處理和同一支程式的驗收組織種子（seedAcceptance、seedAcceptanceMandates）相同：照常丟出例外。
  // 排在最後：它失敗時，前面的補資料、改送沙盒與刊登都已做完，不會被它拖住。它不用點點簽沙盒，所以不會因為額度失敗
  for (const step of await seedRenewalDemo(ctx)) if (step.result === 'created') bump(report.seeded, step.step.split('：')[0]);
  // 驗收要先備好起點的幾件（#1774）：失敗處理同上，也不用點點簽沙盒
  for (const step of await seedAcceptancePrepared(ctx)) if (step.result === 'created') bump(report.seeded, step.step.split('：')[0]);
  report.empty = Object.keys(report.seeded).length === 0 && report.rerouted.contract === 0 && report.rerouted.sublease_consent === 0 && report.failed === 0;
  return report;
}

/** 回報文字：只有筆數與類別。 */
export function renderBackfillReport(report: BackfillReport): string {
  const lines: string[] = report.empty ? ['沒有要補的項目'] : [];
  const seeded = Object.entries(report.seeded);
  if (seeded.length > 0) {
    lines.push('補上的資料（筆）：');
    for (const [kind, n] of seeded) lines.push(`  ${kind}：${n}`);
  }
  if (!report.empty) lines.push(`改送點點簽沙盒：合約 ${report.rerouted.contract} 份、附件二 ${report.rerouted.sublease_consent} 份`);
  const skipped = Object.entries(report.skipped);
  if (skipped.length > 0) {
    lines.push('沒有處理的項目（件）：');
    for (const [reason, n] of skipped) lines.push(`  ${reason}：${n}`);
  }
  if (report.failed > 0) lines.push(`失敗：${report.failed}`);
  const { listings } = report;
  lines.push(`示範刊登的狀態：公開 ${listings.public} 筆，不在前台 ${listings.offFront} 筆`);
  for (const [reason, n] of Object.entries(listings.reasons)) lines.push(`  不在前台的原因，${reason}：${n}`);
  if (listings.unrecognized > 0) lines.push(`  認不出來的示範刊登（不算在上面的筆數內）：${listings.unrecognized}`);
  return lines.join('\n');
}
