// @vitest-environment node
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaseTabKey } from '@/lib/case-detail-tabs';
import type { CaseDetailView } from '@/lib/case-detail/view';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import CaseDetailNext from './CaseDetailNext';
import { signingLease } from './test-fixtures';

// 新版案件詳情的頂層頁籤骨架（#1046）。頁籤的規則在 lib/case-detail/tabs.test.ts，這裡檢查畫面：
// 沒有內容的頁籤不顯示、預設開哪一個、網址參數、下一步的連結、別的組織的成員看到什麼。

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
// 官方外框讀目前的網址（側欄反白，#1394）
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }), usePathname: () => '/cases/C1', useSearchParams: () => nav.params }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const base = signingLease();
const view = (over: Partial<CaseDetailView> = {}): CaseDetailView => ({ ...base, scope: 'host', ...over });

const pane = (name: string): ReactNode => createElement('p', null, `內容：${name}`);
const ALL_PANES: Partial<Record<Exclude<CaseTabKey, 'overview'>, ReactNode>> = {
  billing: pane('帳務'),
  handover: pane('點交'),
  settlement: pane('結算'),
  events: pane('事件'),
};
const render = (detail: CaseDetailView, panes?: typeof ALL_PANES) => renderToStaticMarkup(createElement(CaseDetailNext, { detail, panes }));
const tabNames = (html: string) => [...html.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map((m) => m[1]);
const selected = (html: string) => /<button[^>]*role="tab"[^>]*aria-selected="true"[^>]*>(.*?)<\/button>/.exec(html)?.[1];

beforeEach(() => {
  nav.params = new URLSearchParams();
});

describe('新版案件詳情的頁籤骨架（#1046）', () => {
  it('還沒有任何頁籤內容時不畫頁籤列，概況的內容直接顯示', () => {
    for (const state of ['draft', 'signing', 'active', 'move_out', 'settling', 'closed'] as const) {
      const html = render(view({ state }));
      expect(html, state).not.toContain('role="tablist"');
      expect(text(html), state).toContain('到簽約的文件項目');
    }
  });

  it('各頁籤有內容時，依案件狀態顯示：結算中五個，生效中沒有結算，草稿只有帳務與事件', () => {
    expect(tabNames(render(view({ state: 'settling' }), ALL_PANES))).toEqual(['概況', '帳務', '點交與修繕', '結算', '事件']);
    expect(tabNames(render(view({ state: 'active' }), ALL_PANES))).toEqual(['概況', '帳務', '點交與修繕', '事件']);
    expect(tabNames(render(view({ state: 'draft' }), ALL_PANES))).toEqual(['概況', '帳務', '事件']);
  });

  it('沒有內容的頁籤不顯示，也不掛載：只傳點交的內容時只多一個頁籤', () => {
    const html = render(view({ state: 'move_out' }), { handover: ALL_PANES.handover });
    expect(tabNames(html)).toEqual(['概況', '點交與修繕']);
    expect(html).not.toContain('內容：帳務');
  });

  it('預設開概況；退租中開點交與修繕；結算中開結算；只畫目前頁籤的內容', () => {
    const active = render(view({ state: 'active' }), ALL_PANES);
    expect(selected(active)).toBe('概況');
    expect(text(active)).toContain('到簽約的文件項目');
    expect(text(active)).not.toContain('內容：');

    const moveOut = render(view({ state: 'move_out' }), ALL_PANES);
    expect(selected(moveOut)).toBe('點交與修繕');
    expect(text(moveOut)).toContain('內容：點交');
    expect(text(moveOut)).not.toContain('到簽約的文件項目');

    const settling = render(view({ state: 'settling' }), ALL_PANES);
    expect(selected(settling)).toBe('結算');
    expect(text(settling)).toContain('內容：結算');
  });

  it('預設的頁籤沒有內容時開概況', () => {
    expect(selected(render(view({ state: 'settling' }), { billing: ALL_PANES.billing }))).toBe('概況');
  });

  it('網址的 tab 參數指定頁籤，無效的參數退回預設頁籤', () => {
    nav.params = new URLSearchParams('tab=billing');
    const html = render(view({ state: 'settling' }), ALL_PANES);
    expect(selected(html)).toBe('帳務');
    expect(text(html)).toContain('內容：帳務');
    nav.params = new URLSearchParams('tab=nope');
    expect(selected(render(view({ state: 'settling' }), ALL_PANES))).toBe('結算');
    // 指到沒有顯示的頁籤，也退回預設頁籤
    nav.params = new URLSearchParams('tab=settlement');
    expect(selected(render(view({ state: 'active' }), ALL_PANES))).toBe('概況');
  });

  it('下一步帶到對應的頁籤：退租中到點交與修繕，結算中到結算，連結用頁籤名稱', () => {
    const moveOut = render(view({ state: 'move_out' }), ALL_PANES);
    expect(moveOut).toMatch(/<a[^>]*href="\?tab=handover"[^>]*>前往「點交與修繕」<\/a>/);
    const settling = render(view({ state: 'settling' }), ALL_PANES);
    expect(settling).toMatch(/<a[^>]*href="\?tab=settlement"[^>]*>前往「結算」<\/a>/);
    // 連結在下一步區塊裡
    const section = settling.slice(settling.indexOf('aria-label="下一步"'));
    expect(section.slice(0, section.indexOf('</section>'))).toContain('href="?tab=settlement"');
  });

  it('目標頁籤沒有內容，或狀態沒有對應的頁籤時，下一步沒有連結', () => {
    expect(render(view({ state: 'move_out' }))).not.toContain('前往「');
    expect(render(view({ state: 'move_out' }), { billing: ALL_PANES.billing })).not.toContain('前往「');
    expect(render(view({ state: 'draft' }), ALL_PANES)).not.toContain('前往「');
    expect(render(view({ state: 'closed' }), ALL_PANES)).not.toContain('前往「');
  });

  it('別的組織的成員只看到概況，不因骨架多看到頁籤與連結', () => {
    const html = render(view({ scope: 'member', state: 'move_out', prerequisites: [], signingItems: [], otherItems: [] }), ALL_PANES);
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain('前往「');
    expect(text(html)).not.toContain('內容：');
  });

  it('委託案件只有概況與事件', () => {
    const html = render(view({ kind: 'management', state: 'active' }), ALL_PANES);
    expect(tabNames(html)).toEqual(['概況', '事件']);
  });

  it('骨架沒有按鈕，也沒有示範專用提示：每個頁籤至多一顆 primary 由放內容的票負責', () => {
    // 改寫（#1394）：官方外框的側欄與頁首有自己的按鈕（收合側欄、使用者選單），只看內容區
    const html = render(view({ state: 'settling' }), ALL_PANES).split('data-scroll-region="workspace"')[1];
    expect(html.match(/<button\b[^>]*>/g)!.every((b) => b.includes('role="tab"') || b.includes('aria-label='))).toBe(true);
    // 示範資料的地址有「（示範）」，那是資料；骨架自己的程式不得有示範專用的提示或分支（#983）
    // 改寫（#1394）：頁籤列改用詳情頁版型（DashboardDetailTemplate）畫，CaseDetailTabs.tsx 已移除；改查畫面資料與正式頁
    // 掃描清單不含 src/components/reui/templates/DashboardDetailTemplate.tsx：它是原型與正式頁共用的版型，展示站的外框由屬性（shell、banner）傳入，
    // 檔裡本來就有示範內容的說明與 <Button>，不屬於案件詳情骨幹自己的程式；骨幹傳給它的資料在下面這幾個檔
    const skeleton = ['src/components/case-detail/CaseDetailNext.tsx', 'src/lib/case-detail/detail-blocks.ts', 'src/lib/case-detail/tabs.ts'].map(readRepoFile).join('\n');
    expect(skeleton).not.toMatch(/示範|demo|模擬/i);
    expect(skeleton).not.toMatch(/<Button\b|from '(antd|@ant-design)/);
  });

  it('頁籤列有名稱，供報讀器辨識', () => {
    expect(render(view({ state: 'settling' }), ALL_PANES)).toMatch(/role="tablist"[^>]*aria-label="案件內容"|aria-label="案件內容"[^>]*role="tablist"/);
  });
});
