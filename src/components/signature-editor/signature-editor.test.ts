// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfPageMap } from '@/lib/pdf-layout';
import { evaluateRouting, type SeatView } from '@/lib/signature-routing';
import type { SignatureField } from '@/lib/types';
import SignatureEditor, { SeatSummary, type SignatureEditorProps } from './SignatureEditor';

// 簽名框編輯器（#1536）：獨立的元件，不靠任何一頁。這裡驗畫面與操作的結果；真的拖拉與縮放在 e2e（design-system-prototypes.e2e.ts）。
// 專案沒有 jsdom：用靜態輸出看畫面，用換掉的官方按鈕與 react-rnd 記下收到的 props，再呼叫它們的回呼。

interface ButtonProps { 'aria-label'?: string; onClick?: (event: unknown) => void; children?: unknown }
interface RndProps { disableDragging: boolean; enableResizing: boolean; onDragStop: (e: unknown, d: { x: number; y: number }) => void; onResizeStop: (e: unknown, dir: unknown, ref: { offsetWidth: number; offsetHeight: number }, delta: unknown, pos: { x: number; y: number }) => void }
const drawn = vi.hoisted(() => ({ buttons: [] as unknown[], boxes: [] as unknown[] }));
const buttons = () => drawn.buttons as ButtonProps[];
const boxes = () => drawn.boxes as RndProps[];
vi.mock('@/components/reui/official/ui/button', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/reui/official/ui/button')>();
  return {
    ...actual,
    Button: (props: Parameters<typeof actual.Button>[0]) => {
      drawn.buttons.push(props);
      return actual.Button(props);
    },
  };
});
// 刪除後的結果文字由 hook 的 state 決定，靜態輸出看不到；要驗「可編輯與否」的顯示規則時，由測試給定結果文字
const removal = vi.hoisted(() => ({ forced: null as string | null }));
vi.mock('./ResultNotice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ResultNotice')>();
  return {
    ...actual,
    useRemovalNotice: () => (removal.forced === null ? actual.useRemovalNotice() : { noticeRef: { current: null }, notice: removal.forced, removeWithNotice: (_name: string, remove: () => void) => remove(), clearNotice: () => undefined }),
  };
});
vi.mock('react-rnd', () => ({
  Rnd: (props: { children?: unknown }) => {
    drawn.boxes.push(props);
    return createElement('div', { 'data-box': '' }, props.children as never);
  },
}));

// PDF 的讀取要瀏覽器，換成測試給的狀態
interface PdfState { pages: { index: number; dataUrl: string; cssWidth: number; cssHeight: number }[] | null; pageMap: PdfPageMap | null; current: boolean; error: string | null; reloading: boolean; reload: () => void }
const reload = vi.hoisted(() => vi.fn());
const pdf = vi.hoisted(() => ({ state: null as unknown }));
vi.mock('./use-pdf-pages', () => ({ usePdfPages: () => pdf.state }));

const WIDTH = 680;
const HEIGHT = 962;
const loaded = (pageCount: number, over: Partial<PdfState> = {}): PdfState => ({
  pages: Array.from({ length: pageCount }, (_, index) => ({ index, dataUrl: 'data:image/png;base64,AA==', cssWidth: WIDTH, cssHeight: HEIGHT })),
  pageMap: { pageCount, signaturePage: pageCount - 1, statusAnnexPage: null },
  current: true,
  error: null,
  reloading: false,
  reload,
  ...over,
});

const routed = evaluateRouting({ caseKind: 'lease', businessType: 'self_managed', brokerMediated: false }, 'lease');
if (!routed.ok) throw new Error('分流條件有誤');
const SEATS: readonly SeatView[] = routed.seats;
const box = (over: Partial<SignatureField> = {}): SignatureField => ({ id: 'a', signer: 'party_a', slot: 'lease.self_managed.party_a', page: 0, x: 0.1, y: 0.2, w: 0.3, h: 0.05, ...over });
const tenantBox = (over: Partial<SignatureField> = {}) => box({ id: 'b', signer: 'party_b', slot: 'lease.self_managed.party_b', y: 0.5, ...over });

