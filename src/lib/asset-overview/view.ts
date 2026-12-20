import type { OverviewCountRow, OverviewIcon, OverviewItemRow, OverviewRowData, OverviewSectionData, OverviewStat, OverviewTemplateProps } from '@/components/reui/templates/OverviewTemplate';
import { ASSET_VIEW_LABEL } from '../asset-list/row';
import { CONTRACT_DOCUMENT_NAMES, signerRoleTitle } from '../labels';
import { NAV_LABEL } from '../nav/labels';
import { propertiesNav } from '../nav/properties';
import { countsOf, endingLeasesOf, openRepairsOf, propertySubject, signingsOf, todosOf, type AssetCategory, type AssetOverviewFacts, type OverviewSubject } from './facts';

// 資產總覽交給「總覽」頁面範本的資料（設計系統 v2，內容第三版）。從整個資產管理的角度看，由上而下：
//   我有哪些資產         最上方四個數字：不動產、動產、服務、修繕中
//   有什麼要我處理       要處理：三類資產混在一起，每列是一件資產加一個帶天數的事實
//   每一類的狀況         不動產、動產、服務各一段，每列是一種狀態或一個類別的件數
//   什麼在修             修繕中：物件與動產的未完成修繕
//   合約到哪了           合約：生效中的份數、簽署中的、90 天內到期的
// 這裡只把 facts.ts 的事實換成範本的形狀，不重算。純函式，不含任何樣式。
// 畫面上的字都在這個檔與範本裡：每個標題與標籤必須登記在 src/lib/ui-copy/terms.json（來源是 GLOSSARY.md 或同類產品的用詞），
// 寫法受 src/lib/ui-copy/banned.json 檢查。不顯示承租人姓名、估值、報酬率與投資建議（P0-20 規則 5）。

const PROPERTIES_HREF = propertiesNav.admin[0].href;

export interface AssetOverviewViewOptions {
  /** 登入的是組織身分（屋主或業者）。不是的話沒有資產，空狀態也不放去處。 */
  canHoldAssets?: boolean;
}

const ICON_OF: Record<AssetCategory, OverviewIcon> = { property: 'property', movable: 'movable', service: 'movable' };

/** 一件資產的列：圖示、名稱、連結，與它的類別（不動產、動產、服務）。 */
const subjectRow = (subject: OverviewSubject, i: number): Pick<OverviewItemRow, 'id' | 'icon' | 'title' | 'href'> => ({
  id: `${subject.id}-${i}`,
  icon: ICON_OF[subject.category],
  title: subject.title,
  href: subject.href,
});

const countRow = (id: string, label: string, value: number, unit: string): OverviewCountRow => ({ id, kind: 'count', label, value, unit });
/** 類別與種類的名稱是組織自己的資料（組織能新增），所以不比對用詞登記表。 */
const categoryRows = (prefix: string, categories: readonly { name: string; count: number }[], unit: string): OverviewCountRow[] =>
  categories.map((c) => ({ id: `${prefix}-${c.name}`, kind: 'count', label: c.name, labelIsData: true, value: c.count, unit }));

