import { describe, expect, it } from 'vitest';
import { CATALOG } from './catalog';
import { SHOWCASE_HREF, componentView, overviewView } from './showcase-view';

// 設計系統展示站（#1132）：總覽與元件頁的資料。版型的畫面由 SingleTemplate.render.test.ts 驗，這裡驗內容與順序。

const links = (v: ReturnType<typeof overviewView>) => v.sections.flatMap((s) => s.rows.flatMap((r) => (r.value?.kind === 'link' ? [r.value.href] : [])));

describe('總覽', () => {
  const v = overviewView();

  it('用單欄版型的展示變體，沒有主要動作', () => {
    expect(v.variant).toBe('showcase');
    expect(v.action).toBeUndefined();
  });

  it('區段順序：四層架構、代號、六組基礎元件、組合元件、版型、檢查', () => {
    expect(v.sections.map((s) => s.title)).toEqual(['四層架構', '代號', '表單與輸入', '版面與結構', '導覽', '疊層', '回饋與載入', '顯示', '組合元件', '版型', '檢查']);
  });

  it('每個基礎元件與組合元件都連到自己的元件頁', () => {
    const hrefs = links(v);
    for (const entry of CATALOG.filter((e) => e.layer !== 'templates')) expect(hrefs).toContain(`${SHOWCASE_HREF}/components/${entry.id}`);
  });

  it('三種版型都連到示範頁，代號連到代號頁', () => {
    const hrefs = links(v);
    for (const kind of ['single', 'list', 'info']) expect(hrefs).toContain(`${SHOWCASE_HREF}/templates/${kind}`);
    expect(hrefs).toContain(`${SHOWCASE_HREF}/tokens`);
  });

  it('元件與版型的區段標出檔案位置與守住它的檢查', () => {
    for (const id of ['form', 'patterns', 'templates']) {
      const section = v.sections.find((s) => s.id === id)!;
      expect(section.source?.file).toMatch(/^src\/components\/reui\//);
      expect(section.source?.guards.length).toBeGreaterThan(0);
    }
  });

  it('檢查區段一項一列，寫出 G 編號與說明', () => {
    const rules = v.sections.find((s) => s.id === 'guards')!.rows;
    expect(rules.map((r) => r.label)).toContain('G5');
    expect(rules.find((r) => r.label === 'G5')!.description).toContain('頁面只組合');
  });
});

describe('元件頁', () => {
  it('固定段落：說明、使用時機與禁止事項、範例、變體、尺寸、狀態、屬性、無障礙、相關元件', () => {
    expect(componentView('button')!.sections.map((s) => s.title)).toEqual(['說明', '使用時機與禁止事項', '範例', '變體', '尺寸', '狀態', '屬性', '無障礙', '相關元件']);
  });

  it('標題是中文名稱加程式裡的名稱，麵包屑回到總覽', () => {
    const v = componentView('button')!;
    expect(v.title).toBe('按鈕 Button');
    expect(v.crumb).toEqual({ label: '設計系統', href: SHOWCASE_HREF });
  });

  it('說明段標出檔案與守住它的檢查', () => {
    expect(componentView('button')!.sections[0].source).toEqual({ file: 'src/components/reui/ui/button.tsx', guards: ['G3', 'G11'] });
  });

  it('範例四段都讀真的元件範例', () => {
    const parts = componentView('list-row')!.sections.flatMap((s) => (s.specimen ? [s.specimen] : []));
    expect(parts).toEqual(['example', 'variants', 'sizes', 'states'].map((part) => ({ id: 'list-row', part })));
  });

  it('還沒寫的段落寫「第二批補上」，不留空白', () => {
    const v = componentView('kbd')!;
    expect(v.sections.find((s) => s.id === 'usage')!.rows.map((r) => r.label)).toEqual(['第二批補上']);
    expect(v.sections.find((s) => s.id === 'api')!.rows.map((r) => r.label)).toEqual(['第二批補上']);
    for (const s of v.sections) expect(s.specimen !== undefined || s.rows.length > 0).toBe(true);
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
