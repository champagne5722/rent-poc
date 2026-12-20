import { describe, expect, it } from 'vitest';
import { EMPTY_GUIDED, INFO_DEMO_HREF, LIST_DEMO_HREF, demoDetailView, demoGuidedView, demoListView, demoSingleView } from './demo-views';

// 三種版型的示範頁（#1132）：固定的示範資料。畫面由各版型的渲染測試驗，這裡驗示範內容與動線。

const noop = { onChange: () => undefined, onSubmit: () => undefined };

describe('單欄示範', () => {
  it('設定變體，區段由上而下，每列都有值', () => {
    const v = demoSingleView();
    expect(v.variant).toBe('settings');
    expect(v.sections.map((s) => s.title)).toEqual(['組織資料', '簽約', '通知']);
    for (const s of v.sections) for (const r of s.rows) expect(r.value).toBeDefined();
  });
});

describe('列表示範', () => {
  const v = demoListView();

  it('三個檢視分頁，其中一個沒有資料時寫原因', () => {
    expect(v.views.map((x) => x.label)).toEqual(['全部', '簽署中', '待審核']);
    const empty = v.views.find((x) => x.rows.length === 0)!;
    expect(empty.emptyText).toMatch(/。$/);
  });

  it('點一列進資訊頁示範的詳情；頁首的主要動作進引導式建立', () => {
    for (const row of v.views[0].rows) expect(row.href).toBe(INFO_DEMO_HREF);
    expect(v.action).toEqual({ label: '建立合約', href: `${INFO_DEMO_HREF}?mode=guided` });
  });
});

describe('資訊頁示範：詳情', () => {
  const v = demoDetailView();

  it('麵包屑回到列表示範；標題、屬於誰、狀態是版型的參數', () => {
    expect(v.list).toEqual({ label: '列表', href: LIST_DEMO_HREF });
    expect(v.mode).toBe('detail');
    expect(v.owner).toBeTruthy();
    expect(v.status).toBeDefined();
  });

  it('內容欄有主從：先合約內容，再簽署進度表，最後物件；沒有表單', () => {
    expect(v.sections.map((s) => [s.kind, s.title])).toEqual([
      ['facts', '租約內容'],
      ['table', '簽署進度'],
      ['facts', '物件'],
    ]);
  });

  it('右欄只有屬性、清單、摘要，不重複內容欄寫過的租金', () => {
    expect(Object.keys(v.aside)).toEqual(['facts', 'list']);
    expect(JSON.stringify(v.aside)).not.toContain('25,000');
  });
});

describe('資訊頁示範：引導式建立', () => {
  it('一次一項：右欄是步驟清單，目前這一項標成 current，進度寫出完成幾項', () => {
    const v = demoGuidedView(EMPTY_GUIDED, false, noop);
    expect(v.mode).toBe('guided');
    expect(v.progress).toEqual({ done: 2, total: 4 });
    expect(v.aside.list!.items.map((i) => i.state)).toEqual(['done', 'done', 'current', 'todo']);
    expect(v.action).toEqual({ label: '下一步', form: 'rent-terms' });
  });

  it('還沒送出時不顯示錯誤；送出後空的必填欄位寫出原因', () => {
    const fields = (submitted: boolean) => {
      const form = demoGuidedView(EMPTY_GUIDED, submitted, noop).sections[0];
      return form.kind === 'form' ? form.fields : [];
    };
    expect(fields(false).filter((f) => f.error)).toEqual([]);
    expect(fields(true).filter((f) => f.error).map((f) => f.name)).toEqual(['cycle', 'payDay', 'start']);
  });

  it('必填都填了就沒有錯誤', () => {
    const form = demoGuidedView({ cycle: 'monthly', payDay: '5', start: '2027-01-01', note: '' }, true, noop).sections[0];
    expect(form.kind === 'form' && form.fields.filter((f) => f.error)).toEqual([]);
  });
});

describe('三個示範頁的頁首是「設計系統 › 版型 › 版型名稱」，第一層回到展示站', () => {
  const trail = [{ label: '版型', href: '/settings/design-system#single-templates' }];
  it('單欄', () => {
    const v = demoSingleView();
    expect([v.crumb, v.title]).toEqual([{ label: '設計系統', href: '/settings/design-system', trail }, '單欄']);
  });
  it('列表', () => {
    const v = demoListView();
    expect([v.crumb, v.title]).toEqual([{ label: '設計系統', href: '/settings/design-system', trail }, '列表']);
  });
  it('資訊頁（詳情與引導式建立）', () => {
    for (const v of [demoDetailView(), demoGuidedView(EMPTY_GUIDED, false, noop)]) {
      expect([v.breadcrumb, v.crumb]).toEqual([{ label: '設計系統', href: '/settings/design-system', trail }, '資訊頁']);
    }
  });
});

describe('示範文字用 GLOSSARY.md 的詞', () => {
  it('合約的分類寫「合約類型」，不寫「業務種類」', () => {
    const all = JSON.stringify([demoSingleView(), demoListView(), demoDetailView(), demoGuidedView(EMPTY_GUIDED, false, noop)]);
    expect(all).not.toContain('業務種類');
    expect(all).toContain('合約類型');
  });
});
