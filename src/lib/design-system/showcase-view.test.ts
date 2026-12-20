import { describe, expect, it } from 'vitest';
import { CATALOG } from './catalog';
import { SHOWCASE_HREF, componentView, overviewView } from './showcase-view';

// 設計系統展示站（#1132）：總覽與元件頁的資料。版型的畫面由 SingleTemplate.render.test.ts 驗，這裡驗內容與順序。

const links = (v: ReturnType<typeof overviewView>) =>
  v.sections.flatMap((s) => [...s.rows.flatMap((r) => (r.value?.kind === 'link' ? [r.value.href] : [])), ...(s.gallery ?? []).map((g) => g.href)]);
/** 畫面上看得到的字：不得有程式檔位置與檢查代號（使用者看不懂）。 */
const visibleText = (v: { title: string; sections: readonly { title: string; source?: { text: string }; rows: readonly { label: string; description?: string }[]; gallery?: readonly { title: string; description: string }[] }[] }) =>
  [v.title, ...v.sections.flatMap((s) => [s.title, s.source?.text ?? '', ...s.rows.flatMap((r) => [r.label, r.description ?? '']), ...(s.gallery ?? []).flatMap((g) => [g.title, g.description])])].join('\n');

describe('總覽', () => {
  const v = overviewView();

  it('用單欄版型的展示變體，沒有主要動作', () => {
    expect(v.variant).toBe('showcase');
    expect(v.action).toBeUndefined();
  });

  it('區段順序：四層架構、代號、六組基礎元件、組合元件、版型（示範頁卡片與共用部分）、自動檢查', () => {
    expect(v.sections.map((s) => s.title)).toEqual(['四層架構', '代號', '表單與輸入', '版面與結構', '導覽', '疊層', '回饋與載入', '顯示', '組合元件', '版型', '版型的共用部分', '自動檢查']);
  });

  it('元件是卡片，卡片上是這個元件的真實範例，點卡片進元件頁', () => {
    const form = v.sections.find((s) => s.id === 'form')!;
    expect(form.rows).toEqual([]);
    expect(form.gallery?.find((g) => g.id === 'button')).toEqual({ id: 'button', title: '按鈕', description: '觸發一個動作，例如儲存、送出或取消。', href: `${SHOWCASE_HREF}/components/button`, specimen: 'button' });
    for (const card of v.sections.find((s) => s.id === 'patterns')!.gallery ?? []) expect(card.specimen).toBe(card.id);
  });

  it('畫面上的字沒有程式檔位置與檢查代號', () => {
    const text = visibleText(v);
    expect(text).not.toMatch(/src\/|\.tsx|\bG\d+\b|eslint|\.test\.ts/);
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

  it('元件與版型的區段寫出由哪些自動檢查守住；檔案位置與檢查代號放在滑過提示', () => {
    for (const id of ['form', 'patterns', 'templates']) {
      const section = v.sections.find((s) => s.id === id)!;
      expect(section.source?.text).toMatch(/^由自動檢查守住：/);
      expect(section.source?.detail).toMatch(/^src\/components\/reui\/.* · G\d+/);
    }
  });

  it('自動檢查區段一項一列，用白話寫檢查什麼與什麼時候檢查', () => {
    const rules = v.sections.find((s) => s.id === 'guards')!.rows;
    expect(rules.map((r) => r.label)).toContain('頁面只套用版型，不自己畫');
    expect(rules.find((r) => r.label === '頁面只套用版型，不自己畫')!.description).toBe('每次改程式時自動檢查');
  });
});

describe('元件頁', () => {
  it('固定段落：說明、使用時機與禁止事項、範例、變體、尺寸、狀態、屬性、無障礙、相關元件', () => {
    expect(componentView('button')!.sections.map((s) => s.title)).toEqual(['說明', '使用時機與禁止事項', '範例', '變體', '尺寸', '狀態', '屬性', '無障礙', '相關元件']);
  });

  it('標題是中文名稱，麵包屑回到總覽', () => {
    const v = componentView('button')!;
    expect(v.title).toBe('按鈕');
    expect(v.crumb).toEqual({ label: '設計系統', href: SHOWCASE_HREF });
  });

  it('說明段標出檔案與守住它的檢查', () => {
    expect(componentView('button')!.sections[0].source).toEqual({ text: '由自動檢查守住：元件原樣使用，不改寫、符合無障礙要求', detail: 'src/components/reui/ui/button.tsx · G3、G11' });
  });

  it('元件頁畫面上的字沒有程式檔位置與檢查代號', () => {
    for (const e of CATALOG.filter((x) => x.layer !== 'templates')) expect(visibleText(componentView(e.id)!)).not.toMatch(/src\/|\.tsx|\bG\d+\b|eslint|lucide|ReUI/);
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
