import { authorize, bindAccessContext, checkAccess, Forbidden } from '../authorize';
import { readDocPermissions } from '../contract-doc/permissions';
import { requestContext } from '../current-request-context';
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import { toDbContext } from '../request-context';
import { readCaseDetail } from './load';
import type { CaseDetailView } from './view';

// 新版案件詳情在 server component 的載入入口（#913）。登入與授權和舊版詳情（case-detail-load.ts）相同：
// 沒登入時丟 Unauthenticated，由頁面導向登入；格式錯誤的編號、不存在的案件、沒有權限，對外同一個「找不到」。

export type CaseDetailNextLoad = { kind: 'ok'; detail: CaseDetailView } | { kind: 'not_found' } | { kind: 'forbidden' };

export async function loadCaseDetailNext(id: string, now: Date = new Date()): Promise<CaseDetailNextLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    const detail = await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'case.read_summary', { type: 'case', id });
      // 加入共同承租人的入口：和 POST /api/cases/[id]/members 同一個動作，案件種類另在載入時判斷
      const addCoLessee = (await checkAccess(tx, 'case_member.manage', { type: 'case', id })).allowed;
      // 指派經紀人與上傳說明書：和 PUT .../broker、POST .../disclosure 同一個動作
      const brokering = (await checkAccess(tx, 'mandate.broker_lease', { type: 'case', id })).allowed;
      // 放棄案件：和 POST /api/cases/[id]/abandon 同一個動作（主辦組織的管理員與業務人員，草稿或簽署中）
      const abandon = (await checkAccess(tx, 'case.abandon', { type: 'case', id })).allowed;
      // 終止委託：和 POST /api/cases/[id]/terminate 同一個動作（委託管理與委託租賃，生效中）
      const terminate = (await checkAccess(tx, 'mandate.terminate', { type: 'case', id })).allowed;
      // 結束此案件：和 POST /api/cases/[id]/release 同一個動作（代管租賃案件的管理員）
      const release = (await checkAccess(tx, 'case.release', { type: 'case', id })).allowed;
      // 撤回簽署中的附件二與不動產說明書：和 POST .../documents/[documentId]/void 同一個動作
      const voidDocument = (await checkAccess(tx, 'contract.void', { type: 'case', id })).allowed;
      // 重寄與記錄書面通知：和 POST .../sublease-owner-notice 與 .../record 同一個動作
      const readOwnerNotice = (await checkAccess(tx, 'sublease_owner_notice.read', { type: 'case', id })).allowed;
      const sendOwnerNotice = (await checkAccess(tx, 'sublease_owner_notice.send', { type: 'case', id })).allowed;
      const recordOwnerNotice = (await checkAccess(tx, 'sublease_owner_notice.record', { type: 'case', id })).allowed;
      // 轉租同意確認書的交付（#1051）：和 GET 與兩個 POST 同一個動作（轉租案件的主辦組織，重寄與取得連結在送簽之後、結案之前）
      const readConsentDelivery = (await checkAccess(tx, 'sublease_consent_delivery.read', { type: 'case', id })).allowed;
      const sendConsentDelivery = (await checkAccess(tx, 'sublease_consent_delivery.send', { type: 'case', id })).allowed;
      return readCaseDetail(tx, { caseId: id, now, can: { addCoLessee, readConsentDelivery, sendConsentDelivery, brokering, abandon, terminate, release, voidDocument, readOwnerNotice, sendOwnerNotice, recordOwnerNotice, contractActions: readDocPermissions, coOwnerConsentRead: async (t, contractId) => (await checkAccess(t, 'co_owner_consent.read', { type: 'contract', id: contractId })).allowed } });
    });
    return detail ? { kind: 'ok', detail } : { kind: 'not_found' };
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
}
