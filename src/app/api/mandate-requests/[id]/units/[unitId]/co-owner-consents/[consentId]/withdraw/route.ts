import { NextRequest } from 'next/server';
import { withdrawConsentFlow } from '@/lib/co-owner-consent';
import { guardRequestConsent, requestConsentNotFound, validRequestConsentIds, type RequestConsentItemCtx } from '@/lib/co-owner-consent/request-route';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';

/**
 * 撤下一份待核對的同意書（MIL-227 資料段二丙）。撤下後才能重新上傳。已通過或已退回的同意書不能撤下（409 not_pending）。
 * 資料庫函式同交易寫事件與稽核事件（co_owner_consent.withdraw），提交後刪 FileStore 的檔案。
 * 別人的申請、不屬於這個申請與租賃單位的同意書、業者的呼叫與不存在的同意書，回應逐位元相同（404）。
 */
export async function POST(_request: NextRequest, { params }: RequestConsentItemCtx) {
  const ids = await params;
  if (!validRequestConsentIds(ids)) return requestConsentNotFound();
  const guard = await guardRequestConsent('co_owner_consent.withdraw', { requestId: ids.id, unitId: ids.unitId, consentId: ids.consentId });
  if (!guard.ok) return guard.response;

  const result = await withdrawConsentFlow(guard.actor, ids.consentId, { store: getFileStore('general') });
  switch (result.status) {
    case 'withdrawn':
      return jsonOk({ data: { id: ids.consentId, status: 'withdrawn' } });
    case 'not_found':
      return requestConsentNotFound();
    case 'not_pending':
      return jsonError(409, '這份同意書已經不在待核對，不能撤下', 'not_pending');
  }
}
