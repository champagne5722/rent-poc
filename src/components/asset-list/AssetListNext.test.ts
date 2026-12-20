// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AssetListRow, PropertyAssetRow } from '@/lib/asset-list/row';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import { DEMO_ASSET_ACCOUNTS, demoAssetRows } from '@/lib/demo-seed/mock-data/asset-list-rows';
import { NAV_LABEL } from '@/lib/nav/labels';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import AssetListNext, { assetListConfig } from './AssetListNext';
import AssetListPeek from './AssetListPeek';

// 新版資產列表的畫面（#873）。看得到哪些資產在 asset-list-rows.test.ts，這裡檢查畫面有沒有把它們寫出來。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const TODAY = '2026-12-17';
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const rowsOf = (email: AccountEmail) => demoAssetRows(email, TODAY);
const html = (email: AccountEmail) => renderToStaticMarkup(createElement(AssetListNext, { rows: rowsOf(email) }));
const page = (email: AccountEmail) => text(html(email));
const peek = (row: AssetListRow) => text(renderToStaticMarkup(createElement(AssetListPeek, { row })));
const property = (email: AccountEmail, id: string) => rowsOf(email).find((r) => r.id === id) as PropertyAssetRow;

describe('新版資產列表', () => {
  it('標題是選單名稱，頁首沒有示範資料標示（#981）；檢視分頁是不動產、動產、服務，預設不動產', () => {
    const t = page('lin@example.com');
    // 頁首標題和選單名稱相同（NAV_LABEL.properties）
    expect(html('lin@example.com')).toMatch(new RegExp(`<h1[^>]*>${NAV_LABEL.properties}</h1>`));
    expect(t).not.toContain('示範資料');
    expect(t).not.toContain('示範帳號');
    const at = ['不動產', '動產', '服務'].map((label) => t.indexOf(`|${label}|`));
    expect(at.every((i) => i > -1)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html('lin@example.com')).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*>不動產/);
  });

  it('分頁的筆數：服務不計入動產；動產預設只算使用中', () => {
    const t = page('lin@example.com');
    expect(t).toMatch(/\|不動產\|\|?\s*\|?3\|/);
    expect(t).toMatch(/\|動產\|+7\|/);
    expect(t).toMatch(/\|服務\|+2\|/);
  });

  it('不動產預設依健康度分組：有風險、需要注意、正常', () => {
    const t = page('lin@example.com');
    const at = ['有風險', '需要注意'].map((label) => t.indexOf(`|${label}|`));
    expect(at.every((i) => i > -1)).toBe(true);
    expect(at[0]).toBeLessThan(at[1]!);
    expect(t).toContain('羅斯福路三段（示範）11 號 8 樓');
  });

  it('每一列看得到流動狀況、目前的流動、狀況、內容與持有', () => {
    const t = page('chen.ming@example.com');
    expect(t).toMatch(/\|出租中 \|1\|+・\|+招租中 \|3\|/);
    expect(t).toContain('|租賃案件 4 件（草稿、簽署中、生效中、結算中）・委託管理案件（生效中）・委託租賃案件（生效中）|');
    expect(t).toContain('|4 個租賃單位・分租 32 坪|');
    expect(t).toContain('|公同共有（繼承）|');
    expect(t).toContain('|分別共有|');
  });

  it('審核中的登錄申請在不動產分頁，標尚未成立，沒有動作選單', () => {
    const h = html('huang@example.com');
    expect(text(h)).toContain('辛亥路三段');
    expect(text(h)).toContain('|尚未成立|');
    expect(h).toContain('aria-label="發起流動：臺北市文山區木柵路一段（示範）77 號 3 樓"');
    expect(h).not.toContain('發起流動：臺北市大安區辛亥路三段');
  });

  it('每一列的動作都在「發起流動」選單裡，沒有直接顯示的按鈕', () => {
    const h = html('lin@example.com');
    expect(h).toContain('aria-label="發起流動：臺北市大安區和平東路二段（示範）18 號 5 樓"');
    expect(h).not.toContain('aria-label="新增租賃案件：');
  });

  it('列的文字不出現示範資料的內部代號', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) expect(page(a.email)).not.toMatch(/\b(?:RE-\d{2}|RA-\d{2}|MV-\d{2}|[LMPSR]-\d{2}[a-z]?)\b/);
  });

  it('篩選欄位有流動狀況；元件不自己判斷流動與健康度', () => {
    const src = readRepoFile('src/components/asset-list/AssetListNext.tsx');
    expect(src).toContain("label: '流動狀況'");
    const all = src + readRepoFile('src/components/asset-list/AssetListPeek.tsx');
    expect(all).not.toMatch(/deriveFlowStatus|deriveOwnerUnitView|propertyHealth|availableFlowActions/);
  });
});

