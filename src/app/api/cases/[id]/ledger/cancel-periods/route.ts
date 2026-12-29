import { NextRequest } from 'next/server';
import { bindAccessContext, checkAccess, Forbidden } from '@/lib/authorize';
import { getTerminationDate, hasCancelPeriodsAccess, hostCancelCaller, hostCancelStatus, pendingCancellation, periodCancellers, terminateCasePeriods, type CancelCaller, type TerminatePeriodsResult } from '@/lib/case-ledger';
import { withCaseMemberTx, writeAsHostOrMember } from '@/lib/case-store';
import { lockMandatesOf } from '@/lib/case-store/case-lock';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { withTx } from '@/lib/pg/database';
import type { OrgTx } from '@/lib/pg/with-tx';
import { toDbContext, Unauthenticated, type RequestContext } from '@/lib/request-context';

// 提前終止後取消應收期別（R14，ADR-0050 決議 5，#1037）。終止日之後才開始的期別改為已取消，終止日所在的期別不調整金額。
// 配在被取消期別上的租金，同一個交易轉成預收租金（#1784）：先收錢再取消，和先取消再收錢，帳相同。
// 取消不能復原。畫面必須二次確認。
//
// 誰能取消（#1784）：權限是 ledger.cancel_periods，再加「現在輪到誰」的判斷（src/lib/case-ledger/cancel-authority.ts）。
// - 主辦組織（admin、staff）：租賃自管、轉租、包租；代管業者要委託範圍含收租，沒有生效中的委託或範圍不含時一律拒絕。案件必須在結算中。
// - 屋主（代管租賃與包租案件的 lessor，走 withCaseMemberTx）：
//   代管租賃在業者不能取消時（委託範圍不含收租，或委託已失效而屋主還沒接手）；包租在屋主有「結束此案件」的出口時。
//   案件在結算中，或在退租中而屋主有「結束此案件」的出口（那條出口直接從退租中結案）。
// - 業者的管理員代屋主（ledger.cancel_periods_for_owner）：代管租賃輪到屋主取消，而出租人全部使用代辦帳號、沒有人能登入時。
//   條件和屋主自己取消時相同，稽核 payload 寫 `on_behalf_of: 'proxy_owner'`。屋主能登入時業者照舊不能取消。
// - 其他人（承租人、租賃自管與轉租案件裡別的組織的出租人、不是成員）：回應與案件不存在相同。
//
// 委託是否有效決定誰能取消，而取消不能復原。所以在授權之前先鎖住委託管理案件（lockMandatesOf），鎖到之後才判斷與寫入：
// 委託先終止就拒絕，取消先成立就算數，沒有「判斷時有效、寫入時已終止」的空隙。
//
// 請求：POST，本文 `{ terminationDate: 'YYYY-MM-DD', forOwner: boolean }`。終止日必須等於案件的終止日（GET settlement 的 meta.terminationDate，或下面 GET 的 terminationDate）。
// forOwner 是確認視窗寫的授權方式：這次是不是代屋主取消（GET settlement 的 meta.cancelForOwner，或下面 GET 的 forOwner）。沒有帶等於沒有看過代屋主的說明。
// 回應：
//   200 `{ data: { cancelledPeriods: ['2027-01'], releasedToPrepaid: 30000 } }`。重送同一個終止日回 200、空陣列與 0。
//       releasedToPrepaid 是配在被取消期別上的租金轉成預收租金的金額。
//   400 終止日缺少或不是合法的 YYYY-MM-DD。只有通過授權的人看得到。
//   400 `out_of_term`：終止日早於租期開始或晚於租期結束（#1038），帶 termStart、termEnd。租期取案件的租期，案件沒有時取應收期別的起訖。
//   409 `no_termination_date`：案件沒有終止日（結束原因不是提前終止、退租取消過，或記下的日期不合法）。
//   409 `termination_unconfirmed`：上線寫入序號之前的舊事件先後確定不了，不知道哪一筆發起退租有效。待人確認，什麼都不改。
//   409 `termination_date_mismatch`：送來的終止日和案件的終止日不同，帶 terminationDate（案件的終止日）。
//   409 `cancel_authority_changed`：確認之後授權方式變了（例如委託在視窗開著時終止，改成代屋主取消）。什麼都不改，要重新確認。只有現在能取消的人看得到。
//   409 `wrong_state`：案件還在進行中，但不在能取消的狀態（生效中；主辦組織另加退租中）。只有通過授權的人看得到。
//   404：案件不存在、沒有權限、現在不是由這個人取消、不是租賃案件、案件已結案或已放棄，回應逐位元相同。

