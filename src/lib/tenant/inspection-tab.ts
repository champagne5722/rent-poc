import { withCaseMemberTx } from '../case-store';
import { isTenantRelation } from '../cases';
import { certificateViewer, listCertificates } from '../inspection-certificates';
import { listInspectionsForLessee } from '../inspection-records';
import type { PartyRequestContext } from './service';
import { toTenantCertificateStatus, toTenantInspectionView, type TenantCertificateStatus, type TenantInspectionView } from './views';

// 承租人案件頁「點交」分頁的資料（MIL-141 畫面段 B）。頁面（server component）讀好再傳給分頁，分頁不另外請求。
// 兩次讀取各自過 withCaseMemberTx：點交紀錄是 inspection.read，點交證明是 inspection_certificate.read，結案後都仍可讀。
// 承租人讀不到草稿的點交紀錄（repository 與資料庫政策擋），也讀不到還沒送簽的點交證明。
// 回給畫面的形狀經白名單 mapper（views.ts）：沒有別人的 party ID、沒有證明的內容快照。
// 不是成員、關係已結束、案件不存在，一律丟 Forbidden，由頁面轉成 notFound()。

export interface TenantInspectionTabData {
  inspections: TenantInspectionView[];
  /** 由新到舊。 */
  certificates: TenantCertificateStatus[];
}

export async function loadTenantInspectionTab(rc: PartyRequestContext, caseId: string): Promise<TenantInspectionTabData> {
  const inspections = await withCaseMemberTx(rc, { caseId, action: 'inspection.read' }, async (tx) => {
    const views = await listInspectionsForLessee(tx);
    return views.map((v) => toTenantInspectionView(v, rc.partyId));
  });
  const certificates = await withCaseMemberTx(rc, { caseId, action: 'inspection_certificate.read' }, async (tx) => {
    // 承租人端只服務承租人與共同承租人，與 /api/tenant/cases/[id]/inspection-certificates 相同
    if (!tx.relations.some(isTenantRelation)) return [];
    const view = await certificateViewer(tx);
    return (await listCertificates(tx, tx.caseId, 'lessee')).map((c) => toTenantCertificateStatus(view(c)));
  });
  return { inspections, certificates };
}
