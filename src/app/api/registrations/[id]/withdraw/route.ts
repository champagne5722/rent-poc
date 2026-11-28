import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { listRegistrationTranscriptFiles, withdrawRegistration } from '@/lib/properties';
import { propertyNotFound } from '@/lib/properties/not-found';
import { purgeTranscriptFiles } from '@/lib/properties/registration-files';
import { WITHDRAW_ESTABLISHED_MESSAGE, WITHDRAW_IN_USE_MESSAGE } from '@/lib/properties/registration-messages';

type Ctx = { params: Promise<{ id: string }> };

// 收回登錄申請（MIL-221，ADR-0031）。`[id]` 是物件列的 ID。呼叫第一部分的 registry.withdraw_registration：
// 節點失效、審核項目與個案結案、物件列刪除、錨點停用都在同一個交易。成功後，交易提交之後才刪除 FileStore 的謄本檔。
// 回應：
// - 200 `{ data: { id, result: 'withdrawn' } }`。
// - 404：格式錯誤、別的組織的、不存在的 ID，與 viewer 的收回，四者逐位元相同（propertyNotFound）。
// - 409 code `established`：物件已成立（含呼叫者自己已核對的物件與所有權已變更的物件）。
// - 409 code `in_use`：申請已被案件、合約、委託管理申請或住宅包租申請使用。
// 回應只取決於呼叫者自己的資料，別的組織的申請、物件與個案不改變它，也不改變稽核事件。
// 稽核事件 property.registration_withdraw 寫在呼叫者自己的鏈，payload 只放租賃單位 ID。
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  let purge: Awaited<ReturnType<typeof listRegistrationTranscriptFiles>> = [];
  let orgId = '';
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'registration.withdraw', { type: 'property', id });
    // 收回之後物件列已刪，所以先取送件清單。收回沒有成功時不使用
    const files = await listRegistrationTranscriptFiles(tx, id);
    const outcome = await withdrawRegistration(tx, id);
    switch (outcome) {
      case 'withdrawn':
        purge = files;
        orgId = rc.orgId;
        return jsonOk({ data: { id, result: 'withdrawn' } });
      case 'not_found':
        return propertyNotFound();
      case 'established':
        return jsonError(409, WITHDRAW_ESTABLISHED_MESSAGE, 'established');
      case 'in_use':
        return jsonError(409, WITHDRAW_IN_USE_MESSAGE, 'in_use');
    }
  });
  // 交易已提交（回應是 200）才刪檔。交易回滾或拒絕時 purge 是空的
  if (response.status === 200 && purge.length > 0) await purgeTranscriptFiles(getFileStore('general'), orgId, purge);
  return response;
}
