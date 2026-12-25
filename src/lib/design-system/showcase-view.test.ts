import { describe, expect, it } from 'vitest';
import { CATALOG } from './catalog';
import { OVERVIEW_HEADING, SHOWCASE_HREF, componentView, overviewTables } from './showcase-view';

// 設計系統展示站（#1132）：總覽與元件頁的資料。版型的畫面由 SingleTemplate.render.test.ts 驗，這裡驗內容與順序。

/** 畫面上看得到的字：不得有程式檔位置與檢查代號（使用者看不懂）。 */
const visibleText = (v: { title: string; sections: readonly { title: string; source?: { text: string }; rows: readonly { label: string; description?: string }[]; gallery?: readonly { title: string; description: string }[] }[] }) =>
  [v.title, ...v.sections.flatMap((s) => [s.title, s.source?.text ?? '', ...s.rows.flatMap((r) => [r.label, r.description ?? '']), ...(s.gallery ?? []).flatMap((g) => [g.title, g.description])])].join('\n');

describe('總覽', () => {
  const [table, ...rest] = overviewTables();

  it('一張表，一列一頁，列出每一個應用組合與原型', () => {
    expect(rest).toEqual([]);
    expect(table.rows.map((r) => [r.values.title, r.href])).toEqual([
      ['外框', `${SHOWCASE_HREF}/compositions/shell`],
      ['資料列表', `${SHOWCASE_HREF}/compositions/list`],
      ['案件列表', `${SHOWCASE_HREF}/prototypes/cases`],
      ['案件詳情', `${SHOWCASE_HREF}/prototypes/cases/case-1`],
      ['屋主看包租案件', `${SHOWCASE_HREF}/prototypes/case-owner-view`],
      ['登錄物件', `${SHOWCASE_HREF}/prototypes/properties/new`],
      ['新增案件', `${SHOWCASE_HREF}/prototypes/cases/new`],
      ['簽名框編輯器', `${SHOWCASE_HREF}/prototypes/signature-editor`],
      ['紙本簽署確認頁', `${SHOWCASE_HREF}/prototypes/paper-confirm`],
    ]);
  });

  it('看不到舊版展示頁的連結（代號、元件頁、三種舊版型）', () => {
    for (const row of table.rows) expect(row.href).not.toMatch(/\/(tokens|components|templates)(\/|$)|theme=linear/);
  });

  it('每一列有種類與說明，種類都能篩選', () => {
    for (const row of table.rows) {
      expect(table.facets[0].options).toContain(row.values.kind);
      expect(row.values.summary).toBeTruthy();
    }
  });

  it('畫面上的字沒有程式檔位置與檢查代號', () => {
    expect(JSON.stringify([OVERVIEW_HEADING, table.rows.map((r) => r.values)])).not.toMatch(/src\/|\.tsx|\bG\d+\b|eslint|\.test\.ts/);
  });
});

describe('元件頁', () => {
  it('段落：說明、使用時機與禁止事項、範例、變體、尺寸、狀態、無障礙；沒有內容的段落不在資料裡', () => {
    const titles = componentView('button')!.sections.map((s) => s.title);
    expect(titles.slice(0, 2)).toEqual(['說明', '使用時機與禁止事項']);
    expect(titles).toEqual(expect.arrayContaining(['範例', '變體', '尺寸', '狀態']));
    expect(titles).not.toContain('屬性');
    expect(titles).not.toContain('相關元件');
  });

  it('標題是中文名稱，麵包屑回到總覽', () => {
    const v = componentView('button')!;
    expect(v.title).toBe('按鈕');
    expect(v.crumb).toEqual({ label: '設計系統', href: SHOWCASE_HREF });
  });

  it('說明段沒有「由自動檢查守住」這行與檔案位置', () => {
    expect(componentView('button')!.sections[0]).not.toHaveProperty('source');
    expect(visibleText(componentView("button")!)).not.toMatch(/由自動檢查守住|src\/|\bG\d+\b/);
  });

  it('元件頁畫面上的字沒有程式檔位置與檢查代號', () => {
    for (const e of CATALOG.filter((x) => x.layer !== 'templates')) expect(visibleText(componentView(e.id)!)).not.toMatch(/src\/|\.tsx|\bG\d+\b|eslint|lucide|ReUI/);
  });

  it('範例四段都讀真的元件範例', () => {
    const parts = componentView('list-row')!.sections.flatMap((s) => (s.specimen ? [s.specimen] : []));
    expect(parts).toEqual(['example', 'variants', 'sizes', 'states'].map((part) => ({ id: 'list-row', part })));
  });

  it('沒有內容的段落不顯示，畫面上沒有「第二批」這類內部流程的字', () => {
    for (const e of CATALOG.filter((x) => x.layer !== 'templates')) {
      const v = componentView(e.id)!;
      for (const s of v.sections) expect(s.specimen !== undefined || s.rows.length > 0, `${e.id} 的 ${s.title} 是空的`).toBe(true);
      expect(visibleText(v), e.id).not.toMatch(/第一批|第二批|轉接元件|匯出|語意|元素|aria-|圖示庫/);
    }
  });

  it('純程式檔（尺寸主題名稱）照樣登記', () => {
    expect(CATALOG.some((e) => e.id === 'theme')).toBe(true);
  });

  it('使用時機與禁止事項：寫了的逐條列出', () => {
    const rows = componentView('button')!.sections.find((s) => s.id === 'usage')!.rows;
    expect(rows.map((r) => r.label)).toContain('換到另一頁用連結，不用按鈕。');
  });

  it('版型與不存在的代號沒有元件頁', () => {
    expect(componentView('list-template')).toBeNull();
    expect(componentView('nope')).toBeNull();
  });
});
