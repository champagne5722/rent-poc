import { OWNER_ROOT_HREF, type NavRegistration } from './shared';
import { NAV_LABEL } from './labels';

// 屋主端選單的第一項是資產總覽，不放「建立合約」（P0-09 不允許屋主替代管案件擬約）。
// 物件、案件、申請、通知的入口登記在各自的模組檔（MIL-268），所以這個模組要排在 NAV_MODULES 的最前面，資產總覽才會在第一個。
// 後台側邊選單對屋主身分多一個回到資產總覽的入口（MIL-268）。屋主端的頁面與後台頁面各有殼層，兩邊要能互相連回。
export const ownerOverviewNav = {
  owner: [{ key: 'overview', label: NAV_LABEL.overview, href: OWNER_ROOT_HREF }],
  identity: [{ key: 'owner-overview', label: NAV_LABEL.overview, href: OWNER_ROOT_HREF, identity: 'owner' }],
} as const satisfies NavRegistration;
