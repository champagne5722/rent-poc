import { describe, expect, it } from 'vitest';
import { ROUTE_REGISTRY } from './route-registry.mjs';
import { readRepoFile, stripComments } from './source-scan';

// K1：頁面最外層是共用版型（backoffice-ui 的 references/checklist.md）。
// 守門測試讀原始碼，清單來自路由登記表（route-registry.mjs，#1130）：每個登記的頁面對應它的主元件，
// 主元件必須用到下面其中一個共用版型。多出一個頁面卻沒登記，由 route-registry.guard.test.ts（G6）擋下。
// 限制：測試只保證主元件有用到共用版型，不保證它在最外層；「在最外層」仍要人看。
// 版型是「不適用」的路由（登入、公開連結頁、承租人端、demo、設計頁、重導）沒有主元件，不在檢查內。

/**
 * 共用版型：頁首（PageHeader）加列表、詳情、設定、精靈的外框。表單頁以 PageHeader 開頭。
 * 新框架（shadcn/ui 加 ReUI）的頁面用 WorkspaceFrame（工作區加屬性欄）或 ReuiRoot（自己的列表外框，例如物件列表）當最外層（#832）。
 * 列表用共用的列表工作區 ListWorkspace（#849、#871）。
 * 設計系統的三種版型（#1128）：ListTemplate、InfoTemplate、SingleTemplate。已遷移的頁面用它們，由 G6 檢查登記的是哪一種。
 * DashboardShellTemplate 只給展示站的外框示範頁（#1132），PrototypeTemplate 只給展示站的原型（#1222）。
 * 換成官方外觀的正式頁用原型的同一個版型：列表是 DashboardListTemplate（#1392，docs/agents/ui.md 的「正式頁登記使用官方外框」）。
 */
const SHELLS = ['ListPage', 'DetailPage', 'SettingsPage', 'PageHeader', 'WorkspaceFrame', 'ReuiRoot', 'ListWorkspace', 'ListTemplate', 'InfoTemplate', 'SingleTemplate', 'DashboardShellTemplate', 'PrototypeTemplate', 'DashboardListTemplate', 'DashboardDetailTemplate'] as const;

/** 有主元件、版型不是「不適用」的登記項目。沒有權限與找不到的分支用 NoAccess 等元件，不在這裡檢查。 */
const ADMIN_PAGES = ROUTE_REGISTRY.filter((e) => e.template !== 'n/a' && e.mains.length > 0);

const basename = (path: string) => path.split('/').pop()!.replace(/\.tsx$/, '');

describe('K1 頁面最外層是共用版型', () => {
  it('清單來自登記表，而且有項目', () => {
    expect(ADMIN_PAGES.length).toBeGreaterThan(20);
  });

  it('page.tsx 有匯入它的主元件（登記表沒有過期）', () => {
    for (const { page, mains } of ADMIN_PAGES) {
      const source = readRepoFile(page);
      for (const main of mains) {
        expect(source, `K1：${page} 沒有用到主元件 ${basename(main)}`).toContain(basename(main));
      }
    }
  });

  it('每個主元件用到共用版型之一', () => {
    for (const { mains } of ADMIN_PAGES) {
      for (const main of mains) {
        const source = stripComments(readRepoFile(main));
        const used = SHELLS.filter((shell) => new RegExp(`<${shell}[\\s/<>]`).test(source));
        expect(used.length, `K1 頁面最外層不是共用版型：${main}。改法：用 ${SHELLS.join('、')} 其中之一當最外層，見 backoffice-ui 的「頁面類型」。`).toBeGreaterThan(0);
      }
    }
  });
});