describe('流動狀況的數字可以點（#873 補充需求、#1111）', () => {
  const rowHtml = (email: AccountEmail) => html(email);

  it('每個狀況的數字是按鈕，名稱寫明哪一列、哪個狀況', () => {
    const h = rowHtml('chen.ming@example.com');
    const re03 = property('chen.ming@example.com', 'RE-03');
    expect(h).toContain(`aria-label="出租中 1，只看這個狀況的租賃單位：${re03.title}"`);
    expect(h).toContain(`aria-label="招租中 3，只看這個狀況的租賃單位：${re03.title}"`);
    // 沒有的狀況不給按鈕
    expect(h).not.toContain(`aria-label="閒置 0，只看這個狀況的租賃單位：${re03.title}"`);
  });

  it('按鈕不放在按鈕裡面：整列的點擊區是蓋在底下的另一顆按鈕', () => {
    const h = rowHtml('chen.ming@example.com');
    expect(h).not.toMatch(/<button\b(?:(?!<\/button>)[\s\S])*<button\b/);
    expect(h).toMatch(/data-list-row[^>]*><button type="button" class="absolute inset-0/);
  });

  it('設定裡這欄標明有互動；按鈕的點擊把狀況交給摘要', () => {
    const c = assetListConfig(rowsOf('chen.ming@example.com'), () => undefined);
    const col = c.columns.find((x) => x.id === 'flow')!;
    expect(col.interactive).toBe(true);
    const opened: (string | undefined)[] = [];
    const cell = col.render(property('chen.ming@example.com', 'RE-03'), { openPeek: (hint) => opened.push(hint) }) as { props: { children: unknown } };
    const buttons: { props: { onClick: () => void } }[] = [];
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (n && typeof n === 'object' && 'props' in n) {
        const el = n as { type: unknown; props: { onClick?: () => void; children?: unknown } };
        if (typeof el.props.onClick === 'function') buttons.push(el as { props: { onClick: () => void } });
        walk(el.props.children);
      }
    };
    walk(cell);
    expect(buttons).toHaveLength(2);
    buttons.forEach((b) => b.props.onClick());
    expect(opened).toEqual(['renting', 'letting']);
  });

  it('三種狀況都有時，按鈕可換行，不被截斷，欄寬容得下三顆（#1158）', () => {
    const c = assetListConfig(rowsOf('chen.ming@example.com'), () => undefined);
    const col = c.columns.find((x) => x.id === 'flow')!;
    expect(col.widthClass).toBe('w-60');
    const cell = col.render(property('chen.ming@example.com', 'RE-03'), { openPeek: () => undefined }) as { props: { className: string } };
    expect(cell.props.className).toContain('flex-wrap');
    expect(cell.props.className).not.toContain('truncate');
  });

  it('登錄申請與動產沒有這一欄的內容', () => {
    const c = assetListConfig(rowsOf('huang@example.com'), () => undefined);
    const col = c.columns.find((x) => x.id === 'flow')!;
    const unestablished = rowsOf('huang@example.com').find((r) => r.view === 'property' && !r.established)!;
    expect(col.render(unestablished, { openPeek: () => undefined })).toBeNull();
  });
});

