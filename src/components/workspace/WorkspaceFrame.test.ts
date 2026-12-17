// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WorkspaceAsideData } from '@/lib/workspace-aside';
import WorkspaceFrame, { type WorkspaceFrameProps } from './WorkspaceFrame';

// 詳情與建立的共用版型（#877，對齊 Linear 的議題頁）的標記。E2E 暫停期間（docs/agents/implementing.md），畫面的驗證用 react-dom/server 輸出標記檢查。
// 捲動、置中與欄寬要看渲染結果，由 e2e/flows/usability.e2e.ts 的 frame: 項目量。

const aside: WorkspaceAsideData = {
  stepsTitle: '送簽前要完成',
  steps: [
    { key: 'basic', title: '基本資料', state: 'done' },
    { key: 'terms', title: '條款', state: 'error' },
    { key: 'signature', title: '簽署區', state: 'current' },
    { key: 'review', title: '確認送簽', state: 'todo' },
  ],
  checks: [
    { key: 'parties', label: '雙方資料', ok: true, target: { step: 0 } },
    { key: 'rent', label: '租金', ok: false, detail: '還沒填租金', target: { step: 1 } },
    { key: 'box-a', label: '出租人簽名框', ok: true, target: { step: 2 } },
    { key: 'box-b', label: '承租人簽名框', ok: false, detail: '還沒放承租人簽名框', target: { step: 2 } },
    { key: 'box-c', label: '執業人員簽名框', ok: false, target: { step: 2 } },
    { key: 'seats', label: '簽署位置', ok: false, target: { step: 3 } },
  ],
  facts: [{ label: '物件', value: '中山路 1 號' }],
};

function render(props: Partial<Omit<WorkspaceFrameProps, 'children'>> = {}) {
  return renderToStaticMarkup(
    createElement(
      WorkspaceFrame,
      // children 由第三個參數傳入；型別要求 children 必填，這裡先斷言
      {
        title: '住宅租賃契約書',
        trail: [{ label: '案件', href: '/cases' }, { label: '大安套房', href: '/cases/C1' }],
        aside,
        onSelectStep: () => undefined,
        actions: createElement('button', { type: 'button' }, '下一步'),
        ...props,
      } as WorkspaceFrameProps,
      createElement('p', null, '工作區內容'),
    ),
  );
}

const asideOf = (html: string) => html.slice(html.indexOf('aria-label="屬性"'));

describe('WorkspaceFrame', () => {
  it('不另外產生 main 地標，AppShell 已經有一個', () => {
    expect(render()).not.toContain('<main');
  });

  it('頁首只有一列：麵包屑由外到內連回列表與上層，最後一段是這一筆的名稱；標題在內文，不在頁首', () => {
    const html = render();
    expect(html.match(/<header/g)).toHaveLength(1);
    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    expect(header).toMatch(/href="\/cases"[^>]*>案件<(?:(?!<\/ol>).)*href="\/cases\/C1"[^>]*>大安套房</);
    expect(header).toMatch(/aria-current="page"[^>]*>住宅租賃契約書</);
    expect(header).not.toContain('<h1');
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it('沒有底部按鈕列；主要動作在屬性欄之前', () => {
    const html = render();
    expect(html).not.toContain('<footer');
    expect(html.indexOf('下一步')).toBeLessThan(html.indexOf('aria-label="屬性"'));
  });

  it('標題下寫屬於誰與進度 n/m；清單在內容之前，第一屏就看得到', () => {
    const html = render({ context: '屬於 租賃案件・大安套房' });
    const order = ['<h1', '屬於 租賃案件・大安套房', '1/4', '送簽前要完成', '工作區內容'].map((text) => html.indexOf(text));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('清單寫出每一項的狀態與還差什麼；還差幾項在 role="status" 區域', () => {
    const html = render();
    expect(html).toMatch(/role="status"[^>]*>還差 4 項/);
    expect(html).toContain('還差 1 項：還沒填租金');
    expect(html).toContain('還差 2 項：還沒放承租人簽名框');
    expect(html).toContain('已完成');
  });

  it('做完與有缺漏的項目可以點回去，還沒到的不能點；目前的項目標 aria-current', () => {
    const html = render();
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*>(?:(?!<\/button>).)*條款/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*確認送簽/);
    expect(html).toMatch(/aria-current="step"(?:(?!<\/li>).)*簽署區/);
  });

  it('沒有清單時不顯示進度', () => {
    const html = render({ aside: { facts: aside.facts } });
    expect(html).not.toContain('送簽前要完成');
    expect(html).not.toMatch(/>\d+\/\d+</);
  });

  it('屬性欄只有標籤加值，沒有按鈕（K34、K35）', () => {
    const attributes = asideOf(render());
    expect(attributes).toContain('>物件<');
    expect(attributes).toContain('中山路 1 號');
    expect(attributes.slice(0, attributes.indexOf('</aside>'))).not.toContain('<button');
  });

  it('錯誤是一行文字，用 role="alert" 念出來，沒有整塊的底色', () => {
    const html = render({ error: '租金必須大於 0' });
    const alert = html.match(/<p[^>]*role="alert"[^>]*>/)?.[0] ?? '';
    expect(alert).not.toBe('');
    expect(alert).not.toMatch(/\bbg-/);
  });

  it('內文欄置中、最寬 760px；契約全文這類內容用 wide 撐開', () => {
    expect(render()).toMatch(/data-workspace-column[^>]*class="[^"]*max-w-\[760px\]/);
    expect(render({ wide: true })).not.toMatch(/data-workspace-column[^>]*class="[^"]*max-w-\[760px\]/);
  });

  it('工作區可程式聚焦，名稱是頁面標題', () => {
    expect(render()).toMatch(/<div[^>]*tabindex="-1"[^>]*aria-label="住宅租賃契約書"/);
  });
});