function cancelResponse(result: TerminatePeriodsResult): Response {
  if (result.ok) return jsonOk({ data: { cancelledPeriods: result.cancelledPeriods, releasedToPrepaid: result.releasedToPrepaid } });
  switch (result.reason) {
    case 'invalid_date':
      return jsonError(400, '終止日必須是存在的日期，格式 YYYY-MM-DD');
    case 'out_of_term':
      return jsonOk({ error: '終止日不得早於租期開始，也不得晚於租期結束', code: 'out_of_term', termStart: result.termStart, termEnd: result.termEnd }, { status: 400 });
    case 'no_termination_date':
      return jsonError(409, '這個案件沒有記下終止日，不能取消應收期別', 'no_termination_date');
    case 'termination_unconfirmed':
      return jsonError(409, '這個案件發起與取消退租的先後確定不了，待人確認之前不能取消應收期別，請洽平台確認', 'termination_unconfirmed');
    case 'termination_date_mismatch':
      return jsonOk({ error: `終止日必須和案件記下的終止日相同（${result.terminationDate}）`, code: 'termination_date_mismatch', terminationDate: result.terminationDate }, { status: 409 });
    case 'wrong_state':
      return jsonError(409, '案件不在結算中，不能取消應收期別', 'wrong_state');
    case 'not_found':
      return caseNotFound();
  }
}

type Caller = Extract<RequestContext, { kind: 'org' | 'party' }>;

/** 登入的身分。沒登入回 401，營運者脈絡不是案件成員，回應與案件不存在相同。 */
async function callerOrResponse(): Promise<{ kind: 'caller'; rc: Caller } | { kind: 'response'; response: Response }> {
  try {
    const rc = await requestContext();
    return rc.kind === 'operator' ? { kind: 'response', response: caseNotFound() } : { kind: 'caller', rc };
  } catch (error) {
    if (error instanceof Unauthenticated) return { kind: 'response', response: jsonError(401, error.message) };
    throw error;
  }
}

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const body = await readJson(request);
  const terminationDate = typeof body === 'object' && body !== null && 'terminationDate' in body && typeof body.terminationDate === 'string' ? body.terminationDate : null;
  const confirmedForOwner = typeof body === 'object' && body !== null && 'forOwner' in body && body.forOwner === true;

  const who = await callerOrResponse();
  if (who.kind === 'response') return who.response;

  const cancelAs = async (tx: OrgTx, id: string, caller: CancelCaller): Promise<Response> => {
    if (terminationDate === null) return jsonError(400, '請填終止日（YYYY-MM-DD）');
    // 委託管理案件已經鎖住（lockMandatesOf），這裡比對過的授權方式到提交都不會因為委託終止而改變
    const forOwner = caller === 'host_admin_for_owner';
    if (forOwner !== confirmedForOwner) {
      const now = forOwner ? '現在是由你代屋主取消' : '現在不是代屋主取消';
      return jsonError(409, `你確認之後，取消的授權方式變了：${now}。應收期別與帳都沒有變動，請重新整理頁面，看過新的說明再確認一次`, 'cancel_authority_changed');
    }
    return cancelResponse(await terminateCasePeriods(tx, id, terminationDate, caller));
  };
  const outcome = await writeAsHostOrMember<Response>(who.rc, {
    action: 'ledger.cancel_periods',
    caseId,
    lockFirst: lockMandatesOf,
    // 與 GET settlement 的 canCancelPeriods 用同一份授權判斷（hasCancelPeriodsAccess）：代管業者的委託範圍在這裡再確認一次
    host: async (tx) => ((await hasCancelPeriodsAccess(tx, caseId, { forWrite: true })) ? cancelAs(tx, caseId, 'host_org') : caseNotFound()),
    // 屋主：現在輪到屋主取消才放行（cancel-authority.ts）。租賃自管與轉租的出租人、現在該由業者取消的屋主，回應與沒有權限相同
    member: async (tx) => (tx.relations.includes('lessor') && (await periodCancellers(tx, tx.caseId, 'lessor')).includes('lessor') ? cancelAs(tx, tx.caseId, 'lessor') : caseNotFound()),
    // 動作表在進行中的三個狀態都放行，只剩終態（已結案、已放棄）會走到這裡：回應與案件不存在相同，和以前一樣
    stateBlocked: async () => caseNotFound(),
  });
  if (outcome.kind === 'done') return outcome.value;
  if (who.rc.kind !== 'org') return caseNotFound();
  // 業者自己沒有授權：現在輪到使用代辦帳號、不能登入的屋主時，由管理員代為取消。另開一個交易，前一個只讀，沒有寫入
  const rc = who.rc;
  return withTx(toDbContext(rc), async (tx) => {
    bindAccessContext(tx, rc);
    await lockMandatesOf(tx, caseId);
    const caller = await hostCancelCaller(tx, caseId, { forWrite: true });
    return caller === 'host_admin_for_owner' ? cancelAs(tx, caseId, caller) : caseNotFound();
  });
}

