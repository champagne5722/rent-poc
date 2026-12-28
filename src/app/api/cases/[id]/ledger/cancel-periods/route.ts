import { NextRequest } from 'next/server';
import { hasCancelPeriodsAccess, terminateCasePeriods } from '@/lib/case-ledger';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';

// 提前終止後取消應收期別（R14，ADR-0050 決議 5，#1037）。終止日之後才開始的期別改為已取消，終止日所在的期別不調整金額。
// 權限是 ledger.cancel_periods：與登錄入帳同一批人（自管與轉租的出租人、主辦組織的 admin 與 staff；
// 代管業者要委託範圍含收租，沒有生效中的委託或範圍不含時一律拒絕）。別的組織的案件成員通過動作表也不放行。
// 取消不能復原，所以案件必須在結算中（取消退租只在退租中）。畫面必須二次確認。
//
// 請求：POST，本文 `{ terminationDate: 'YYYY-MM-DD' }`。
// 回應：
//   200 `{ data: { cancelledPeriods: ['2027-01'], releasedToPrepaid: 30000 } }`。重送同一個終止日回 200、空陣列與 0。
//       releasedToPrepaid 是配在被取消期別上的租金，同一個交易轉成預收租金的金額（#1721）。
//   400 終止日缺少或不是合法的 YYYY-MM-DD。只有通過授權的人看得到。
//   400 `out_of_term`：終止日早於租期開始或晚於租期結束（#1038），帶 termStart、termEnd。租期取案件的租期，案件沒有時取應收期別的起訖。
//   409 `no_termination_date`：案件沒有記下終止日（結束原因不是提前終止，#1721）。
//   409 `termination_date_mismatch`：終止日和案件記下的終止日不同（#1721），帶 recordedDate。
//   409 `wrong_state`：案件不在結算中。只有通過授權的人看得到。
//   404：案件不存在、沒有權限、不是租賃案件，回應逐位元相同。

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const payload = await readJson(request);
  const terminationDate =
    typeof payload === 'object' && payload !== null && 'terminationDate' in payload && typeof payload.terminationDate === 'string' ? payload.terminationDate : null;

  return inOrgTxAs(async (tx) => {
    // 與 GET settlement 的 canCancelPeriods 用同一份授權判斷（hasCancelPeriodsAccess）。以案件成員身分（別的組織的出租人）通過動作表也不放行：
    // 交易的組織脈絡不是案件的組織，回應與沒有權限相同
    if (!(await hasCancelPeriodsAccess(tx, caseId, { forWrite: true }))) return caseNotFound();
    if (terminationDate === null) return jsonError(400, '請填終止日（YYYY-MM-DD）');
    const result = await terminateCasePeriods(tx, caseId, terminationDate);
    if (result.ok) return jsonOk({ data: { cancelledPeriods: result.cancelledPeriods, releasedToPrepaid: result.releasedToPrepaid } });
    switch (result.reason) {
      case 'invalid_date':
        return jsonError(400, '終止日必須是存在的日期，格式 YYYY-MM-DD');
      case 'out_of_term':
        return jsonOk({ error: '終止日不得早於租期開始，也不得晚於租期結束', code: 'out_of_term', termStart: result.termStart, termEnd: result.termEnd }, { status: 400 });
      case 'no_termination_date':
        return jsonError(409, '這個案件沒有記下終止日，不能取消應收期別', 'no_termination_date');
      case 'termination_date_mismatch':
        return jsonOk({ error: `終止日必須和案件記下的終止日相同（${result.recordedDate}）`, code: 'termination_date_mismatch', recordedDate: result.recordedDate }, { status: 409 });
      case 'wrong_state':
        return jsonError(409, '案件不在結算中，不能取消應收期別', 'wrong_state');
      case 'not_found':
        return caseNotFound();
    }
  });
}
