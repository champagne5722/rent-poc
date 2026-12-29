import { NextRequest } from 'next/server';
import { bindAccessContext, checkAccess, Forbidden, membershipLostResponse } from '@/lib/authorize';
import { hasValidMandate, withCaseMemberTx, writeAsHostOrMember } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import {
  checkSettlement,
  getSettlementRecord,
  parseSettlementRequest,
  recordSettlement,
  settlementBlocker,
  type RecordSettlementResult,
  type SettlementEvidenceInput,
  type SettlementFailure,
} from '@/lib/case-settlement';
import { checkCloseAccess, readSettlementBody, settlementFailureResponse } from '@/lib/case-settlement/route-support';
import { getDepositBalance, getTerminationDate, hostCancelStatus, periodCancellers } from '@/lib/case-ledger';
import { requestContext } from '@/lib/current-request-context';
import { buildObjectKey, EVIDENCE_MAX_BYTES, EVIDENCE_TYPES, getFileStore, safeEvidenceName, sha256Hex, sniffEvidenceType } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { withTx } from '@/lib/pg/database';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { toDbContext, Unauthenticated } from '@/lib/request-context';

// 記錄系統外結算並結案（MIL-243）。業者在系統外結算與返還押金，回系統記一筆紀錄，案件從結算中進已結案。
// 權限是 case.close：自管、代管、包租與轉租案件的主辦組織 admin、staff。viewer、承租人與別的組織的回應都與案件不存在相同。
// 代管租賃案件另加一條路徑（MIL-246）：委託已無效之後，屋主（lessor 關係）也能結案，給業者不再處理的案件用。
// 兩條路徑共用同一個資料函式 recordSettlement：主辦組織走自己的組織交易，屋主走 withCaseMemberTx（寫的是案件所在組織的表）。
// 委託仍然有效時屋主回 409 mandate_still_valid，什麼都不寫。別的案件變體的屋主（包租、轉租的出租人）與別人的案件回 404。
// 委託管理案件沒有結算，回 409 not_applicable。
// 同步完成：結算紀錄、結案事件與稽核事件在一個交易內提交。
//
// 請求可以是 JSON，也可以是 multipart/form-data（附證明檔，欄位名 evidence）。證明檔選填，大小上限 5 MB，只收 PDF、JPEG、PNG。
// 欄位：settledOn（YYYY-MM-DD，不得晚於今天）、note（1 到 500 字）、method（目前只有 external，可省略）、
//       unsettledReason（未結原因，0 到 200 字；押金餘額不是 0 時必填，R2，#1038）。
// 檔案寫進 FileStore 在交易外，所以先過一次權限與全部已知的擋下原因（checkSettlement），再寫檔，再開交易。失敗時剛寫的檔案刪掉，不留孤兒檔。
//
// 回應：201 { data: { state: 'closed', record, unsettledDeposit } }。
// 錯誤：400 請求不合法、413 證明檔太大、409 mandate_still_valid（屋主結案時委託仍然有效）、409 wrong_state（不在結算中，含已結案）、409 not_applicable（委託管理案件）、
//       409 open_subleases（包租案件底下有未結束的轉租案件，帶 subleaseCaseIds 與 total）、422 settled_on_in_future、
//       409 periods_pending_cancellation（#1784：案件提前終止，終止日之後還有沒取消的應收期別。兩條路徑都擋，不看是誰按的。
//       error 寫出哪幾期、收了多少、誰可以取消、去哪裡按；另帶 terminationDate、periodKeys、allocated、cancelBy、callerCanCancel）、
//       409 termination_date_unusable（#1784：案件記的終止日用不了，資料異常；帶 problem（missing、unconfirmed、out_of_term）、terminationDate、termStart、termEnd）、
//       422 unsettled_reason_required（押金餘額不是 0，沒有填未結原因）。
// 押金餘額不是 0 時仍然結案，unsettledDeposit 是 true，未結原因寫進結案事件，並寫未結稽核（ADR-0016 決議 6）。

type Precheck = { kind: 'ok'; orgId: string } | { kind: 'failure'; failure: SettlementFailure };

export async function POST(request: NextRequest, ctx: CaseRouteCtx): Promise<Response> {
  return post(request, ctx).catch(membershipLostResponse);
}

