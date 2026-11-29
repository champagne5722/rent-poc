import { NextRequest } from 'next/server';
import { authorizeIgnoringState } from '@/lib/authorize';
import { contractNotFound } from '@/lib/contracts/route';
import { jsonOk } from '@/lib/http';
import { inOrgTx } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { PaperHostRefusal, withHostRefusals } from '@/lib/paper-signing/host';
import { linkJson } from '@/lib/paper-signing/host-view';
import { reissueSeatLink } from '@/lib/paper-signing/links';

type Ctx = { params: Promise<{ id: string; signerId: string }> };

/**
 * 替一個對方席位重發確認連結（MIL-249）。這個席位目前未作廢的連結立刻作廢，舊碼無效。沒有請求本文。
 * 只有主辦組織的 admin 與 staff。前提：任務在簽署中、已上傳掃描檔、這個席位是對方席位。
 * 席位已確認或否認時回 409 seat_already_answered：結果寫入後不能改，也不能重發。
 * 成功回 201：{ data: { confirmation_id, signer_id, role, role_title, name, code, path, expires_at } }。
 * code 與 path 是明碼與站內路徑，只在這次回應出現，平台不寄信。
 */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id: rawId, signerId } = await params;
  if (!isUlid(rawId)) return contractNotFound();
  const id = rawId;
  return withHostRefusals(async () => {
    return inOrgTx(async (tx) => {
      if ((await authorizeIgnoringState(tx, 'contract.paper_link', { type: 'contract', id })) === null) {
        throw new PaperHostRefusal('task_not_in_progress');
      }
      // 編號格式不對與找不到的編號同一個回應。先過權限才看，沒有權限的人看不到這個差別
      if (!isUlid(signerId)) throw new PaperHostRefusal('seat_not_found');
      const link = await reissueSeatLink(tx, id, signerId);
      if (!link) return contractNotFound();
      return jsonOk({ data: linkJson(link) }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
    });
  });
}
