import { jsonError } from '@/lib/http';

// 舊建立方式（`POST /api/contracts` 不帶 `case_kind`）已全部關閉。
// 包租與轉租在 MIL-211 資料段二乙關閉，自管租賃在 MIL-235 關閉。
// 案件從物件往下建：租賃、包租、轉租都只走帶 `case_kind` 的路徑，伺服端才會建案件並檢查委託管理案件。
// 包租案件另須帶已接受的申請，轉租案件必須連到有效的包租案件。
export const CASE_KIND_REQUIRED_CODE = 'case_kind_required';
export const CASE_KIND_REQUIRED_MESSAGE = '建立合約必須帶 case_kind 建立案件，包租案件另須帶已接受的申請';

export function caseKindRequired(): Response {
  return jsonError(400, CASE_KIND_REQUIRED_MESSAGE, CASE_KIND_REQUIRED_CODE);
}
