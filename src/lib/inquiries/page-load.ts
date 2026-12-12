import { authorize, bindAccessContext, checkAccess, Forbidden } from '../authorize';
import { requestContext } from '../current-request-context';
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import { toDbContext } from '../request-context';
import { getInquiry, listInquiries, type Inquiry } from './repository';

// 詢問畫面的資料載入（#763）。頁面在 server component 呼叫它，規則與 GET /api/inquiries、GET /api/inquiries/[id] 相同（property.read）。
// 沒登入時丟 Unauthenticated，由頁面導向登入。只給 server component 用；route handler 走 inOrgTx。

export type InquiryListLoad =
  | { kind: 'ok'; inquiries: Inquiry[] }
  // 不是組織身分，或身分沒有查看詢問的權限
  | { kind: 'forbidden' };

export async function loadInquiryList(): Promise<InquiryListLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  try {
    return await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'property.read', { type: 'org' });
      return { kind: 'ok' as const, inquiries: await listInquiries(tx) };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}

export type InquiryDetailLoad =
  | { kind: 'ok'; inquiry: Inquiry; canManage: boolean }
  // 格式錯誤的 ID、別的組織的、不存在的，對外同一個畫面
  | { kind: 'not_found' }
  | { kind: 'forbidden' };

export async function loadInquiryDetail(id: string): Promise<InquiryDetailLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    return await withTx(toDbContext(rc), async (tx): Promise<InquiryDetailLoad> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'property.read', { type: 'org' });
      const inquiry = await getInquiry(tx, id);
      if (!inquiry) return { kind: 'not_found' };
      // 改狀態與擬約要 property.manage（PATCH /api/inquiries/[id]）。只能看的身分不顯示動作
      const canManage = (await checkAccess(tx, 'property.manage', { type: 'org' })).allowed;
      return { kind: 'ok', inquiry, canManage };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}
