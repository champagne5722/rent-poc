import { NextRequest } from 'next/server';
import { authorizeIgnoringState } from '@/lib/authorize';
import { contractNotFound } from '@/lib/contracts/route';
import { jsonOk } from '@/lib/http';
import { inOrgTx } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { PaperHostRefusal, withHostRefusals } from '@/lib/paper-signing/host';
import { revokeSeatLink } from '@/lib/paper-signing/links';

type Ctx = { params: Promise<{ id: string; confirmationId: string }> };

/**
 * 作廢一個確認連結（MIL-249）。作廢後這個連結立刻無效，對方打開看到與無效連結相同的 404。沒有請求本文。
 * 只有主辦組織的 admin 與 staff。連結必須屬於這份合約的紙本任務，否則回 404 link_not_found。
 * 已作廢或已有結果（對方已確認或否認）的連結回 409 link_not_active。
 * 作廢之後這個席位沒有連結（狀態 no_link），要新的連結用 POST .../seats/[signerId]/link。
 * 成功回 200：{ data: { confirmation_id, signer_id } }。
 */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id: rawId, confirmationId } = await params;
  if (!isUlid(rawId)) return contractNotFound();
  const id = rawId;
  return withHostRefusals(async () => {
    return inOrgTx(async (tx) => {
      if ((await authorizeIgnoringState(tx, 'contract.paper_link', { type: 'contract', id })) === null) {
        throw new PaperHostRefusal('task_not_in_progress');
      }
      // 編號格式不對與找不到的編號同一個回應。先過權限才看，沒有權限的人看不到這個差別
      if (!isUlid(confirmationId)) throw new PaperHostRefusal('link_not_found');
      const revoked = await revokeSeatLink(tx, id, confirmationId);
      if (!revoked) return contractNotFound();
      return jsonOk({ data: { confirmation_id: revoked.confirmationId, signer_id: revoked.signerId } });
    });
  });
}
