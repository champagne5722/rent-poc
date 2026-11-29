import { jsonError } from '@/lib/http';

// 包租與轉租的舊建立方式（`POST /api/contracts` 不帶 `case_kind`）已關閉（MIL-211 資料段二乙，MIL-235）。
// 包租案件必須從已接受的住宅包租申請建立，轉租案件必須連到有效的包租案件，兩者都只走帶 `case_kind` 的路徑。
// 自管租賃的舊路徑（`contract_type: lease` 不帶 `case_kind`）不在這裡關。
export const CASE_KIND_REQUIRED_CODE = 'case_kind_required';
export const CASE_KIND_REQUIRED_MESSAGE = '包租與轉租必須帶 case_kind 建立案件，包租案件另須帶已接受的申請';

export function caseKindRequired(): Response {
  return jsonError(400, CASE_KIND_REQUIRED_MESSAGE, CASE_KIND_REQUIRED_CODE);
}
