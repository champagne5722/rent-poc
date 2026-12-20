import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import InfoSkeleton from './InfoSkeleton';
import InfoTemplate, { showsRecordPager, type InfoAside, type InfoTemplateProps } from './InfoTemplate';

// 資訊頁版型的結構（#1131，#1128 的 G7、G8、G14、G17、G18 的伺服器端部分）。
// 尺寸、右欄收起與從列表點進後的「第 n／共 m」由渲染後量測驗（e2e/flows/design-system-info.e2e.ts）。

const noop = () => undefined;
const base: InfoTemplateProps = {
  list: { label: '審核台', href: '/desk' },
  title: '共有人同意書核對',
  owner: '王家',
  status: { label: '待核對', tone: 'progress' },
  statusLine: { text: '核對同意書原檔並判定。' },
  aside: {
    facts: [{ label: '類型', value: '共有人同意書' }],
    summary: [{ label: '下一步', value: '核對同意書原檔並判定' }],
  },
  sections: [
    { kind: 'facts', id: 'info', title: '同意書資訊', facts: [{ label: '原檔', value: '在新分頁開啟原檔', href: '/f', external: true }], note: '每次開啟原檔都會留下稽核紀錄。' },
    { kind: 'table', id: 'rows', title: '涵蓋的共有人', caption: '共 1 位', columns: ['列號', '姓名'], rows: [{ key: '1', cells: [{ text: '第 1 列' }, { text: '已對不上', tone: 'error' }] }] },
    {
      kind: 'form',
      id: 'review',
      title: '判定',
      onSubmit: noop,
      fields: [
        { type: 'radio', name: 'verdict', label: '判定', options: [{ value: 'verify', label: '通過核對', disabled: true }, { value: 'reject', label: '退回' }], onChange: noop },
        { type: 'select', name: 'reason', label: '退回原因', placeholder: '請選擇退回原因', options: [{ value: 'a', label: '甲' }], onChange: noop, error: '請選擇退回原因' },
      ],
    },
  ],
  action: { label: '送出判定', form: 'review' },
};
const html = (over: Partial<InfoTemplateProps> = {}) => renderToStaticMarkup(createElement(InfoTemplate, { ...base, ...over }));
const between = (out: string, open: string, close: string) => out.slice(out.indexOf(open), out.indexOf(close, out.indexOf(open)));

describe('資訊頁版型的結構', () => {
  it('寫出 data-template="info" 與主題開關；頁首左邊是麵包屑「列表 › 這一筆」', () => {
    const out = html();
    expect(out).toContain('data-template="info"');
    expect(out).toContain('data-ds="linear"');
    const header = between(out, '<header', '</header>');
    expect(header).toMatch(/<a [^>]*href="\/desk"[^>]*>審核台<\/a>/);
    expect(header).toContain('共有人同意書核對');
  });

  it('麵包屑的「這一筆」可以和頁面標題不同', () => {
    const header = between(html({ crumb: '共有人同意書 VWXYZ0' }), '<header', '</header>');
    expect(header).toContain('共有人同意書 VWXYZ0');
  });

  it('伺服器端沒有「第 n／共 m」：只有從列表打開時才在瀏覽器顯示（G18）', () => {
    expect(html()).not.toContain('換一筆');
  });

  it('內容欄由上而下：標題、屬於誰、進度、狀態文字、內容（G17）', () => {
    const out = html({ progress: { done: 1, total: 3 } });
    // 依序往後找：每一項都要在前一項之後出現
    let at = out.indexOf('data-slot="page-content"');
    for (const text of ['<h1', '王家', '1/3', '核對同意書原檔並判定。', '>同意書資訊<', '>涵蓋的共有人<', '>判定<']) {
      const next = out.indexOf(text, at);
      expect(next, text).toBeGreaterThan(at);
      at = next;
    }
    expect(out.match(/<h1/g)).toHaveLength(1);
  });

  it('提示是一行狀態文字，沒有帶底色的提示框（G17）', () => {
    const out = html({ statusLine: { text: '現在只能退回。', tone: 'warning' } });
    const line = out.match(/<p[^>]*role="(status|alert)"[^>]*>現在只能退回。/)?.[0] ?? '';
    expect(line).not.toBe('');
    expect(line).not.toMatch(/\bbg-/);
    expect(out).not.toContain('data-slot="alert"');
  });

  it('右欄只有屬性與摘要，沒有可填元素與按鈕（G8）；可填欄位都在內容欄', () => {
    const out = html();
    const aside = between(out, 'data-slot="page-aside"', '</aside>');
    expect(aside).toContain('共有人同意書');
    expect(aside).toContain('下一步');
    expect(aside).not.toMatch(/<(input|select|textarea|button)\b|contenteditable|role="(combobox|textbox|radio)"/);
    const content = between(out, 'data-slot="page-content"', 'data-slot="page-aside"');
    expect(content).toMatch(/<select\b/);
    expect(content).toMatch(/role="radio"/);
  });

  it('主要動作只有一個，在頁首右端，送出內容欄的表單（G14、#1128 D10）', () => {
    const out = html();
    const primary = /data-slot="button"[^>]*data-variant="default"|data-variant="default"[^>]*data-slot="button"/g;
    expect(out.match(primary)).toHaveLength(1);
    const header = between(out, '<header', '</header>');
    expect(header).toMatch(/<button[^>]*form="review"[^>]*>送出判定<\/button>|<button[^>]*type="submit"[^>]*form="review"/);
    expect(out).toMatch(/<form[^>]*id="review"/);
  });

  it('欄位錯誤寫在欄位旁，欄位標成無效並連到錯誤文字', () => {
    const out = html();
    expect(out).toContain('請選擇退回原因');
    expect(out).toMatch(/<select[^>]*aria-invalid="true"/);
  });

  it('外部連結在新分頁開啟；停用的選項是停用的', () => {
    const out = html();
    expect(out).toMatch(/<a [^>]*href="\/f"[^>]*target="_blank"/);
    expect(out).toMatch(/role="radio"[^>]*value="verify"[^>]*disabled=""|disabled=""[^>]*value="verify"/);
  });

  it('表格：欄名是欄標題，標成錯誤的格子用文字說明', () => {
    const out = html();
    expect(out).toContain('<caption');
    expect(out).toMatch(/<th[^>]*scope="col"[^>]*>列號<\/th>/);
    expect(out).toContain('已對不上');
  });

  it('notice：只顯示原因，沒有內容、右欄與動作', () => {
    const out = html({ notice: '只有平台營運者能開啟', action: undefined });
    expect(out).toContain('只有平台營運者能開啟');
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out).not.toContain('page-aside');
    expect(out).not.toContain('同意書資訊');
  });

  it('原位的右欄標成 inline，量測能和抽屜裡的那一份分開（抽屜只在打開時掛上）', () => {
    expect(html()).toMatch(/<aside[^>]*data-slot="page-aside"[^>]*data-placement="inline"|<aside[^>]*data-placement="inline"[^>]*data-slot="page-aside"/);
    expect(html()).not.toContain('data-placement="sheet"');
  });

  it('骨架用同一個外框與右欄，右欄標成載入中，沒有連結與可填元素', () => {
    const out = renderToStaticMarkup(createElement(InfoSkeleton, { list: { label: '審核台', href: '/desk' }, title: '共有人同意書核對' }));
    expect(out).toContain('data-template="info"');
    expect(out).toMatch(/<aside[^>]*aria-busy="true"/);
    expect(out).not.toMatch(/<(input|select|textarea)\b/);
  });
});

