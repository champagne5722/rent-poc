import type { OverviewRowData, OverviewSectionData, OverviewTemplateProps, OverviewTone } from '@/components/reui/templates/OverviewTemplate';
import { NO_OPEN_CASE, type AssetHealth } from '../asset-list/row';
import { casesNav } from '../nav/cases';
import { NAV_LABEL } from '../nav/labels';
import { propertiesNav } from '../nav/properties';
import type { AssetOverview, OverviewCategory, OverviewRow } from './derive';

// 資產總覽交給「總覽」頁面範本的資料（設計系統 v2）。只把 derive.ts 推導好的清冊換成範本的形狀：
// 統計區四格（總數、各分類的件數、需要注意的件數）、需要注意、進行中的流動、依分類。這裡不重算件數與健康度。
// 只放件數，不顯示估值、報酬率與投資建議（P0-20 規則 5）。純函式，不含任何樣式。

// 讀資料庫時的健康度只判斷租約到期、空置與修繕；其餘的來源還沒有寫入資料庫，寫明，免得「正常」被當成沒有問題的保證
export const HEALTH_COVERAGE_NOTE = '健康度目前依租約到期、空置與修繕判斷；租金逾期、押金結算與當事人確認的資料還沒接上。';

const PROPERTIES_HREF = propertiesNav.admin[0].href;
const CASES_HREF = casesNav.admin[0].href;

/** 列在「需要注意」的健康度，與標籤圓點的色調。其餘的健康度不列。 */
const ATTENTION_TONE: Partial<Record<AssetHealth, OverviewTone>> = { at_risk: 'danger', attention: 'warning' };

function notCountedText({ retired, service, notEstablished }: AssetOverview['notCounted']): string | null {
  const parts = [
    ...(notEstablished > 0 ? [`尚未成立的登錄申請 ${notEstablished} 件`] : []),
    ...(retired > 0 ? [`不再使用的動產 ${retired} 件`] : []),
    ...(service > 0 ? [`服務 ${service} 項`] : []),
  ];
  return parts.length > 0 ? `不計入：${parts.join("、")}` : null;
}

export function assetOverviewView(overview: AssetOverview): OverviewTemplateProps {
  const title = NAV_LABEL.overview;
  const description = '你名下與受託的資產。件數與狀態由資料算出。';
  const all: { category: OverviewCategory; row: OverviewRow }[] = overview.sections.flatMap((s) => s.rows.map((row) => ({ category: s.category, row })));

  if (all.length === 0) {
    return { title, description, stats: [], sections: [], empty: { title: '目前沒有資產', description: '你的物件與動產，或你受託的物件，會出現在這裡。' } };
  }

  const attention: OverviewRowData[] = all.flatMap(({ category, row }) => {
    const tone = row.health ? ATTENTION_TONE[row.health] : undefined;
    return tone ? [{ id: row.id, icon: category, title: row.title, href: row.href, badge: { tone, label: row.healthLabel }, meta: row.reasons.join('；') }] : [];
  });
  const flows: OverviewRowData[] = all
    .filter(({ row }) => row.currentFlow !== NO_OPEN_CASE)
    .map(({ category, row }) => ({ id: row.id, icon: category, title: row.title, href: row.href, meta: row.currentFlow, trailing: row.flowSummary ?? undefined }));
  const countOf = (category: OverviewCategory) => overview.sections.find((s) => s.category === category)?.count ?? 0;
  const excluded = notCountedText(overview.notCounted);

  const sections: OverviewSectionData[] = [
    {
      id: 'attention',
      title: '需要注意',
      count: attention.length,
      link: { label: `在${NAV_LABEL.properties}查看`, href: PROPERTIES_HREF },
      rows: attention,
      emptyText: '沒有需要注意的不動產。',
    },
    {
      id: 'flows',
      title: '進行中的流動',
      count: flows.length,
      link: { label: `在${NAV_LABEL.cases}查看`, href: CASES_HREF },
      rows: flows,
      emptyText: `${NO_OPEN_CASE}。`,
    },
    {
      id: 'categories',
      title: '依分類',
      rows: overview.sections.map((s) => ({
        id: s.category,
        icon: s.category,
        title: s.label,
        // 動產還沒有自己的列表頁，所以這一列沒有連結
        href: s.category === 'property' ? PROPERTIES_HREF : null,
        trailing: `${s.count} 件`,
      })),
      emptyText: '',
    },
  ];

  return {
    title,
    description,
    stats: [
      { label: '資產總數', value: overview.total, unit: '件' },
      { label: '不動產', value: countOf('property'), unit: '件' },
      { label: '動產', value: countOf('movable'), unit: '件' },
      { label: '需要注意', value: attention.length, unit: '件' },
    ],
    notes: [...(excluded ? [excluded] : []), HEALTH_COVERAGE_NOTE],
    sections,
  };
}
