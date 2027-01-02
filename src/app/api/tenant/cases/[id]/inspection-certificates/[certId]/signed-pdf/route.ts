import { NextRequest } from 'next/server';
import { memberSignedPdfResponse } from '@/lib/inspection-certificates/route-support';
import { isUlid } from '@/lib/pg/ulid';
import { caseIdOf, caseNotFound, inTenantContext } from '@/lib/tenant/route';

// 承租人下載已簽點交證明（MIL-138 段二決定 10）。只有那一份的簽署人可以，更正過 Email 的同一個人也可以（#1783）。成員資格與案件狀態由 withCaseMemberTx 檢查，結案後仍可下載。
// 檔案經 FileStore 讀取並核對 SHA-256。這裡不向簽署服務商補抓：補抓需要組織脈絡，由出租人端的下載入口負責。
// 承租人讀不到還沒送簽的證明（資料庫政策與查詢條件都擋）。不存在、沒有權限與格式錯誤是同一個 404。

type Ctx = { params: Promise<{ id: string; certId: string }> };

export async function GET(_request: NextRequest, { params }: Ctx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const { certId } = await params;
  if (!isUlid(certId)) return caseNotFound();
  // 這條路徑只服務承租人與共同承租人。出租人與屋主走出租人端的下載入口
  return inTenantContext((rc) => memberSignedPdfResponse(rc, caseId, certId, { tenantOnly: true }));
}
