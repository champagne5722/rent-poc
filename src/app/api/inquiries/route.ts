import { authorize } from '@/lib/authorize';
import { jsonOk } from '@/lib/http';
import { listInquiries } from '@/lib/inquiries';
import { inOrgTx } from '@/lib/org-route';

// 刊登者的詢問列表（#761）。只回自己組織的詢問。
export async function GET() {
  return inOrgTx(async (tx) => {
    await authorize(tx, 'property.read', { type: 'org' });
    return jsonOk({ data: await listInquiries(tx) });
  });
}
