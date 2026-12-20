import { NAV_LABEL } from '@/lib/nav/labels';
import ListTemplate, { type ListRowData } from '@/components/reui/templates/ListTemplate';
import { practitionerTitle, statutoryTitle, type LicenseKind } from '@/lib/labels';
import { ownershipItemStatus } from '@/lib/ownership/review-status';
import { claimedKeyText, formatWaiting, isBacklogged, queueTypeLabel, resolutionLabel, reviewHref } from '@/lib/practice-entities/display';
import type { QueueItem } from '@/lib/practice-entities/desk';
import { statusPresentation } from '@/lib/status-presentation';

// 審核台佇列（MIL-109、MIL-180，GLOSSARY「審核台」）：平台營運者處理待核對項目。列表版型（#1130），資料由 server component 載入，這個檔只把資料整理成版型要的列。
// 這個檔不寫樣式與原生元素（G5，路由登記表 src/lib/ui-structure/route-registry.mjs）。點一列直接進核對畫面。
// 待核對的最久的在前，附等待時間與狀態標籤。非出租權源項目等待超過 3 日標警示（ADR-0017 決議 12 的積壓門檻，假設）。
// 出租權源項目（MIL-201）：等待時間只算週一到週五，超過 1 個工作日標警示，兩項都相符卻停住的項目標「待處理」，核對畫面在 /desk/ownership/[id]。
// 共有人同意書項目（MIL-227）：核對畫面在 /desk/co-owner-consents/[id]，連結直接指過去。
// 只有平台營運者身分開得了。權限在 server component 與 /api/desk/* 的 route 判斷，其他身分傳 notice，只看到原因。

function describeKinds(item: QueueItem): string {
  // 出租權源與修正建號項目：宣稱的鍵
  if (item.summary.claimedKey) return claimedKeyText(item.summary.claimedKey, item.summary.claimedKeyNames);
  if (item.summary.certificateKind) return practitionerTitle(item.summary.certificateKind);
  const kinds: LicenseKind[] = item.summary.kind ? [item.summary.kind] : (item.summary.kinds ?? []);
  return kinds.map((k) => statutoryTitle(k)).join('、');
}

/** 對象：出租權源與修正建號項目是登錄方組織；證書、任職、同意書項目主要是人員；其餘是執業主體。 */
const titleOf = (item: QueueItem): string => item.summary.claimantOrgName ?? item.summary.partyName ?? item.summary.entityName ?? '—';

/** 次要文字：類型、業別或證書或鍵、執業主體或統編、許可或登記證字號。沒有的略過。 */
function detailsOf(item: QueueItem): string[] {
  const entity = item.summary.claimantOrgName ? null : item.summary.partyName ? item.summary.entityName : item.summary.taxId;
  return [queueTypeLabel(item.type), describeKinds(item), entity, item.summary.permitNo].filter((v): v is string => Boolean(v));
}

/** 狀態：出租權源項目有自己的狀態（待處理、超過 1 個工作日），其餘項目只有待核對與已結案。 */
function statusOf(item: QueueItem): ListRowData['status'] {
  return item.type === 'leasing_authority'
    ? statusPresentation('ownershipItem', ownershipItemStatus({ status: item.status, resolution: item.resolution, overdue: item.overdue, held: item.summary.held === true }))
    : statusPresentation('reviewItem', item.status);
}

/** 等待時間：出租權源只算工作日，其餘項目算日曆日。超過門檻時用警示色。 */
function waitingOf(item: QueueItem): NonNullable<ListRowData['trailing']> {
  if (item.type === 'leasing_authority') return { text: formatWaiting(item.waitingBusinessMs), warn: item.overdue };
  const backlogged = isBacklogged(item.waitingMs);
  return { text: backlogged ? `${formatWaiting(item.waitingMs)}（超過 3 日）` : formatWaiting(item.waitingMs), warn: backlogged };
}

const toRow = (item: QueueItem, trailing: ListRowData['trailing']): ListRowData => ({
  id: item.id,
  href: reviewHref(item),
  title: titleOf(item),
  details: detailsOf(item),
  status: statusOf(item),
  trailing,
});

export default function DeskQueue({ open, resolved, notice }: { open: QueueItem[]; resolved: QueueItem[]; notice?: string }) {
  return (
    <ListTemplate
      title={NAV_LABEL.desk}
      notice={notice}
      views={[
        {
          id: 'open',
          label: '待核對',
          rows: open.map((item) => toRow(item, waitingOf(item))),
          emptyText: '沒有待核對的項目。有新的送件時，項目會出現在這裡。',
        },
        {
          id: 'resolved',
          label: '已結案',
          rows: resolved.map((item) => toRow(item, { text: resolutionLabel(item.resolution) })),
          emptyText: '還沒有結案的項目。判定送出後，項目會移到這裡。',
        },
      ]}
    />
  );
}