// 讀這件案件的應收期別現在能不能取消、由誰取消（#1784）。給沒有結算頁籤可看的畫面用（屋主頁在退租中沒有結算區）。
// 權限：ledger.cancel_periods 動作表上的人（主辦組織的 admin、staff；代管租賃與包租案件的屋主）。其他人的回應與案件不存在相同。
// 回應：200 { data: { canCancel, forOwner, cancelBy, terminationDate, pending } }。
//   canCancel（boolean）：呼叫者現在能不能取消，和 POST 用同一份判斷。
//   forOwner（boolean）：這次是業者的管理員代使用代辦帳號的屋主取消。畫面據此在確認視窗寫明。
//   cancelBy（'host_org' | 'lessor' | 'host_admin_for_owner' 的陣列）：現在誰能取消。空陣列是沒有人（案件不在能取消的狀態）。
//   terminationDate（string | null）：案件的終止日，沒有時是 null。
//   pending（{ periodKeys, allocated } | null）：終止日之後還沒取消的期別與上面已收的租金。沒有時是 null。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const who = await callerOrResponse();
  if (who.kind === 'response') return who.response;
  const rc = who.rc;

  type Status = { canCancel: boolean; forOwner: boolean; cancelBy: CancelCaller[]; terminationDate: string | null; pending: { periodKeys: string[]; allocated: number } | null };
  const status = async (tx: OrgTx, id: string, caller: CancelCaller, host?: { canCancel: boolean; forOwner: boolean }): Promise<Status> => {
    const cancelBy = await periodCancellers(tx, id, caller);
    const pending = await pendingCancellation(tx, id);
    return {
      canCancel: host ? host.canCancel : cancelBy.includes(caller),
      forOwner: host?.forOwner ?? false,
      cancelBy,
      terminationDate: await getTerminationDate(tx, id),
      pending: pending.kind === 'pending' ? { periodKeys: pending.periodKeys, allocated: pending.allocated } : null,
    };
  };

  // 和 POST 同一個順序：先看主辦組織的路（業者自己，或管理員代屋主），不能取消時再看案件成員的路（屋主）。
  // 同一個帳號既是業者的成員、又是這件案件的出租人時，兩條路都要看，讀到的 canCancel 才會和實際送出取消的結果相同。
  const asHost =
    rc.kind === 'org'
      ? await withTx(toDbContext(rc), async (tx): Promise<Status | null> => {
          bindAccessContext(tx, rc);
          // 主辦組織的人員：讀得到案件帳務設定的人才看得到。能不能取消另看 hostCancelStatus（委託範圍、角色、屋主能不能登入）
          const read = await checkAccess(tx, 'ledger.read_case_setup', { type: 'case', id: caseId });
          if (!read.allowed || read.grant.via !== 'host_org') return null;
          return status(tx, caseId, 'host_org', await hostCancelStatus(tx, caseId));
        })
      : null;
  if (asHost?.canCancel) return jsonOk({ data: asHost });
  let asMember: Status | null = null;
  try {
    asMember = await withCaseMemberTx(rc, { caseId, action: 'ledger.cancel_periods' }, async (tx) => (tx.relations.includes('lessor') ? status(tx, tx.caseId, 'lessor') : null));
  } catch (error) {
    if (!(error instanceof Forbidden)) throw error;
  }
  const data = asMember?.canCancel ? asMember : (asHost ?? asMember);
  return data ? jsonOk({ data }) : caseNotFound();
}
