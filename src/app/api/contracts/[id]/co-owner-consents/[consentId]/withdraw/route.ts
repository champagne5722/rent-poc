import { NextRequest } from 'next/server';
import { withdrawConsentFlow } from '@/lib/co-owner-consent';
import { contractIdOf, contractNotFound } from '@/lib/contracts/route';
import { requestContext } from '@/lib/current-request-context';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { authorizeOnly } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';

type Ctx = { params: Promise<{ id: string; consentId: string }> };

/**
 * 撤下一份待核對的同意書（MIL-227）。撤下後才能重新上傳。已通過或已退回的同意書不能撤下（409 not_pending）。
 * 資料庫函式同交易寫事件與稽核事件（co_owner_consent.withdraw），提交後刪 FileStore 的檔案。
 * 別的組織的同意書、同物件其他共有人的同意書與不存在的同意書，回應逐位元相同（404）。
 */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id: rawId, consentId } = await params;
  const id = await contractIdOf(Promise.resolve({ id: rawId }));
  if (!id || !isUlid(consentId)) return contractNotFound();
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  if (rc.kind !== 'org') return jsonError(403, '此操作需要組織身分');
  const denied = await authorizeOnly('co_owner_consent.withdraw', { type: 'contract', id });
  if (denied) return denied;

  const result = await withdrawConsentFlow({ orgId: rc.orgId, partyId: rc.partyId, role: rc.role }, consentId, { store: getFileStore('general') });
  switch (result.status) {
    case 'withdrawn':
      return jsonOk({ data: { id: consentId, status: 'withdrawn' } });
    case 'not_found':
      return contractNotFound();
    case 'not_pending':
      return jsonError(409, '這份同意書已經不在待核對，不能撤下', 'not_pending');
  }
}
