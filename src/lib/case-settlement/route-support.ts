import type { NextRequest } from 'next/server';
import { checkAccess } from '../authorize';
import { caseNotFound } from '../case-store/route';
import { jsonError, jsonOk, readJson } from '../http';
import type { OrgTx } from '../pg/with-tx';
import { settlementBlocker } from './record';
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

export type CloseAccess =
  /** 通過，而且是主辦組織的路徑。 */
  | { kind: 'allowed' }
  /** 身分與角色都通過，只是案件的狀態或種類不符：呼叫端回 409。 */
  | { kind: 'blocked'; failure: SettlementFailure }
  /** 其他一律當作案件不存在。 */
  | { kind: 'denied' };

/**
 * `case.close` 的權限檢查。動作表只在結算中放行，但案件不在結算中時要回 409，不是 404（驗收條件 4）。
 *
 * 為什麼安全：decideAccess 的檢查順序是成員、動作授予、viewer 寫入、組織角色，最後才是案件狀態。
 * 動作表的 `relations` 是空的，只有主辦組織的路徑。所以拿到 `state_not_allowed` 或 `case_closed_read_only` 的人
 * 一定是主辦組織有寫入權限的成員。viewer、承租人、屋主與別的組織都在前面就被拒絕，一律是 `denied`。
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