// G7：右欄的型別只收屬性、清單、摘要，值只收文字。這是型別測試，由 tsc 檢查：
// 下面幾行少了 @ts-expect-error 或多了錯誤，npm run typecheck 都會失敗。
describe('右欄的型別只收唯讀與導覽資料（G7）', () => {
  it('錯的寫法過不了型別檢查', () => {
    const ok: InfoAside = { facts: [{ label: '類型', value: '同意書' }], list: { title: '項目', items: [{ key: 'a', title: '甲', state: 'done' }] }, summary: [{ label: '下一步', value: '判定' }] };
    // @ts-expect-error 右欄不收任意的畫面內容
    const node: InfoAside = { facts: [{ label: '原檔', value: createElement('input') }] };
    // @ts-expect-error 右欄沒有放欄位或按鈕的位置
    const field: InfoAside = { fields: [{ name: 'x' }] };
    // @ts-expect-error 右欄沒有動作
    const action: InfoAside = { action: { label: '送出' } };
    // @ts-expect-error 標題、屬於誰、進度是版型的參數，不能塞進內容（G17）
    const heading: InfoTemplateProps['sections'][number] = { kind: 'title', id: 't', title: '標題' };
    expect([ok, node, field, action, heading]).toHaveLength(5);
  });

  describe('多層的麵包屑（設計系統的版型示範頁，#1132）', () => {
    const header = (out: string) => out.slice(out.indexOf('<header'), out.indexOf('</header>'));
    const crumb = { label: '設計系統', href: '/settings/design-system', trail: [{ label: '版型', href: '/settings/design-system#single-templates' }] };
    it('頁首依序是第一層、中間層、這一頁，前兩層是連結', () => {
      const out = header(html({ breadcrumb: crumb, crumb: '資訊頁' }));
      expect(out).toMatch(/href="\/settings\/design-system"[^>]*>設計系統<[\s\S]*href="\/settings\/design-system#single-templates"[^>]*>版型<[\s\S]*>資訊頁</);
    });
    it('頁面仍有唯一的 h1', () => {
      expect(html({ breadcrumb: crumb, crumb: '資訊頁' }).match(/<h1/g)).toHaveLength(1);
    });
  });

  it('頁首的主要動作是預設尺寸（28px，G9），和單欄、列表一樣', () => {
    const out = html({ action: { label: '核對完成', onClick: () => undefined } });
    const header = out.slice(out.indexOf('<header'), out.indexOf('</header>'));
    expect(header).toMatch(/data-size="default"/);
    expect(header).not.toMatch(/data-size="sm"[^>]*>核對完成/);
  });

  it('內容欄的區塊標題比內文高一級而且加粗（區段標題 15px／600），區塊之間的間距大於區塊內', () => {
    const out = html();
    const heading = /<h2 id="[^"]*-title" class="([^"]*)"/.exec(out)?.[1] ?? '';
    expect(heading).toContain('text-base');
    expect(heading).toContain('font-semibold');
    expect(out).toContain('gap-(--section-gap)');
  });

  it('「第 n／共 m」只在詳情：引導式建立不顯示上一筆、下一筆', () => {
    expect(showsRecordPager('detail')).toBe(true);
    expect(showsRecordPager('guided')).toBe(false);
  });
});