const onChange = vi.fn<(next: SignatureField[]) => void>();
function render(over: Partial<SignatureEditorProps> = {}) {
  drawn.buttons = [];
  drawn.boxes = [];
  const html = renderToStaticMarkup(createElement(SignatureEditor, { source: '/sample.pdf', fields: [], seats: SEATS, contractType: 'lease', method: 'online', readOnly: false, onChange, ...over }));
  return { html, text: html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|') };
}
const button = (label: string | RegExp) => {
  const found = buttons().filter((b) => (typeof label === 'string' ? b['aria-label'] === label : label.test(b['aria-label'] ?? '')));
  expect(found, `按鈕「${label}」`).toHaveLength(1);
  return found[0];
};
const press = (label: string | RegExp) => button(label).onClick?.({ stopPropagation: () => undefined });
const changed = () => onChange.mock.lastCall![0];

beforeEach(() => {
  onChange.mockReset();
  reload.mockReset();
  pdf.state = loaded(3);
});

describe('每位簽署人的簽名框數', () => {
  const summary = (fields: SignatureField[], pages: PdfPageMap | null = null, seats = SEATS) =>
    renderToStaticMarkup(createElement(SeatSummary, { seats, fields, pages })).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

  it('照簽署順序逐位列出數量，沒有的寫還沒有簽名框', () => {
    expect(summary([box(), box({ id: 'a2', page: 1 })])).toBe('|承租人|還沒有簽名框|出租人|2 個簽名框|');
  });

  it('現況確認附件頁缺簽名框的席位另外標出', () => {
    const seats = SEATS.map((seat): SeatView => (seat.role === 'party_b' ? { ...seat, requiresStatusAnnex: true } : seat));
    const pages = { pageCount: 3, signaturePage: 1, statusAnnexPage: 2 };
    expect(summary([box(), tenantBox()], pages, seats)).toBe('|承租人|1 個簽名框|現況確認附件頁還沒有|出租人|1 個簽名框|');
    expect(summary([box(), tenantBox({ page: 2 })], pages, seats)).not.toContain('現況確認附件頁還沒有');
  });
});

describe('簽署人清單的列間分隔線', () => {
  it('用每一列自己的上邊框（第一列除外）；divide- 會被邊框重設蓋掉，不用', () => {
    const html = renderToStaticMarkup(createElement(SeatSummary, { seats: SEATS, fields: [], pages: null }));
    expect(html).not.toContain('divide-');
    const rows = html.match(/<li class="[^"]*"/g) ?? [];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatch(/\bborder-t\b.*\bfirst:border-t-0\b/);
  });
});

describe('放簽名框', () => {
  it('每一頁都能替每位簽署人新增；新的框帶席位，落在那一頁內', () => {
    render();
    expect(buttons().map((b) => b['aria-label'])).toEqual([1, 2, 3].flatMap((n) => [`新增出租人簽名框（第 ${n} 頁）`, `新增承租人簽名框（第 ${n} 頁）`]));
    press('新增承租人簽名框（第 2 頁）');
    expect(changed()).toEqual([expect.objectContaining({ signer: 'party_b', slot: 'lease.self_managed.party_b', page: 1 })]);
    const [{ x, y, w, h }] = changed();
    expect(x >= 0 && y >= 0 && x + w <= 1 && y + h <= 1).toBe(true);
  });

  it('連續按兩次新增，兩個框都在，而且沒有疊在同一個位置', () => {
    render();
    press('新增出租人簽名框（第 1 頁）');
    press('新增出租人簽名框（第 1 頁）');
    const [first, second] = changed();
    expect(changed()).toHaveLength(2);
    expect(first.id).not.toBe(second.id);
    expect([second.x, second.y]).not.toEqual([first.x, first.y]);
  });

  it('按鈕微調：右移、加寬各一步；其他框不動', () => {
    render({ fields: [tenantBox({ page: 1 }), box()] });
    press('出租人簽名框右移');
    expect(changed()[0]).toEqual(tenantBox({ page: 1 }));
    expect(changed()[1].x).toBeGreaterThan(0.1);
    press('出租人簽名框加寬');
    expect(changed()[1].w).toBeGreaterThan(0.3);
  });

  it('拖曳與縮放：換算成頁面比例，拖到頁外時夾回頁內', () => {
    render({ fields: [box()] });
    boxes()[0].onDragStop({}, { x: WIDTH * 2, y: HEIGHT * 0.4 });
    expect(changed()[0].x + changed()[0].w).toBeCloseTo(1);
    boxes()[0].onResizeStop({}, 'right', { offsetWidth: WIDTH * 0.5, offsetHeight: HEIGHT * 0.1 }, {}, { x: WIDTH * 0.1, y: HEIGHT * 0.2 });
    expect(changed()[0]).toMatchObject({ w: 0.5, h: 0.1 });
  });

  it('刪除一個框，其他的留著', () => {
    render({ fields: [box(), tenantBox()] });
    press('刪除承租人簽名框');
    expect(changed()).toEqual([box()]);
  });

  it('兩位簽署人的框重疊時有提示', () => {
    expect(render({ fields: [box(), tenantBox({ y: 0.2 })] }).html).toMatch(/data-slot="alert"[^>]*role="alert"[^>]*><div data-slot="alert-title"[^>]*>[^<]*重疊/);
    expect(render({ fields: [box(), tenantBox()] }).html).not.toContain('重疊');
  });
});

describe('不能放簽名框的狀態', () => {
  it('唯讀：框照畫，不能拖、不能縮放，沒有任何按鈕', () => {
    const { text } = render({ readOnly: true, fields: [box()] });
    expect(boxes()).toEqual([expect.objectContaining({ disableDragging: true, enableResizing: false })]);
    expect(text).toContain('出租人簽名');
    expect(buttons()).toEqual([]);
  });

  it('還沒選簽署方式：只看預覽，不畫框也沒有按鈕，資料不動', () => {
    const { html } = render({ method: null, fields: [box()] });
    expect(html).toContain('alt="合約第 3 頁"');
    expect(boxes()).toEqual([]);
    expect(buttons()).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('紙本：不能放框', () => {
    render({ method: 'paper', fields: [] });
    expect(buttons()).toEqual([]);
  });
});

describe('讀取 PDF', () => {
  const failedRead = (over: Partial<PdfState> = {}): PdfState => ({ pages: null, pageMap: null, current: false, error: 'Failed to fetch http://localhost:3000/api/x.pdf', reloading: false, reload, ...over });
  const pressReload = () => {
    const found = buttons().filter((b) => b.children === '重新讀取' || b.children === '重新讀取中…');
    expect(found, '重新讀取按鈕').toHaveLength(1);
    found[0].onClick?.({});
  };

  it('讀取中有進度標示，不用 live region 播報', () => {
    pdf.state = { pages: null, pageMap: null, current: false, error: null, reloading: false, reload };
    const loading = render().html;
    expect(loading).toMatch(/role="progressbar"[^>]*aria-label="載入合約 PDF"/);
    expect(loading).not.toContain('aria-label="Loading"');
  });

  it('讀不到時只有中文說明與重新讀取，沒有英文原文與網址', () => {
    pdf.state = failedRead();
    const { html, text } = render();
    expect(html).toMatch(/data-slot="alert"[^>]*role="alert"/);
    expect(text).toContain('合約預覽讀不到');
    expect(text).toContain('重新讀取');
    expect(html).not.toMatch(/Failed|fetch|http|localhost|\.pdf/i);
  });

  it('按重新讀取只重讀合約：編輯器沒有換掉，還沒存的簽名框仍在清單裡', () => {
    pdf.state = failedRead();
    expect(render({ fields: [box({ id: 'unsaved' })] }).text).toContain('合約預覽讀不到');
    pressReload();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('只有可以編輯時才說簽名框都還在；唯讀與只看預覽不寫', () => {
    pdf.state = failedRead();
    expect(render().text).toContain('簽名框都還在');
    expect(render({ readOnly: true }).text).not.toContain('簽名框');
    expect(render({ method: null }).text).not.toContain('簽名框');
    expect(render({ method: 'paper' }).text).not.toContain('簽名框');
    expect(render({ readOnly: true }).text).toContain('重新讀取');
  });

  it('重新讀取中：說明留著，按鈕改寫重新讀取中並且不再觸發', () => {
    pdf.state = failedRead({ reloading: true });
    const { text } = render();
    expect(text).toContain('合約預覽讀不到');
    expect(text).toContain('重新讀取中…');
    pressReload();
    expect(reload).not.toHaveBeenCalled();
  });

  it('重新讀取時留著舊的預覽，說明正在更新；更新失敗時說明沒有更新、可重新讀取，不寫原文', () => {
    pdf.state = loaded(2, { current: false });
    expect(render().text).toContain('預覽更新中…');
    pdf.state = loaded(2, { current: false, error: 'Failed to fetch http://x/y.pdf' });
    const { html, text } = render();
    expect(text).toContain('預覽沒有更新');
    expect(html).not.toMatch(/Failed|http/i);
    pressReload();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('刪除合約頁面上的簽名框', () => {
  afterEach(() => {
    removal.forced = null;
  });

  it('「已刪除…」只在可以編輯時顯示；改成紙本、還沒選簽署方式或唯讀之後不顯示', () => {
    removal.forced = '已刪除出租人簽名框';
    expect(render({ fields: [box()] }).text).toContain('已刪除出租人簽名框');
    for (const over of [{ method: 'paper' as const }, { method: null }, { readOnly: true }]) expect(render({ ...over, fields: [box()] }).text).not.toContain('已刪除');
  });

  // 焦點落在同一頁的結果文字、讀出「已刪除…」，要真的瀏覽器才量得到，在 e2e（design-system-prototypes.e2e.ts）
  it('刪掉那一個，其他的留著', () => {
    render({ fields: [box(), tenantBox()] });
    press('刪除承租人簽名框');
    expect(changed()).toEqual([box()]);
  });
});

describe('不會被接受的簽名框', () => {
  const offPage = tenantBox({ id: 'gone', page: 7 });
  const orphan = box({ id: 'orphan', signer: 'practitioner', slot: undefined, page: 1 });

  it('列出第幾頁、哪一位簽署人與原因；沒有問題的框不列', () => {
    const { text } = render({ fields: [box(), offPage, orphan] });
    expect(text).toContain('2 個簽名框要刪除才能送簽');
    expect(text).toContain('承租人的簽名框在第 8 頁，合約只有 3 頁');
    expect(text).toContain('第 2 頁執業人員的簽名框不是這份合約的簽署席位');
    expect(render({ fields: [box()] }).text).not.toContain('要刪除才能送簽');
  });

  it('按下才刪除，只刪那一個', () => {
    render({ fields: [box(), offPage, orphan] });
    expect(onChange).not.toHaveBeenCalled();
    press('刪除第 8 頁承租人的簽名框');
    expect(changed()).toEqual([box(), orphan]);
    press('刪除第 2 頁執業人員的簽名框');
    expect(changed()).toEqual([box()]);
  });

  it('同一頁、同一位簽署人有兩個以上時，刪除按鈕的名稱加序號，每顆不同；只有一個時不加', () => {
    const offPage2 = tenantBox({ id: 'gone2', page: 7, y: 0.7 });
    render({ fields: [offPage, orphan, offPage2] });
    expect(buttons().map((b) => b['aria-label']).filter((label) => label?.startsWith('刪除第'))).toEqual(['刪除第 8 頁承租人的簽名框（1）', '刪除第 2 頁執業人員的簽名框', '刪除第 8 頁承租人的簽名框（2）']);
    press('刪除第 8 頁承租人的簽名框（2）');
    expect(changed()).toEqual([offPage, orphan]);
  });

  it.each([
    ['還沒讀完', { pages: null, pageMap: null, current: false, error: null, reloading: false, reload }],
    ['讀取失敗', { pages: null, pageMap: null, current: false, error: '連線中斷', reloading: false, reload }],
    ['重新讀取中（舊的頁數不能用）', loaded(3, { current: false })],
    ['重新讀取失敗', loaded(3, { current: false, error: '連線中斷' })],
  ])('PDF %s：頁數未知，不判定不在任何頁上；席位的問題照列', (_label, state) => {
    pdf.state = state;
    const { text } = render({ fields: [offPage, orphan] });
    expect(text).not.toContain('第 8 頁');
    expect(text).toContain('第 2 頁執業人員的簽名框不是這份合約的簽署席位');
  });

  it('分流條件算不出席位時不列席位的問題；唯讀、紙本與還沒選簽署方式時不列', () => {
    expect(render({ seats: null, fields: [orphan] }).text).not.toContain('要刪除才能送簽');
    for (const over of [{ readOnly: true }, { method: 'paper' as const }, { method: null }]) {
      expect(render({ ...over, fields: [offPage, orphan] }).text).not.toContain('要刪除才能送簽');
    }
  });
});

describe('不靠要刪除的東西（ADR-0121 決議 3）', () => {
  const ROOT = process.cwd();
  const ENTRY = 'src/components/signature-editor/SignatureEditor.tsx';
  const ALLOWED_COMPONENTS = ['src/components/signature-editor/', 'src/components/reui/official/ui/'];
  const specifiers = (source: string) => [...source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+|require\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);

  /** 專案裡的檔回相對路徑，套件回 null。 */
  function resolve(from: string, specifier: string): string | null {
    const base = specifier.startsWith('@/') ? path.join('src', specifier.slice(2)) : specifier.startsWith('.') ? path.join(path.dirname(from), specifier) : null;
    if (base === null) return null;
    const file = ['', '.ts', '.tsx', '.mjs', '/index.ts', '/index.tsx'].map((ext) => base + ext).find((p) => /\.\w+$/.test(p) && existsSync(path.join(ROOT, p)));
    if (!file) throw new Error(`${from} 匯入的 ${specifier} 找不到檔案`);
    return file;
  }

  /** 從入口沿匯入走完，回報不該出現的匯入。 */
  function problems(entry: string, read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')) {
    const seen = new Set<string>();
    const bad: string[] = [];
    const queue = [entry];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of /\.(css|json)$/.test(file) ? [] : specifiers(read(file))) {
        const target = resolve(file, specifier);
        const allowed = target === null ? !/^(antd|@ant-design)(\/|$)/.test(specifier) : !/\.css$/.test(target) && (target.startsWith('src/lib/') || ALLOWED_COMPONENTS.some((dir) => target.startsWith(dir)));
        if (!allowed) bad.push(`${file} 匯入 ${specifier}`);
        else if (target) queue.push(target);
      }
    }
    return { seen, bad };
  }

  it('編輯器與它匯入的每一個檔，只用官方元件、規則層與自己資料夾的檔', () => {
    const { seen, bad } = problems(ENTRY);
    expect(bad, '簽名框編輯器必須在舊後台頁刪除之後還能用：改用官方元件（src/components/reui/official/ui/）或 src/lib 的規則').toEqual([]);
    // 確認真的走到官方元件與規則層，不是只看入口
    expect([...seen]).toEqual(expect.arrayContaining(['src/components/reui/official/ui/button.tsx', 'src/components/reui/official/ui/spinner.tsx', 'src/lib/signature-layout.ts', 'src/lib/signature-fields-check.ts']));
  });

  it.each(["import { Modal } from 'antd';", "import X from '@ant-design/icons';", "import { Button } from '@/components/reui/ui/button';", "import '@/components/reui/theme-linear.css';", "import Form from '@/components/contract-draft/ContractDraftForm';", "const x = import('../contract-draft/DraftFields');"])('自我檢查：加回「%s」抓得到', (line) => {
    const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8') + (file === ENTRY ? `\n${line}` : '');
    expect(problems(ENTRY, read).bad).toHaveLength(1);
  });
});
