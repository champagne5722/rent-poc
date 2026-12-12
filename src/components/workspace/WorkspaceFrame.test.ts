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

  it('資訊區的區段順序固定是步驟、檢核、摘要（K34）', () => {
    const html = render();
    const aside = html.slice(html.indexOf('aria-label="進度與摘要"'));
    const order = ['步驟', '送出前檢核', '摘要'].map((label) => aside.indexOf(`>${label}<`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('步驟帶報讀用的狀態，目前步驟標 aria-current，還沒到的步驟不能點', () => {
    const html = render();
    expect(html).toContain('（已完成）');
    expect(html).toContain('（有缺漏）');
    expect(html).toMatch(/aria-current="step"[^>]*>(?:(?!<\/button>).)*簽署區/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*確認送簽/);
  });

  it('檢核顯示還差幾項；之前步驟的缺漏可以點去修正，之後步驟的只顯示', () => {
    const html = render();
    expect(html).toContain('還差 2 項');
    expect(html).toContain('（前往修正）');
    expect(html).toContain('（未通過）');
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*>(?:(?!<\/button>).)*租金/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*簽署位置/);
  });

  it('窄螢幕的按鈕寫出第幾步與還差幾項', () => {
    expect(render()).toContain('第 3／4 步，還差 2 項');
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
});
