import { jsonError, jsonOk } from '@/lib/http';
import { previewCoOwnerConsentFlow } from '@/lib/ownership/co-owner-desk';
import { requireOwnershipOperator } from '@/lib/ownership/operator';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 審核台的共有人同意書項目詳情與核對預覽（MIL-227 資料段二甲）。只有平台營運者。[id] 是審核項目 ID，等於同意書 ID。
 * 回 { data: { header, preview } }：
 *   header：登錄方組織 ID 與名稱、項目狀態與結案原因。
 *   preview：同意書綁的目標（contractId，或申請加租賃單位 requestId 與 rentalUnitId，恰好一種有值）、同意書種類與序號、狀態（resolution：null 待核對、withdrawn、verified、rejected）、是否已失效（ended）、
 *     problem（現在能不能通過：null 可以，否則是 contract_not_draft、request_not_open、not_owner、no_roster、signer_not_on_roster、rows_unmapped、signer_row 之一）、
 *     address（合約是物件地址，申請是租賃單位的錨點地址，核對房屋門牌用）、entries（涵蓋的每一筆：上傳當時的列號、現在的列號或 null、遮罩姓名、登記次序、應有部分）、
 *     fileUrl（開啟原檔的路徑，每次開啟寫稽核事件）。
 * 預覽唯讀，不讀原檔，所以不寫 vault.read。讀登錄方的資料用該組織的 operator 脈絡，工單號是項目編號（ADR-0026 決議 7）。
 */
export async function GET(_request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, '審核項目不存在');
  const operator = await requireOwnershipOperator();
  if (!operator.ok) return operator.response;
  const result = await previewCoOwnerConsentFlow(operator.runs, id);
  if (result.status === 'not_found') return jsonError(404, '審核項目不存在');
  return jsonOk({ data: { header: result.header, preview: result.preview } });
}
