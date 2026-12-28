import type { NextRequest } from 'next/server';
import { checkAccess } from '../authorize';
import { periodsCloseBlockerText } from '../case-ledger/pending-cancellation';
import { caseNotFound } from '../case-store/route';
import { jsonError, jsonOk, readJson } from '../http';
import type { OrgTx } from '../pg/with-tx';
import { settlementBlocker } from './record';
import type { PeriodsCloseBlocker } from '../case-ledger/pending-cancellation';
import type { SettlementFailure } from './types';

// 系統外結算紀錄 route 共用的小工具（MIL-243）。

/**
 * 對外的回應。權限不足、別的組織的案件與不存在的案件由呼叫端回 caseNotFound()（P0-02 AC1），不經過這裡。
 * 走到這裡的人已經是主辦組織有寫入權限的成員，看到案件的狀態與種類不洩漏任何東西。
 */
export function settlementFailureResponse(failure: SettlementFailure): Response {
  switch (failure.reason) {
    case 'not_found':
      return caseNotFound();
    case 'not_applicable':
      return jsonError(409, '委託管理案件沒有結算', 'not_applicable');
    case 'wrong_state':
      return jsonError(409, '案件必須在結算中，才能記錄系統外結算', 'wrong_state');
    case 'settled_on_in_future':
      return jsonError(422, '結算日不得晚於今天', 'settled_on_in_future');
    case 'periods_pending_cancellation':
    case 'termination_date_unusable':
      return periodsCloseBlockerResponse(failure, '記錄結算');
    case 'unsettled_reason_required':
      return jsonError(422, '押金餘額不是 0，請填未結原因', 'unsettled_reason_required');
    case 'mandate_still_valid':
      return jsonError(409, '委託管理仍然有效，案件由業者處理，不能結案', 'mandate_still_valid');
    case 'open_subleases':
      return jsonOk(
        {
          error: '包租案件底下還有未結束的轉租案件，請先結束這些轉租案件',
          code: 'open_subleases',
          subleaseCaseIds: failure.subleaseCaseIds,
          total: failure.total,
        },
        { status: 409 },
      );
  }
}

/**
 * 結案被待取消的期別擋下時的回應（#1784）：409，error 寫出哪幾期、收了多少、誰可以取消、去哪裡按，其餘欄位原樣帶出。
 * 系統外結算與結束此案件共用。只有通過授權的人看得到。
 */
export function periodsCloseBlockerResponse(blocker: PeriodsCloseBlocker, then: '記錄結算' | '結束此案件'): Response {
  const { reason, ...detail } = blocker;
  return jsonOk({ error: periodsCloseBlockerText(blocker, then), code: reason, ...detail }, { status: 409 });
}

export type CloseAccess =
  /** 通過，而且是主辦組織的路徑。 */
  | { kind: 'allowed' }
  /** 身分與角色都通過，只是案件的狀態或種類不符：呼叫端回 409。 */
  | { kind: 'blocked'; failure: SettlementFailure }
  /** 其他一律當作案件不存在。 */
  | { kind: 'denied' };

/**
 * 主辦組織路徑的 `case.close` 權限檢查，只給 GET 的 `canClose` 用（畫面決定要不要顯示主辦組織的表單）。
 * POST 兩條路徑（主辦組織與屋主）走 `writeAsHostOrMember`，不經過這裡。動作表只在結算中放行，
 * 但案件不在結算中時要回 409，不是 404（MIL-243 驗收條件 4）。
 *
 * 呼叫端必須先確認呼叫者是主辦組織的人員（GET 已先過 `case.read_settlement`，它只有主辦組織的路徑）。
 * 通過但不是主辦組織的路徑（屋主，MIL-246）回 `denied`。只差案件狀態的人，decideAccess 的檢查順序
 * （成員、動作授予、viewer 寫入、組織角色都排在案件狀態之前，access/README.md）保證他有寫入權限，所以呼叫端先確認過主辦組織時，回 409 不洩漏任何東西。
 */
export async function checkCloseAccess(tx: OrgTx, caseId: string): Promise<CloseAccess> {
  const access = await checkAccess(tx, 'case.close', { type: 'case', id: caseId });
  if (access.allowed) return access.grant.via === 'host_org' ? { kind: 'allowed' } : { kind: 'denied' };
  const reason = access.forbidden.reason;
  if (reason !== 'state_not_allowed' && reason !== 'case_closed_read_only') return { kind: 'denied' };
  // 查不到原因（剛好被別的請求推進到結算中）時，也回案件不在結算中
  return { kind: 'blocked', failure: (await settlementBlocker(tx, caseId)) ?? { reason: 'wrong_state' } };
}

/** 讀請求。multipart 的值都是字串，檔案另外取出（欄位名 evidence）。 */
export async function readSettlementBody(request: NextRequest): Promise<{ fields: unknown; file: File | null } | { error: Response }> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    return { fields: await readJson(request), file: null };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { error: jsonError(400, '無法讀取上傳的表單') };
  }
  const fields: Record<string, unknown> = {};
  let file: File | null = null;
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') fields[key] = value;
    else if (key === 'evidence' && value.size > 0) file = value;
  }
  return { fields, file };
}
