import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { compositionTheme } from './ds-theme';

// 應用組合的 ReUI 版（#1222）用 shadcn/ui 官方的 sidebar-07當整頁的外框：後台外框（AppShell）讓出位置，不再把官方外框縮小放在裡面。
// 依據：使用者 2026-12-22「既然找了框架就直接用」。應用組合的這兩頁打開就是官方外框；網址明寫 theme=linear 的舊版、展示站的舊版頁與還沒換的後台頁面照舊用後台外框。
const OFFICIAL_SHELL_PATHS = new Set([`${DESIGN_SYSTEM_HREF}/compositions/shell`, `${DESIGN_SYSTEM_HREF}/compositions/list`]);

/**
 * 換成官方外觀的正式頁（#1392、#1394）：只認完全相同的網址，底下的頁不跟著換。不看主題。
 * 路由的動態段寫成 `[id]`，只對網址的一段（不是空的、不含 /）。
 * 加一頁的做法照 docs/agents/ui.md 的「正式頁登記使用官方外框」。
 */
export const OFFICIAL_SHELL_PAGES: readonly string[] = [
  '/cases',
  '/cases/[id]',
  // 設計系統展示站的總覽（ADR-0119 決議 11）：列出現行的示範與原型
  DESIGN_SYSTEM_HREF,
  // 登入後的簡單落點頁與示範站的信件、簡訊紀錄（#1520，ADR-0121 決議 3）：頁面自己畫置中的官方卡片，沒有側欄，後台外框讓出位置
  // 這三頁沒有官方外框的側欄，所以渲染後量測不標 official（e2e/flows/usability.e2e.ts）。示範站的驗證碼頁登入前就看得到，本來就是登入前的畫面（auth-screens.ts）。
  '/home',
  '/demo/mail',
  '/demo/sms',
];

/** 網址是否是登記的這一頁：逐段比，`[id]` 這類動態段對任何一段不是空的網址。 */
function matchesPage(pathname: string, page: string): boolean {
  const want = page.split('/');
  const got = pathname.split('/');
  return want.length === got.length && want.every((segment, i) => (/^\[[^\]]+\]$/.test(segment) ? got[i] !== '' : segment === got[i]));
}

/** 原型只有官方外框的版本，不看主題。 */
const PROTOTYPE_PREFIX = `${DESIGN_SYSTEM_HREF}/prototypes/`;

/** 這一頁是否用官方外框。主題的判斷和頁面相同（compositionTheme）。 */
export function usesOfficialShell(pathname: string, themeParam?: string | string[]): boolean {
  if (pathname.startsWith(PROTOTYPE_PREFIX) || OFFICIAL_SHELL_PAGES.some((page) => matchesPage(pathname, page))) return true;
  return OFFICIAL_SHELL_PATHS.has(pathname) && compositionTheme(themeParam) === 'reui';
}