describe('物件的摘要', () => {
  it('摘要帶入「招租中」時，只留招租中的租賃單位，按鈕是按下的', () => {
    const row = property('chen.ming@example.com', 'RE-03');
    const h = renderToStaticMarkup(createElement(AssetListPeek, { row, initialFlow: 'letting' }));
    expect(h).toMatch(/<button[^>]*aria-pressed="true"[^>]*>招租中 <span[^>]*>3<\/span>/);
    expect(h).toMatch(/<button[^>]*aria-pressed="false"[^>]*>出租中 <span/);
    const unitCount = (h.match(/<li class="space-y-2 border-b/g) ?? []).length;
    expect(unitCount).toBe(3);
  });

  it('依序是基本資料、持有、健康度、租賃單位', () => {
    const t = peek(property('chen.ming@example.com', 'RE-04'));
    const at = ['基本資料', '持有', '健康度', '租賃單位'].map((h) => t.indexOf(`|${h}|`));
    expect(at.every((i) => i > -1)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(t).toContain('依據');
    expect(t).toContain('繼承');
    expect(t).toContain('確認當事人卡住超過 7 天');
  });

  it('租賃單位段首的狀況數字是按鈕，預設都沒按下', () => {
    const h = renderToStaticMarkup(createElement(AssetListPeek, { row: property('chen.ming@example.com', 'RE-03') }));
    expect(h).toMatch(/<button[^>]*aria-pressed="false"[^>]*>出租中 <span[^>]*>1<\/span>/);
    expect(h).toMatch(/<button[^>]*aria-pressed="false"[^>]*>招租中 <span[^>]*>3<\/span>/);
    expect(h).not.toMatch(/>閒置 <span/);
  });

  it('每個單位寫流動狀況、出租方式、案件與放在那裡的動產', () => {
    const t = peek(property('lin@example.com', 'RE-01'));
    expect(t).toContain('整戶');
    expect(t).toContain('出租中');
    expect(t).toContain('自己出租');
    expect(t).toContain('租賃案件（生效中）');
    expect(t).toContain('變頻冷氣 2.8kW');
  });

  it('信託的持有寫受託人與關係人', () => {
    const t = peek(property('chang@example.com', 'RE-09'));
    expect(t).toContain('受託人');
    expect(t).toContain('示範信託商業銀行股份有限公司');
    expect(t).toContain('關係人');
    expect(t).toContain('張○德');
  });

  it('尚未成立的登錄申請：只有基本資料與原因，沒有租賃單位', () => {
    const t = peek(property('huang@example.com', 'RA-19'));
    expect(t).toContain('登錄申請審核中');
    expect(t).not.toContain('|租賃單位|');
  });
});

describe('動產的摘要', () => {
  it('類別、數量、位置、持有、使用狀態', () => {
    const row = rowsOf('lin@example.com').find((r) => r.id === 'MV-02')!;
    const t = peek(row);
    for (const label of ['類別', '數量', '位置', '持有', '使用狀態']) expect(t).toContain(`|${label}|`);
    expect(t).toContain('不再使用：2026-08-31，汰換');
  });
});

describe('開到資產詳情（#888）', () => {
  const config = (email: AccountEmail) => assetListConfig(rowsOf(email), () => undefined);

  it('摘要的「開啟完整頁」開到資產詳情，連結不帶 ?account=（#981）', () => {
    const c = config('lin@example.com');
    const row = property('lin@example.com', 'RE-01');
    expect(c.open.href!(row)).toBe('/properties/RE-01');
    const peekHtml = renderToStaticMarkup(createElement('div', null, c.open.peek!(row)));
    expect(peekHtml).not.toContain('account=');
  });

  it('還沒成立的登錄申請與動產沒有詳情頁，摘要沒有連結', () => {
    const c = config('huang@example.com');
    const rows = rowsOf('huang@example.com');
    const unestablished = rows.find((r) => r.view === 'property' && !r.established)!;
    expect(c.open.href!(unestablished)).toBeNull();
    const movable = rowsOf('lin@example.com').find((r) => r.view !== 'property')!;
    expect(config('lin@example.com').open.href!(movable)).toBeNull();
  });
});


describe('列表的畫面（#912、#981）：示範站與正式站相同，沒有示範帳號', () => {
  const live = rowsOf('lin@example.com');
  const liveHtml = () => renderToStaticMarkup(createElement(AssetListNext, { rows: live }));

  it('沒有示範資料標記與示範帳號切換，頁首說明健康度的依據', () => {
    const t = text(liveHtml());
    expect(t).not.toContain('示範資料');
    expect(t).not.toContain('示範帳號');
    expect(t).toContain('健康度依案件、租期、刊登與修繕判斷，帳務的資料還沒有寫入。');
    expect(liveHtml()).toMatch(new RegExp(`<h1[^>]*>${NAV_LABEL.properties}</h1>`));
  });

  it('有登錄物件權限時，頁首右側有「新增物件」，連到 /properties/new（#903：舊列表的登錄入口移到新版）', () => {
    const html = renderToStaticMarkup(createElement(AssetListNext, { rows: live, canRegister: true }));
    expect(html).toMatch(/<a [^>]*href="\/properties\/new"[^>]*>[\s\S]*?新增物件/);
  });

  it('沒有登錄物件權限（唯讀成員）時，沒有「新增物件」', () => {
    expect(liveHtml()).not.toContain('新增物件');
    expect(renderToStaticMarkup(createElement(AssetListNext, { rows: live, canRegister: false }))).not.toContain('/properties/new');
  });

  it('列與摘要開到物件詳情（資料庫的編號），不帶示範帳號；沒有案件時間軸的連結', () => {
    const c = assetListConfig(live, () => undefined);
    const row = property('lin@example.com', 'RE-01');
    expect(c.open.href!(row)).toBe('/properties/RE-01');
    const peekHtml = renderToStaticMarkup(createElement('div', null, c.open.peek!(row)));
    expect(peekHtml).not.toContain('tab=cases');
    expect(peekHtml).not.toContain('account=');
    const unestablished = rowsOf('huang@example.com').find((r) => r.view === 'property' && !r.established)!;
    expect(c.open.href!(unestablished)).toBeNull();
  });
});

describe('資產列表的建立入口（#946）', () => {
  it('五種案件都開建立對話框並帶入案件種類（#947、#948）；不再有「新版還沒有建立」的說明', () => {
    const src = readRepoFile('src/components/asset-list/AssetListNext.tsx');
    expect(src).toContain('CreateCaseDialog');
    expect(src).toContain('initialKind={creating?.kind}');
    expect(src).not.toContain('新版還沒有建立');
    expect(src).not.toContain('hasCreateScreen');
  });

  describe('空狀態的下一步（#1088）', () => {
    const empty = (canRegister: boolean) => renderToStaticMarkup(createElement(AssetListNext, { rows: [], canRegister }));

    it('有 property.manage：寫明先登錄第一個物件，並有到新增物件的動作', () => {
      const out = empty(true);
      expect(text(out)).toContain('先登錄第一個物件');
      // 動作在說明文字之後（空狀態內），不只是頁首右側的建立動作
      expect(out.slice(out.indexOf('先登錄第一個物件'))).toMatch(/<a[^>]*href="\/properties\/new"[^>]*>新增物件<\/a>/);
    });

    it('沒有權限：說明找誰處理，頁面上沒有新增物件的連結', () => {
      const out = empty(false);
      expect(text(out)).toContain('請向你所屬組織的管理員');
      expect(out).not.toContain('href="/properties/new"');
    });
  });
});