async function post(request: NextRequest, { params }: CaseRouteCtx): Promise<Response> {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();

  const body = await readSettlementBody(request);
  if ('error' in body) return body.error;
  const parsed = parseSettlementRequest(body.fields);
  if (!parsed.ok) return jsonError(400, parsed.error);

  let bytes: Uint8Array | null = null;
  let contentType: keyof typeof EVIDENCE_TYPES | null = null;
  if (body.file) {
    if (body.file.size > EVIDENCE_MAX_BYTES) return jsonError(413, '證明檔不得超過 5 MB');
    bytes = new Uint8Array(await body.file.arrayBuffer());
    // 位元組數再檢查一次：File.size 是瀏覽器回報的
    if (bytes.byteLength > EVIDENCE_MAX_BYTES) return jsonError(413, '證明檔不得超過 5 MB');
    contentType = sniffEvidenceType(bytes);
    if (!contentType) return jsonError(400, '證明檔只收 PDF、JPEG 與 PNG');
  }

  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  // 營運者脈絡不是案件成員
  if (rc.kind === 'operator') return caseNotFound();
  const hostOrgId = rc.kind === 'org' ? rc.orgId : null;

  const input = (path: 'host_org' | 'case_member', caseId: string) => ({
    caseId,
    method: parsed.value.method,
    settledOn: parsed.value.settledOn,
    note: parsed.value.note,
    unsettledReason: parsed.value.unsettledReason,
    actorPartyId: rc.partyId,
    path,
  });

  // 寫檔在交易外，所以先檢查一次：沒有權限，或有任何已知不能記錄的原因時就不寫檔。寫入的交易會再查一次。
  // 證明檔的 key 用案件所在的組織：主辦組織是自己的組織，屋主是 withCaseMemberTx 切過去的組織（資料庫的 CHECK 要求一致）
  const precheck = async (tx: OrgTx, path: 'host_org' | 'case_member', caseId: string, orgId: string): Promise<Precheck> => {
    const check = await checkSettlement(tx, input(path, caseId));
    return check.ok ? { kind: 'ok', orgId } : { kind: 'failure', failure: check.failure };
  };
  const pre = await writeAsHostOrMember<Precheck>(rc, {
    action: 'case.close',
    caseId: id,
    host: (tx) => precheck(tx, 'host_org', id, hostOrgId as string),
    member: (tx) => precheck(tx, 'case_member', tx.caseId, tx.orgId),
    stateBlocked: async (tx) => ({ kind: 'failure', failure: (tx ? await settlementBlocker(tx, id) : null) ?? { reason: 'wrong_state' } }),
  });
  if (pre.kind === 'denied') return caseNotFound();
  if (pre.value.kind === 'failure') return settlementFailureResponse(pre.value.failure);
  const caseOrgId = pre.value.orgId;

  let evidence: SettlementEvidenceInput | null = null;
  let storedKey: ReturnType<typeof buildObjectKey> | null = null;
  if (bytes && contentType && body.file) {
    storedKey = buildObjectKey(caseOrgId, 'settlement', `${newUlid()}.${EVIDENCE_TYPES[contentType]}`);
    await getFileStore('general').write(storedKey, bytes, { contentType });
    evidence = {
      objectKey: storedKey,
      sha256: sha256Hex(bytes),
      fileName: safeEvidenceName(body.file.name, `結算證明.${EVIDENCE_TYPES[contentType]}`),
      contentType,
    };
  }

  // 閉包內賦值，用物件承接，TypeScript 才不會把外層變數窄化成 null
  const outcome: { result: RecordSettlementResult | null } = { result: null };
  let response: Response;
  try {
    // 授權與寫入在同一個交易：兩條路徑都在交易開頭再檢查一次權限（case.close，狀態不符時回 409）
    const written = await writeAsHostOrMember<Response>(rc, {
      action: 'case.close',
      caseId: id,
      host: async (tx) => {
        const result = (outcome.result = await recordSettlement(tx, { ...input('host_org', id), evidence }));
        return result.ok ? created(result) : settlementFailureResponse(result.failure);
      },
      member: async (tx) => {
        const result = (outcome.result = await recordSettlement(tx, { ...input('case_member', tx.caseId), evidence }));
        return result.ok ? created(result) : settlementFailureResponse(result.failure);
      },
      stateBlocked: async (tx) => settlementFailureResponse((tx ? await settlementBlocker(tx, id) : null) ?? { reason: 'wrong_state' }),
    });
    response = written.kind === 'done' ? written.value : caseNotFound();
  } catch (error) {
    await discardEvidence(storedKey);
    throw error;
  }

  // 沒有寫入紀錄（失敗，或交易被回滾）時，剛寫的檔案不會被任何紀錄引用，刪掉
  if (storedKey && !outcome.result?.ok) await discardEvidence(storedKey);
  return response;
}

function created(result: Extract<RecordSettlementResult, { ok: true }>): Response {
  return jsonOk({ data: { state: 'closed' as const, record: result.record, unsettledDeposit: result.unsettledDeposit } }, { status: 201 });
}

