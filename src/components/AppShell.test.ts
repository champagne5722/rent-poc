// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AppShell from './AppShell';

// 後台殼層（#249）：側邊選單分每天先看、資產、業務、設定四段，頂端是一行組織名稱（#877）、頂部列沒有「成員」、一級頁面沒有區域名稱。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。身分在 effect 裡才載入，所以伺服端輸出對應「身分還沒載入」；
// 各身分的項目與順序由 src/lib/nav.test.ts 的 adminMenuFor 測試負責。

let pathname = '/contracts';
let search = '';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
}));

const render = (path: string) => {
  pathname = path;
  return renderToStaticMarkup(createElement(AntApp, null, createElement(AppShell, null, createElement('p', null, '頁面內容'))));
};

beforeEach(() => {
  search = '';
  pathname = '/contracts';
});

describe('後台側邊選單', () => {
  it('頂端是一行組織名稱（身分還沒載入時是平台名稱），沒有「建立合約」按鈕', () => {
    const out = render('/contracts');
    expect(out).toContain('租房雲端管理平台');
    expect(out).not.toContain('建立合約');
  });

  it('依序是每天先看（我的待辦、申請、通知）、資產（不動產）、業務（案件、詢問）、設定', () => {
    const out = render('/contracts');
    const order = ['我的待辦', '申請', '通知', '資產', '不動產', '業務', '案件', '詢問', '設定'].map((label) => out.indexOf(`>${label}<`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('側欄用 shadcn 的 Sidebar（Linear 式外框）：群組有標題，選中的項目標 aria-current', () => {
    const out = render('/contracts');
    expect(out).toContain('data-slot="sidebar"');
    expect(out).toMatch(/data-sidebar="group-label"[^>]*>資產</);
    expect(out).toMatch(/aria-current="page"[^>]*>(?:(?!<\/a>).)*案件/);
    // 合約沒有自己的入口，從案件進去（ADR-0113 決議 8）
    expect(out).not.toContain('>合約<');
  });

  it('設定收成一列：不在設定的頁面時是收合的，在設定的頁面時展開', () => {
    expect(render('/contracts')).not.toContain('收款帳戶');
    const inSettings = render('/payment-accounts');
    expect(inSettings).toMatch(/aria-current="page"[^>]*>(?:(?!<\/a>).)*收款帳戶/);
    expect(inSettings.indexOf('收款帳戶')).toBeGreaterThan(inSettings.indexOf('>設定<'));
  });

  it('設定的箭頭直接畫出方向：展開時朝下、收合時朝右，不靠旋轉動畫（#1132：截圖拍到轉到一半的箭頭，看起來像換行符號）', () => {
    const settingsRow = (out: string) => out.slice(out.lastIndexOf('<button', out.indexOf('>設定<')), out.indexOf('</button>', out.indexOf('>設定<')));
    expect(settingsRow(render('/payment-accounts'))).toContain('lucide-chevron-down');
    expect(settingsRow(render('/contracts'))).toContain('lucide-chevron-right');
    expect(settingsRow(render('/payment-accounts'))).not.toContain('rotate-90');
  });

  it('組織代表字用七級字級之一（12px／500），不用 600（#1132 的渲染後量測）', () => {
    const out = render('/contracts');
    const mark = /<span aria-hidden="true" class="([^"]*bg-sidebar-primary[^"]*)"/.exec(out)?.[1] ?? '';
    expect(mark).toContain('text-xs');
    expect(mark).toContain('font-medium');
    expect(mark).not.toContain('font-semibold');
  });

  it('收合側欄的按鈕與側欄邊緣的細條都是中文，沒有元件庫內建的英文（#1222）', () => {
    const out = render('/contracts');
    expect(out).not.toContain('Toggle Sidebar');
    const tag = (slot: string) => new RegExp(`<button[^>]*data-slot="${slot}"[^>]*>`).exec(out)?.[0] ?? '';
    expect(tag('sidebar-trigger')).toContain('aria-label="收合或展開側欄"');
    expect(tag('sidebar-rail')).toContain('aria-label="收合或展開側欄"');
    expect(tag('sidebar-rail')).toContain('title="收合或展開側欄"');
  });

  it('工作區是頁面唯一的 main 地標', () => {
    expect(render('/contracts').match(/<main/g)?.length).toBe(1);
  });

  it('沒有設計，也沒有連到 /design 的連結', () => {
    const out = render('/contracts');
    expect(out).not.toContain('href="/design"');
    expect(out).not.toContain('>設計<');
  });
});

describe('後台頂部列', () => {
  it('右側沒有「成員」按鈕', () => {
    const out = render('/contracts');
    expect(out).not.toContain('href="/settings/members"');
    expect(out).not.toContain('>成員<');
  });

  it('一級頁面沒有麵包屑', () => {
    const out = render('/contracts');
    expect(out).not.toContain('data-slot="breadcrumb"');
  });

  it('二級以下的頁面用麵包屑連回上層的選單', () => {
    const out = render('/contracts/42');
    expect(out).toMatch(/data-slot="breadcrumb-link"[^>]*href="\/cases"[^>]*>案件</);
  });

  it('設計頁仍然能開，沒有麵包屑', () => {
    const out = render('/design');
    expect(out).toContain('頁面內容');
    expect(out).not.toContain('data-slot="breadcrumb"');
  });
});

describe('租屋前台（#763）', () => {
  it('/rent 底下的頁面不套後台殼層，只輸出頁面內容', () => {
    for (const path of ['/rent', '/rent/search', '/rent/listings/01ABC/inquiry']) {
      const out = render(path);
      expect(out).toContain('<p>頁面內容</p>');
      expect(out).not.toContain('租房雲端管理平台');
      expect(out).not.toContain('ant-layout');
    }
  });
});

// 應用組合的 ReUI 版自己就是整頁的官方外框（#1222）：後台外框讓出位置，只輸出頁面內容
describe('應用組合的 ReUI 版', () => {
  const shellOf = (path: string, query: string, cookie?: string) => {
    pathname = path;
    search = query;
    return renderToStaticMarkup(createElement(AntApp, null, createElement(AppShell, { dsThemeCookie: cookie } as Parameters<typeof AppShell>[0], createElement('p', null, '頁面內容'))));
  };

  it('外框與資料列表的 ReUI 版不套後台外框（網址參數或 cookie）', () => {
    for (const out of [shellOf('/settings/design-system/compositions/list', 'theme=reui'), shellOf('/settings/design-system/compositions/shell', '', 'reui')]) {
      expect(out).toContain('頁面內容');
      expect(out).not.toContain('data-slot="sidebar-wrapper"');
    }
  });

  it('讓出外框的頁仍有訊息提示的容器（App.useApp）', () => {
    // 外層的 AntApp 是測試自己包的（antd 的類別名稱結尾是 -app），殼層再包一個
    const hosts = (out: string) => out.match(/class="[^"]*\b[a-z]+-app\b/g)?.length ?? 0;
    expect(hosts(shellOf('/settings/design-system/templates/list', 'theme=reui'))).toBe(2);
    expect(hosts(shellOf('/settings/design-system/compositions/list', 'theme=reui'))).toBe(2);
  });

  it('Linear 版與展示站其他頁照舊套後台外框', () => {
    for (const out of [shellOf('/settings/design-system/compositions/list', 'theme=linear', 'reui'), shellOf('/settings/design-system/templates/list', 'theme=reui')]) {
      expect(out).toContain('data-slot="sidebar-wrapper"');
    }
  });
});