export function assetOverviewView(facts: AssetOverviewFacts, { canHoldAssets = true }: AssetOverviewViewOptions = {}): OverviewTemplateProps {
  const title = NAV_LABEL.overview;
  if (facts.properties.length === 0 && facts.movables.length === 0) {
    return {
      title,
      stats: [],
      sections: [],
      empty: canHoldAssets
        ? { title: '還沒有資產', description: `到${NAV_LABEL.properties}登錄你的物件。`, action: { label: `前往${NAV_LABEL.properties}`, href: PROPERTIES_HREF } }
        : { title: '還沒有資產', description: '用屋主或業者的帳號登入，才看得到資產。' },
    };
  }

  const counts = countsOf(facts);
  const todos = todosOf(facts);
  const repairs = openRepairsOf(facts);
  const signings = signingsOf(facts);
  const ending = endingLeasesOf(facts);

  const stats: [OverviewStat, OverviewStat, OverviewStat, OverviewStat] = [
    { label: ASSET_VIEW_LABEL.property, value: counts.properties, unit: '件', href: PROPERTIES_HREF },
    // 動產與服務是不動產列表裡的檢視，沒有自己的網址；修繕紀錄也沒有自己的列表頁。這三格沒有連結
    { label: ASSET_VIEW_LABEL.movable, value: counts.movables, unit: '件' },
    { label: ASSET_VIEW_LABEL.service, value: counts.services, unit: '項' },
    { label: '修繕中', value: counts.openRepairs, unit: '件' },
  ];

  const contractRows: OverviewRowData[] = [
    countRow('active', '生效中', facts.activeContracts, '份'),
    ...signings.map(({ property, signing }, i): OverviewItemRow => ({
      ...subjectRow(propertySubject(property, signing.unitLabel), i),
      id: `signing-${property.id}-${i}`,
      details: [CONTRACT_DOCUMENT_NAMES[signing.contract], `待${signerRoleTitle(signing.turn, signing.contract)}簽`],
      ...(signing.sentDaysAgo === null ? {} : { trailing: signing.sentDaysAgo === 0 ? '今天送簽' : `${signing.sentDaysAgo} 天前送簽` }),
    })),
    ...ending.map(({ property, lease }, i): OverviewItemRow => ({
      ...subjectRow(propertySubject(property, lease.unitLabel), i),
      id: `ending-${property.id}-${i}`,
      details: [CONTRACT_DOCUMENT_NAMES[lease.contract], `${lease.endsOn} 到期`],
      trailing: lease.daysLeft === 0 ? '今天到期' : `剩 ${lease.daysLeft} 天`,
    })),
  ];
  const hasContracts = facts.activeContracts > 0 || signings.length > 0 || ending.length > 0;

  const sections: OverviewSectionData[] = [
    {
      id: 'todo',
      title: '要處理',
      count: todos.length,
      rows: todos.map(({ subject, fact }, i) => ({ ...subjectRow(subject, i), details: [ASSET_VIEW_LABEL[subject.category]], fact })),
      emptyText: '沒有要處理的事',
    },
    {
      id: 'properties',
      title: NAV_LABEL.properties,
      count: counts.properties,
      link: { label: '查看全部', href: PROPERTIES_HREF },
      rows:
        counts.properties > 0
          ? [
              countRow('rented', '出租中', counts.rented, '間'),
              countRow('vacant', '空置', counts.vacant, '間'),
              countRow('entrusted', '委託業者管理', counts.entrusted, '件'),
              countRow('registrations', '登錄申請', counts.registrations, '件'),
            ]
          : [],
    },
    {
      id: 'movables',
      title: ASSET_VIEW_LABEL.movable,
      count: counts.movables,
      rows:
        counts.movables > 0
          ? [
              countRow('in-unit', '放在租賃單位裡', counts.movablesInUnit, '件'),
              countRow('not-in-unit', '沒有放在租賃單位裡', counts.movablesNotInUnit, '件'),
              ...categoryRows('movable', counts.movableCategories, '件'),
            ]
          : [],
    },
    {
      id: 'services',
      title: ASSET_VIEW_LABEL.service,
      count: counts.services,
      rows: categoryRows('service', counts.serviceKinds, '項'),
    },
    {
      id: 'repairs',
      title: '修繕中',
      count: repairs.length,
      rows: repairs.map(({ subject, openDays }, i) => ({
        ...subjectRow(subject, i),
        details: [ASSET_VIEW_LABEL[subject.category]],
        trailing: openDays === 0 ? '今天報修' : `報修 ${openDays} 天`,
      })),
    },
    {
      id: 'contracts',
      title: NAV_LABEL.contracts,
      count: facts.activeContracts + signings.length,
      rows: hasContracts ? contractRows : [],
    },
  ];

  return { title, stats, sections };
}
