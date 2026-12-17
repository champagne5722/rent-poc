// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WorkspaceAsideData } from '@/lib/workspace-aside';
import WorkspaceFrame, { type WorkspaceFrameProps } from './WorkspaceFrame';

// 工作區加資訊區（#784）的標記。E2E 暫停期間（docs/agents/implementing.md），畫面的驗證改用 react-dom/server 輸出標記檢查。
// 焦點移動（K40）要真的點擊才看得到，這裡只檢查工作區是可聚焦的區域。

const aside: WorkspaceAsideData = {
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
      { title: '新增合約', aside, onSelectStep: () => undefined, next: createElement('button', { type: 'button' }, '下一步'), ...props } as WorkspaceFrameProps,
      createElement('p', null, '工作區內容'),
    ),
  );
}

describe('WorkspaceFrame', () => {
  it('不另外產生 main 地標，AppShell 已經有一個', () => {
    expect(render()).not.toContain('<main');
  });

  it('資訊區的順序固定是步驟（含檢核）、摘要（K34）', () => {
    const html = render();
    const aside = html.slice(html.indexOf('aria-label="進度與摘要"'));
    const order = ['>步驟<', '還差 4 項', '>摘要<'].map((label) => aside.indexOf(label));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('步驟卡片：做完與有缺漏的步驟可以點回去，還沒到的不能點；目前步驟標 aria-current', () => {
    const html = render();
    expect(html).toContain('（已完成）');
    expect(html).toContain('（有缺漏）');
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*>(?:(?!<\/button>).)*條款/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*確認送簽/);
    expect(html).toMatch(/aria-current="step"(?:(?!<\/li>).)*簽署區/);
  });

  it('目前步驟展開這一步的檢核：進度、百分比，做完打勾、第一個沒過的待處理、其餘還沒做', () => {
    const html = render();
    const current = html.slice(html.indexOf('aria-current="step"'));
    expect(current).toContain('1／3 項');
    expect(current).toContain('33%');
    expect(current).toMatch(/出租人簽名框(?:(?!<\/li>).)*（已完成）/);
    expect(current).toMatch(/還沒放承租人簽名框(?:(?!<\/li>).)*（待處理）/);
    expect(current).toMatch(/執業人員簽名框(?:(?!<\/li>).)*（還沒做）/);
    // 別的步驟的檢核不放在目前步驟的卡片裡
    expect(current.slice(0, current.indexOf('確認送簽'))).not.toContain('租金');
  });

  it('窄螢幕的按鈕寫出第幾步與還差幾項', () => {
    expect(render()).toContain('第 3／4 步，還差 4 項');
  });

  it('全部通過時改寫成功狀態，顏色用語意色而非 Tailwind 色票', () => {
    const html = render({ aside: { ...aside, checks: aside.checks!.map((check) => ({ ...check, ok: true })) } });
    expect(html).toContain('全部通過');
    expect(html).toContain('text-success');
    expect(html).not.toMatch(/text-(emerald|green)-\d/);
  });

  it('工作區可程式聚焦，名稱是頁面標題', () => {
    expect(render()).toMatch(/<div[^>]*tabindex="-1"[^>]*aria-label="新增合約"/);
  });

  // 窄螢幕（390 寬）頁首一列放不下返回連結、標題、標籤與動作：返回連結自己一列不換行，標題最多兩行，標籤與動作在下一列（#832）
  describe('窄螢幕的頁首', () => {
    const header = (props: Partial<Omit<WorkspaceFrameProps, 'children'>> = {}) => {
      const html = render({ back: createElement('a', { href: '/owner' }, '返回資產總覽'), tag: createElement('span', null, '草稿'), ...props });
      return html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    };

    it('頁首可以換行，高度隨內容增加，桌機仍至少 56px', () => {
      const h = header();
      expect(h).toMatch(/<header[^>]*class="[^"]*\bflex-wrap\b/);
      expect(h).toMatch(/<header[^>]*class="[^"]*\bmin-h-14\b/);
      expect(h).not.toMatch(/<header[^>]*class="[^"]*(?<![-\w])h-14\b/);
    });

    it('返回連結窄螢幕自己一列且不換行', () => {
      const h = header();
      const wrapper = h.match(/<div[^>]*class="([^"]*)"[^>]*><a href="\/owner">返回資產總覽/)?.[1] ?? '';
      expect(wrapper).toContain('max-md:basis-full');
      expect(wrapper).toContain('whitespace-nowrap');
    });

    it('標題窄螢幕獨佔一列、最多兩行；桌機維持一行', () => {
      const h = header();
      expect(h).toMatch(/<h1[^>]*class="[^"]*\bline-clamp-2\b/);
      expect(h).toMatch(/<h1[^>]*class="[^"]*md:line-clamp-1/);
      expect(h).toMatch(/<h1[^>]*class="[^"]*max-md:basis-full/);
    });
  });
});
