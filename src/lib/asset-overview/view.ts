import { overviewSectionAnchor, type OverviewRowData, type OverviewSectionData, type OverviewStat, type OverviewTemplateProps } from '@/components/reui/templates/OverviewTemplate';
import { CONTRACT_DOCUMENT_NAMES, signerRoleTitle } from '../labels';
import { NAV_LABEL } from '../nav/labels';
import { propertiesNav } from '../nav/properties';
import { statusPresentation } from '../status-presentation';
import { countsOf, endingLeasesOf, LEASE_ENDING_WINDOW_DAYS, signingsOf, todosOf, type AssetOverviewFacts, type OverviewProperty } from './facts';

// 資產總覽交給「總覽」頁面範本的資料（設計系統 v2，內容第二版）。每一段回答屋主打開這一頁會問的一個問題：
//   我的房子租出去了嗎   最上方四個數字
//   有什麼要我處理       要處理
//   合約簽到哪了         簽署中
//   什麼快到期           90 天內到期的租賃合約
//   我有哪些房子         不動產，與動產的件數
// 這裡只把 facts.ts 的事實換成範本的形狀，不重算。純函式，不含任何樣式。
// 畫面上的字都在這個檔與範本裡：每個標題與標籤必須登記在 src/lib/ui-copy/terms.json（來源是 GLOSSARY.md 或同類產品的用詞），
// 寫法受 src/lib/ui-copy/banned.json 檢查。不顯示承租人姓名、估值、報酬率與投資建議（P0-20 規則 5）。

const PROPERTIES_HREF = propertiesNav.admin[0].href;

/** 「不動產」那一段至多列幾件；其餘到不動產的列表看。 */
export const PROPERTY_ROW_LIMIT = 5;

export interface AssetOverviewViewOptions {
  /** 登入的是組織身分（屋主或業者）。不是的話沒有資產，空狀態也不放去處。 */
  canHoldAssets?: boolean;
}

const placeOf = (property: OverviewProperty, unitLabel: string | null) => (unitLabel ? `${property.address} › ${unitLabel}` : property.address);

/** 一件不動產的出租狀況：一個租賃單位寫「出租中」或「空置」，好幾個寫各有幾間；有契約在簽時加「簽署中」。 */
function occupancyOf(property: OverviewProperty): string[] {
  if (property.registration) return ['登錄申請', statusPresentation('registrationStep', property.registration).label];
  const rented = property.units.filter((u) => u.rented).length;
  const vacant = property.units.length - rented;
  const out = property.units.length === 1 ? [rented === 1 ? '出租中' : '空置'] : [...(rented > 0 ? [`出租中 ${rented} 間`] : []), ...(vacant > 0 ? [`空置 ${vacant} 間`] : [])];
  return property.signings.length > 0 ? [...out, '簽署中'] : out;
}

export function assetOverviewView(facts: AssetOverviewFacts, { canHoldAssets = true }: AssetOverviewViewOptions = {}): OverviewTemplateProps {
  const title = NAV_LABEL.overview;
  if (facts.properties.length === 0 && facts.movables === 0) {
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
  const signings = signingsOf(facts);
  const ending = endingLeasesOf(facts);
  // GLOSSARY「合約」：介面標題用「合約」，不用「租約」
  const endingTitle = `${LEASE_ENDING_WINDOW_DAYS} 天內到期的租賃合約`;

  const stats: [OverviewStat, OverviewStat, OverviewStat, OverviewStat] = [
    { label: '出租中', value: counts.rented, unit: '間', href: PROPERTIES_HREF },
    { label: '空置', value: counts.vacant, unit: '間', href: PROPERTIES_HREF },
    // 沒有到期的租約時那一段不出現，所以也不連過去
    { label: endingTitle, value: counts.endingLeases, unit: '份', ...(counts.endingLeases > 0 ? { href: `#${overviewSectionAnchor('ending')}` } : {}) },
    // 修繕紀錄還沒有自己的列表頁，所以這一格沒有連結
    { label: '修繕中', value: counts.openRepairs, unit: '件' },
  ];

  const propertyRows: OverviewRowData[] = [...facts.properties]
    // 成立的物件在前，登錄申請在後；各自依地址
    .sort((a, b) => Number(a.registration !== null) - Number(b.registration !== null) || a.address.localeCompare(b.address, 'zh-Hant'))
    .map((p) => ({ id: p.id, icon: 'property', title: p.address, href: p.href, details: occupancyOf(p) }));

  const sections: OverviewSectionData[] = [
    {
      id: 'todo',
      title: '要處理',
      count: todos.length,
      rows: todos.map(({ property, unitLabel, fact }, i) => ({ id: `${property.id}-${i}`, icon: 'property', title: placeOf(property, unitLabel), href: property.href, fact })),
      emptyText: '沒有要處理的事',
    },
    {
      id: 'signing',
      title: '簽署中',
      count: signings.length,
      rows: signings.map(({ property, signing }, i) => ({
        id: `${property.id}-${i}`,
        icon: 'property',
        title: placeOf(property, signing.unitLabel),
        href: property.href,
        details: [CONTRACT_DOCUMENT_NAMES[signing.contract], `待${signerRoleTitle(signing.turn, signing.contract)}簽`],
        ...(signing.sentDaysAgo === null ? {} : { trailing: signing.sentDaysAgo === 0 ? '今天送簽' : `${signing.sentDaysAgo} 天前送簽` }),
      })),
    },
    {
      id: 'ending',
      title: endingTitle,
      count: ending.length,
      rows: ending.map(({ property, lease }, i) => ({
        id: `${property.id}-${i}`,
        icon: 'property',
        title: placeOf(property, lease.unitLabel),
        href: property.href,
        details: [`${lease.endsOn} 到期`],
        trailing: lease.daysLeft === 0 ? '今天到期' : `剩 ${lease.daysLeft} 天`,
      })),
    },
    {
      id: 'properties',
      title: NAV_LABEL.properties,
      count: propertyRows.length,
      link: { label: '查看全部', href: PROPERTIES_HREF },
      rows: propertyRows,
      rowLimit: PROPERTY_ROW_LIMIT,
    },
    {
      id: 'movables',
      title: '動產',
      // 動產還沒有自己的列表頁，所以這一列沒有連結
      rows: facts.movables > 0 ? [{ id: 'movables', icon: 'movable', title: '使用中', titleIsTerm: true, trailing: `${facts.movables} 件` }] : [],
    },
  ];

  return { title, stats, sections };
}
