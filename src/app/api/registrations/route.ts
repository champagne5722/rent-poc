import { authorize } from '@/lib/authorize';
import { jsonOk } from '@/lib/http';
import { inOrgTx } from '@/lib/org-route';
import { listRegistrations } from '@/lib/properties';

// 登錄申請的列表（MIL-221，ADR-0031）。只列呼叫者自己組織的申請（階段是 registration），新的在前。
// 登錄申請不佔建號，也不是物件。別的組織有沒有同一個建號的申請或物件，這裡看不出來：
// 資料只從呼叫者自己的 org.properties 出發，階段只由呼叫者自己的錨點與節點決定。
// `data` 是 Registration[]：Property 的欄位，加上 stage（固定 registration）與 step（awaiting_transcript、under_review、failed）。
export async function GET() {
  return inOrgTx(async (tx) => {
    await authorize(tx, 'registration.read', { type: 'org' });
    return jsonOk({ data: await listRegistrations(tx) });
  });
}
