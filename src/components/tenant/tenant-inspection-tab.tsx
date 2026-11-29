import type { TabsProps } from 'antd';
import { Tag } from 'antd';
import { TENANT_INSPECTION_TEXT } from '@/lib/labels/tenant-inspection-labels';
import type { TenantCaseDetail } from '@/lib/tenant/types';
import type { TenantInspectionTabData } from '@/lib/tenant/inspection-tab';
import TenantInspectionPanel from './TenantInspectionPanel';
import { hasPendingForMe } from './tenant-inspection-view';

// 承租人案件頁「點交」分頁的項目（MIL-141 畫面段 B）。給 TenantCaseView 的 extraTabs。
// 頁面（server component）用 loadTenantInspectionTab 讀好資料，再用這個函式組成 { key, label, children }。
// 有紀錄在等我確認時，分頁標籤加「待確認」的標示（文字，不只靠顏色）。確認成功後 router.refresh()，標示隨之更新。

export function tenantInspectionTab(detail: TenantCaseDetail, data: TenantInspectionTabData): NonNullable<TabsProps['items']>[number] {
  const pending = hasPendingForMe(data.inspections, detail.state);
  return {
    key: 'inspections',
    label: (
      <span>
        {TENANT_INSPECTION_TEXT.tabLabel}
        {pending && (
          <>
            {' '}
            <Tag color="processing">{TENANT_INSPECTION_TEXT.tabPendingTag}</Tag>
          </>
        )}
      </span>
    ),
    children: (
      <TenantInspectionPanel
        caseId={detail.id}
        caseKind={detail.caseKind}
        businessType={detail.businessType}
        caseState={detail.state}
        myRelation={detail.relation}
        views={data.inspections}
        certificates={data.certificates}
      />
    ),
  };
}
