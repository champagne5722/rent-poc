import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import TenantCaseView from '@/components/TenantCaseView';
import TenantRepairPanel from '@/components/tenant/TenantRepairPanel';
import { tenantInspectionTab } from '@/components/tenant/tenant-inspection-tab';
import { TERMINAL_CASE_STATES } from '@/lib/access';
import { Forbidden } from '@/lib/authorize';
import { TENANT_REPAIR_TAB_KEY, TENANT_REPAIR_TAB_LABEL } from '@/lib/labels/tenant-repair-labels';
import { isUlid } from '@/lib/pg/ulid';
import { loadTenantCaseDetail, type PartyRequestContext } from '@/lib/tenant';
import { TENANT_CASE_FALLBACK_TITLE, tenantCaseDocumentTitle } from '@/lib/tenant/case-page-title';
import { loadTenantInspectionTab } from '@/lib/tenant/inspection-tab';
import { partyContextOrResponse } from '@/lib/tenant/route';

// 案件詳情（MIL-121）。別人的案件、不存在的案件、格式錯誤的編號，一律 notFound()，畫面相同（P0-09 AC1）。
//
// 給 E 線（MIL-140、MIL-123）：押金台帳、點交、報修的資料在這裡讀，再用 TenantCaseView 的 extraTabs 傳進去。
// 1. 資料：寫一個收 CaseMemberTx 的 repository 方法，查詢一律用 tx.caseId 過濾（src/lib/tenant/queries.ts 的寫法），
//    加進 loadTenantCaseDetail 的回傳，或另開 withCaseMemberTx 呼叫（動作要先加進 src/lib/access/actions/<模組>.ts）。
// 2. 畫面：做成 server 或 client 元件，包成 { key, label, children } 傳給 extraTabs。結案後所有寫入入口必須隱藏，
//    TenantCaseView 的 readOnly 已依案件狀態算好，extraTabs 的元件請自行接 readOnly（見 README）。
// 點交分頁（MIL-141 畫面段 B）：loadTenantInspectionTab 讀資料，tenantInspectionTab 組成分頁，案件狀態由分頁自己判斷唯讀。
// generateMetadata 與頁面讀同一份案件詳情。requestContext() 在同一個請求內回同一個物件，所以 cache 只查一次資料庫。
const loadDetailOnce = cache((rc: PartyRequestContext, id: string) => loadTenantCaseDetail(rc, id));

// 標題含案件名稱（MIL-263 段一）。名稱就是頁面標題本來會顯示的字。
// 別人的案件、不存在的案件、格式錯誤的編號、沒有登入或不是承租人身分，標題都是同一個固定字串，不比 notFound() 多洩漏。
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const context = await partyContextOrResponse();
  const { id } = await params;
  if (!context.ok || !isUlid(id)) return { title: TENANT_CASE_FALLBACK_TITLE };
  try {
    return { title: tenantCaseDocumentTitle((await loadDetailOnce(context.rc, id)).title) };
  } catch (error) {
    if (error instanceof Forbidden) return { title: TENANT_CASE_FALLBACK_TITLE };
    throw error;
  }
}

export default async function TenantCasePage({ params }: { params: Promise<{ id: string }> }) {
  const context = await partyContextOrResponse();
  if (!context.ok) return null;
  const { id } = await params;
  if (!isUlid(id)) notFound();
  let detail;
  let inspections;
  try {
    detail = await loadDetailOnce(context.rc, id);
    inspections = await loadTenantInspectionTab(context.rc, id);
  } catch (error) {
    if (error instanceof Forbidden) notFound();
    throw error;
  }
  const readOnly = TERMINAL_CASE_STATES.includes(detail.state);
  const extraTabs = [
    tenantInspectionTab(detail, inspections),
    { key: TENANT_REPAIR_TAB_KEY, label: TENANT_REPAIR_TAB_LABEL, children: <TenantRepairPanel caseId={detail.id} caseState={detail.state} readOnly={readOnly} /> },
  ];
  return <TenantCaseView detail={detail} extraTabs={extraTabs} />;
}