// 讀這個案件的系統外結算紀錄（MIL-243）。權限是 case.read_settlement：只有主辦組織的成員，含 viewer。
// 回應：200 { data: SettlementRecord | null, meta: { canClose, unsettledReasonRequired, canCancelPeriods, cancelForOwner, terminationDate } }。案件還沒結案時 data 是 null。
// canClose 是呼叫者現在能不能記錄（case.close，含案件狀態），給畫面決定要不要顯示表單。
// canCancelPeriods（boolean，#1182）是呼叫者現在能不能取消應收期別（ledger.cancel_periods，含案件狀態），與 POST cancel-periods 用同一份判斷（hostCancelStatus()），不在結算中時是 false（POST 回 409）。
// 主辦組織有寫入權限的人才是 true；代管業者要委託範圍含收租，或屋主使用代辦帳號而呼叫者是管理員（#1784）。屋主路徑（#1784）：現在輪到屋主取消時是 true
// （業者的委託範圍不含收租，或委託已失效；src/lib/case-ledger/cancel-authority.ts），和 POST cancel-periods 的屋主路徑同一份判斷。
// cancelForOwner（boolean，#1784）：這次取消是業者的管理員代使用代辦帳號、不能登入的屋主做的。畫面據此在確認視窗寫明。
// terminationDate（string | null，YYYY-MM-DD，#1182）是最新一筆發起退租記下的終止日。提前終止才有值；到期、沒有記錄結束原因或沒有發起退租時是 null。
// unsettledReasonRequired 是押金餘額不是 0：畫面必須顯示未結原因欄並要求填寫（R2，#1038）。
// 屋主（代管租賃案件的 lessor，MIL-246 畫面段）走第二條路徑，只在案件結算中時讀得到：data 一律是 null，不給結算紀錄與證明檔，
// canClose 在「委託已無效」時才是 true，與 POST 屋主路徑的條件相同。canCancelPeriods 見上，terminationDate 照案件的記錄回（屋主讀得到案件事件）。委託是否有效在案件所在的組織內判定。
// 其他人與其他狀態（承租人、別的屋主、別的案件變體的 lessor、不是成員、案件不在結算中）回 404，與案件不存在逐位元相同。
export async function GET(request: NextRequest, ctx: CaseRouteCtx): Promise<Response> {
  return get(request, ctx).catch(membershipLostResponse);
}

async function get(_request: NextRequest, { params }: CaseRouteCtx): Promise<Response> {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();

  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  // 營運者脈絡不是案件成員
  if (rc.kind === 'operator') return caseNotFound();

  if (rc.kind === 'org') {
    const host = await withTx(toDbContext(rc), async (tx): Promise<Response | null> => {
      bindAccessContext(tx, rc);
      const read = await checkAccess(tx, 'case.read_settlement', { type: 'case', id });
      // 不是主辦組織的路徑（或沒有權限）：交給下面的案件成員路徑，那裡再授權一次
      if (!read.allowed || read.grant.via !== 'host_org') return null;
      const record = await getSettlementRecord(tx, id);
      const canClose = (await checkCloseAccess(tx, id)).kind === 'allowed';
      const unsettledReasonRequired = (await getDepositBalance(tx, id)) !== 0;
      const cancel = await hostCancelStatus(tx, id);
      const meta = {
        canClose,
        unsettledReasonRequired,
        canCancelPeriods: cancel.canCancel,
        cancelForOwner: cancel.forOwner,
        terminationDate: await getTerminationDate(tx, id),
      };
      return jsonOk({ data: record, meta });
    });
    if (host) return host;
  }

  try {
    return await withCaseMemberTx(rc, { caseId: id, action: 'case.close' }, async (tx) =>
      jsonOk({
        data: null,
        meta: {
          canClose: !(await hasValidMandate(tx, tx.caseId)),
          unsettledReasonRequired: (await getDepositBalance(tx, tx.caseId)) !== 0,
          // 現在輪到屋主取消時才是 true（#1784），和 POST cancel-periods 的屋主路徑同一份判斷
          canCancelPeriods: tx.relations.includes('lessor') && (await periodCancellers(tx, tx.caseId, 'lessor')).includes('lessor'),
          cancelForOwner: false,
          terminationDate: await getTerminationDate(tx, tx.caseId),
        },
      }),
    );
  } catch (error) {
    if (!(error instanceof Forbidden)) throw error;
    // 沒有關係、案件不在結算中（含已結案）：一律 404。屋主結案後這一區讀不到，畫面自然不顯示
    return caseNotFound();
  }
}

async function discardEvidence(key: ReturnType<typeof buildObjectKey> | null): Promise<void> {
  if (!key) return;
  try {
    await getFileStore('general').delete(key);
  } catch (error) {
    console.error('[settlement] 刪除未使用的證明檔失敗', error);
  }
}
