// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import PaperConfirmPrototype from '@/components/design-system-settings/PaperConfirmPrototype';
import {
  PAPER_CONFIRM_SITUATIONS,
  PAPER_CONFIRM_STALE_MESSAGE,
  PAPER_CONFIRM_HREF,
  PAPER_CONFIRM_SCAN_HREF,
  paperConfirmDemoView,
  paperConfirmFakeResult,
  paperConfirmPrototype,
  type PaperConfirmSituation,
} from '@/lib/design-system/prototype-paper-confirm';
import { reasonCount, ACKNOWLEDGE_LABEL, CONFIRM_BUTTON_LABEL, DECLINE_BUTTON_LABEL, DONE_TITLES, formatSignedOn, SCAN_UNAVAILABLE_HINT } from '@/lib/paper-signing/screen-texts';
import { FRAME_TEXT } from '@/lib/public-confirm/frame-texts';
import { PAPER_LINK_INVALID_MESSAGE, PAPER_PROCESSING_FAILED_MESSAGE } from '@/lib/paper-signing/texts';
import { parseView, scanPath, type ConfirmationView } from './api';
import OfficialConfirmScreen from './OfficialConfirmScreen';
import { initialScreen } from './PrototypeFlow';
import type { Review, ScreenHandlers, ScreenState } from './screen-types';
import { confirmReducer, initialState } from './state';

// 紙本簽署確認頁的官方元件版與展示站原型（#1537）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。
// 狀況表的每一項對一組測試：可以確認、沒有地址、資料很長、載入中、連結無法使用、載入失敗、送出失敗、內容已更新。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/' }));

const SCAN = '/scan.pdf';
const handlers: ScreenHandlers = { onAcknowledge: () => undefined, onStart: () => undefined, onReason: () => undefined, onBack: () => undefined, onSubmit: () => undefined, onReload: () => undefined };
const render = (state: ScreenState) => renderToStaticMarkup(createElement(OfficialConfirmScreen, { scanHref: SCAN, state, handlers }));
const viewOf = (s: PaperConfirmSituation): ConfirmationView => {
  const view = paperConfirmDemoView(s);
  if (!view) throw new Error(`${s} 沒有資料`);
  return view;
};
const ready = (s: PaperConfirmSituation = 'normal', extra: Partial<Extract<ScreenState, { phase: 'ready' }>> = {}): ScreenState => ({ phase: 'ready', view: viewOf(s), acknowledged: false, review: null, ...extra });
const review = (extra: Partial<Review> = {}): Review => ({ answer: 'confirmed', reason: '', submitting: false, error: null, ...extra });
const page = (state: string) => renderToStaticMarkup(createElement(PaperConfirmPrototype, { state }));
const isDisabled = (tag: string) => /\sdisabled(="")?[\s>]/.test(tag);
const tagOf = (html: string, label: string) => {
  const at = html.indexOf(label);
  expect(at, `找不到「${label}」`).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<button', at);
  return html.slice(start, html.indexOf('>', start) + 1);
};

describe('狀況：可以確認', () => {
  const html = page('normal');
  it('順序：文件名、業者、雙方、地址、簽署日、稱謂、個資告知、掃描檔、確認文字、按鈕', () => {
    const v = viewOf('normal');
    const order = [v.document_name, '業者', v.party_a.title, v.party_b.title, '租賃標的地址', '簽署日', `你是這份契約的${v.seat_title}。`, '個人資料告知', ACKNOWLEDGE_LABEL, '契約掃描檔', v.statement.text, CONFIRM_BUTTON_LABEL, DECLINE_BUTTON_LABEL];
    let last = -1;
    for (const text of order) {
      const at = html.indexOf(text, last + 1);
      expect(at, `「${text}」應該在前一項之後`).toBeGreaterThan(last);
      last = at;
    }
    expect(formatSignedOn(v.signed_on)).toBe('2026 年 11 月 1 日');
    expect(html).toContain('2026 年 11 月 1 日');
  });
  it('假資料是正式型別，通過正式頁的形狀檢查；個資告知與確認文字取自系統', () => {
    for (const { id } of PAPER_CONFIRM_SITUATIONS) {
      const v = paperConfirmDemoView(id);
      if (v) expect(parseView(v), id).not.toBeNull();
    }
    expect(viewOf('normal').notice.paragraphs.length).toBeGreaterThan(5);
    expect(viewOf('normal').practice_name).toContain('示範');
  });
  it('一頁一個主角：確認是主要按鈕，否認是次要；沒勾選時兩個都不能按並有說明', () => {
    const confirm = tagOf(html, CONFIRM_BUTTON_LABEL);
    const decline = tagOf(html, DECLINE_BUTTON_LABEL);
    expect(confirm).toContain('data-variant="default"');
    expect(decline).toContain('data-variant="outline"');
    expect(isDisabled(confirm)).toBe(true);
    expect(isDisabled(decline)).toBe(true);
    expect(confirm).toContain('aria-describedby="paper-confirm-gate-hint"');
    expect(html).toContain('勾選「我已閱讀個人資料告知」後，才能按下按鈕。');
  });
  it('點擊目標至少 44 px：按鈕 h-11、核取方塊整列是標籤、掃描檔連結 h-11；掃描檔開啟示範合約，用新分頁', () => {
    expect(tagOf(html, CONFIRM_BUTTON_LABEL)).toMatch(/\bmin-h-11\b/);
    expect(tagOf(html, CONFIRM_BUTTON_LABEL)).not.toMatch(/\sh-11\b/);
    expect(html).toContain('for="paper-confirm-acknowledge"');
    expect(html).toMatch(/<label[^>]*min-h-11/);
    const link = html.match(/<a [^>]*>/)?.[0] ?? '';
    expect(link).toContain(`href="${PAPER_CONFIRM_SCAN_HREF}"`);
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(html).toMatch(/<a [^>]*>[^<]*<\/a>/);
    expect(html).toContain(SCAN_UNAVAILABLE_HINT);
  });
  it('只有一個 h1；沒有後台的側欄、頁首與登入入口；有固定的「原型，假資料」標示與狀況切換', () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    for (const word of ['<nav', 'data-sidebar', 'shell-header', '登入', '登出']) expect(html).not.toContain(word);
    expect(html).toContain('原型，假資料');
    expect(html).toContain('data-slot="prototype-banner"');
  });
  it('整個流程點得通：勾選、選答案、再確認、送出、看到結果', () => {
    let s = initialScreen('normal');
    expect(s.phase).toBe('ready');
    s = confirmReducer(s, { type: 'acknowledge', checked: true });
    s = confirmReducer(s, { type: 'start', answer: 'declined' });
    s = confirmReducer(s, { type: 'reason', reason: '不是我簽的' });
    expect(render(s)).toContain('再確認一次');
    s = confirmReducer(s, { type: 'submitting' });
    const busy = render(s);
    expect(isDisabled(tagOf(busy, '送出否認'))).toBe(true);
    expect(isDisabled(tagOf(busy, '回上一步'))).toBe(true);
    expect(tagOf(busy, '送出否認')).toContain('aria-busy="true"');
    s = confirmReducer(s, { type: 'answered', result: { kind: 'done', outcome: 'declined' } });
    const done = render(s);
    expect(done).toContain(DONE_TITLES.declined);
    expect(done).toContain('role="status"');
    expect(done).not.toContain('<button');
    expect(paperConfirmFakeResult('normal')).toEqual({ kind: 'done' });
  });
});

describe('狀況：沒有地址', () => {
  it('沒有租賃標的地址那一列，其他列都在', () => {
    const html = page('no-address');
    expect(html).not.toContain('租賃標的地址');
    expect(html).toContain('簽署日');
    expect(page('normal')).toContain('租賃標的地址');
  });
});

describe('狀況：資料很長', () => {
  it('公司名、姓名、地址與文件名稱都是長字，並在窄螢幕換行不撐出橫向捲動', () => {
    const v = viewOf('long');
    for (const text of [v.practice_name, v.document_name, v.party_a.name, v.party_b.name, v.property_address]) {
      expect(text.length).toBeGreaterThan(20);
      expect(page('long')).toContain(text);
    }
    const html = page('long');
    expect(html).toMatch(/<h1[^>]*break-words/);
    expect(html).toMatch(/<dd[^>]*min-w-0 break-words/);
    expect(html).toMatch(/<main[^>]*min-w-0/);
    // 切換按鈕在標示列，不在簽署人看到的頁面裡：只看 <main> 之後
    expect(html.slice(html.indexOf('<main'))).not.toMatch(/\bw-\[\d+px\]|min-w-\[\d+px\]/);
  });
});

describe('狀況：載入中', () => {
  it('停在骨架，沒有內容與按鈕', () => {
    expect(initialScreen('loading')).toEqual(initialState);
    const html = page('loading');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain(`aria-label="${FRAME_TEXT.loadingLabel}"`);
    expect(html).not.toContain('<h1');
    expect(html).not.toContain(CONFIRM_BUTTON_LABEL);
  });
});

describe('狀況：連結無法使用', () => {
  it('標題與 API 現有的訊息，沒有內容與按鈕', () => {
    const html = page('invalid');
    expect(html).toContain(FRAME_TEXT.invalidTitle);
    expect(html).toContain(PAPER_LINK_INVALID_MESSAGE);
    expect(html).not.toContain(CONFIRM_BUTTON_LABEL);
    expect(render({ phase: 'invalid', message: PAPER_LINK_INVALID_MESSAGE })).toContain(PAPER_LINK_INVALID_MESSAGE);
  });
});

describe('狀況：載入失敗', () => {
  it('「暫時無法開啟」加重新整理，不說是連結的問題', () => {
    const html = page('failed');
    expect(html).toContain('暫時無法開啟');
    expect(html).toContain('頁面載入失敗，請稍後再試。');
    expect(html).toContain('重新整理頁面');
    expect(html).toMatch(/\bmin-h-11\b/);
    expect(html).not.toContain(PAPER_LINK_INVALID_MESSAGE);
  });
});

describe('狀況：送出失敗', () => {
  it('第一次送出失敗，再按一次成功；選擇與已填的原因保留，按鈕仍能再按，錯誤訊息關聯到按鈕與原因欄', () => {
    expect(paperConfirmFakeResult('submit-failed', 1)).toEqual({ kind: 'retry', message: PAPER_PROCESSING_FAILED_MESSAGE });
    expect(paperConfirmFakeResult('submit-failed', 2)).toEqual({ kind: 'done' });
    let s = initialScreen('submit-failed');
    s = confirmReducer(s, { type: 'acknowledge', checked: true });
    s = confirmReducer(s, { type: 'start', answer: 'declined' });
    s = confirmReducer(s, { type: 'reason', reason: '我沒簽' });
    s = confirmReducer(s, { type: 'submitting' });
    s = confirmReducer(s, { type: 'answered', result: { kind: 'retry', message: PAPER_PROCESSING_FAILED_MESSAGE } });
    const html = render(s);
    expect(html).toContain(PAPER_PROCESSING_FAILED_MESSAGE);
    expect(html).toContain('role="alert"');
    expect(html).toContain('我沒簽');
    expect(html).not.toContain('重新整理頁面');
    expect(isDisabled(tagOf(html, '送出否認'))).toBe(false);
    expect(tagOf(html, '送出否認')).toContain('aria-describedby="paper-confirm-error"');
    // 原因欄本身沒有錯：不指向送出錯誤（F12），只關聯字數
    expect(html).not.toMatch(/<textarea[^>]*aria-describedby="[^"]*paper-confirm-error/);
    expect(html).toMatch(/<textarea[^>]*aria-describedby="paper-confirm-reason-count"/);
    expect(html).toContain('id="paper-confirm-error"');
  });
});

describe('狀況：內容已更新', () => {
  it('送出時回報內容已更新，請對方重新整理：訊息加重新整理按鈕', () => {
    expect(paperConfirmFakeResult('stale')).toEqual({ kind: 'stale', message: PAPER_CONFIRM_STALE_MESSAGE });
    const html = render(ready('stale', { acknowledged: true, review: review({ error: { kind: 'stale', message: PAPER_CONFIRM_STALE_MESSAGE } }) }));
    expect(html).toContain(PAPER_CONFIRM_STALE_MESSAGE);
    expect(html).toContain('重新整理頁面');
  });
});

describe('再確認一次與表單', () => {
  it('確認：顯示確認文字，沒有原因欄；否認：原因欄有標籤與 200 字上限', () => {
    const confirm = render(ready('normal', { acknowledged: true, review: review() }));
    expect(confirm).toContain('你要記錄「這是我簽的契約」嗎？送出後不能更改。');
    expect(confirm).not.toContain('<textarea');
    const decline = render(ready('normal', { acknowledged: true, review: review({ answer: 'declined' }) }));
    expect(decline).toContain('原因（選填，200 字以內）');
    expect(decline).toContain('for="paper-confirm-reason"');
    expect(decline).toMatch(/<textarea[^>]*maxLength="200"/);
    expect(decline).toContain('tabindex="-1"');
  });
  it('送出中：勾選框、原因欄、回上一步都鎖住', () => {
    const html = render(ready('normal', { acknowledged: true, review: review({ answer: 'declined', submitting: true }) }));
    expect(html).toMatch(/<textarea[^>]*disabled/);
    expect(isDisabled(tagOf(html, '回上一步'))).toBe(true);
    expect(isDisabled(tagOf(html, ACKNOWLEDGE_LABEL))).toBe(true);
  });
});

describe('再確認一次：原因欄字數、表單、送出鈕', () => {
  const decline = (reason = '') => render(ready('normal', { acknowledged: true, review: review({ answer: 'declined', reason }) }));
  it('原因欄顯示字數，樣式是「0 / 200」，並關聯到原因欄', () => {
    expect(reasonCount('')).toBe('0 / 200');
    expect(reasonCount('不是我簽的')).toBe('5 / 200');
    expect(reasonCount('😀😀')).toBe('2 / 200');
    expect(decline()).toContain('0 / 200');
    expect(decline('不是我簽的')).toContain('5 / 200');
    expect(decline()).toMatch(/<textarea[^>]*aria-describedby="paper-confirm-reason-count"/);
    expect(decline()).toContain('id="paper-confirm-reason-count"');
  });
  it('再確認一次是 form，送出鈕是 type="submit"，回上一步是 type="button"（F14）', () => {
    for (const [html, label] of [[decline(), '送出否認'], [render(ready('normal', { acknowledged: true, review: review() })), '送出確認']] as const) {
      expect(html).toContain('<form');
      expect(tagOf(html, label)).toContain('type="submit"');
      expect(tagOf(html, '回上一步')).toContain('type="button"');
      expect(html.match(/type="submit"/g)).toHaveLength(1);
    }
    // 一開始的選擇畫面兩個按鈕不是送出：沒有 form
    expect(render(ready('normal', { acknowledged: true }))).not.toContain('<form');
  });
  it('原因欄是多行輸入：沒有任何鍵盤處理把 Enter 變成送出', () => {
    const text = readFileSync(join(process.cwd(), 'src/components/paper-confirm/OfficialConfirmScreen.tsx'), 'utf8');
    expect(text).not.toMatch(/onKeyDown|onKeyPress|onKeyUp|key === 'Enter'/);
  });
});

describe('摘要表的分隔線', () => {
  it('每一列自己畫下邊線，最後一列沒有；不用 divide-y（reui.css 的重設寫在 utilities 之後，會蓋掉它）', () => {
    const html = page('normal');
    const rows = html.match(/<div class="[^"]*border-b[^"]*last:border-b-0[^"]*"><dt/g) ?? [];
    expect(rows).toHaveLength(5);
    expect(html).not.toContain('divide-y');
    const css = readFileSync(join(process.cwd(), 'src/components/reui/reui.css'), 'utf8');
    expect(css.indexOf("@import 'tailwindcss/utilities.css'")).toBeLessThan(css.indexOf('border: 0 solid var(--border)'));
  });
});

describe('切換與外框', () => {
  it('根節點帶 data-template，而且整頁只有一個：渲染後的文字檢查靠它找版型', () => {
    for (const state of ['normal', 'loading']) expect(page(state).match(/data-template=/g)).toHaveLength(1);
    expect(page('normal')).toContain('data-template="prototype-standalone"');
    expect(renderToStaticMarkup(createElement(PaperConfirmPrototype, { forbidden: true }))).toContain('data-template="prototype-standalone"');
  });
  it('八種狀況各有網址；沒寫或不認得是可以確認', () => {
    const { situations } = paperConfirmPrototype(undefined);
    if (!situations || !('options' in situations)) throw new Error('應只有一組切換');
    expect(situations.options.map((o) => o.label)).toEqual(['可以確認', '沒有地址', '資料很長', '載入中', '連結無法使用', '載入失敗', '送出失敗', '內容已更新']);
    expect(situations.options[0].href).toBe(PAPER_CONFIRM_HREF);
    expect(situations.options[1].href).toBe(`${PAPER_CONFIRM_HREF}?state=no-address`);
    expect(page('不認得')).toBe(page('normal'));
  });
  it('每種狀況的頁面都有標示與切換，沒有後台外框', () => {
    for (const { id } of PAPER_CONFIRM_SITUATIONS) {
      const html = page(id);
      expect(html, id).toContain('原型，假資料');
      expect(html, id).not.toContain('data-sidebar');
    }
  });
  it('沒有權限時只顯示原因，不顯示內容', () => {
    const html = renderToStaticMarkup(createElement(PaperConfirmPrototype, { forbidden: true }));
    expect(html).toContain('只有平台營運者');
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>紙本簽署確認頁<\/h1>/);
    expect(html).not.toContain(CONFIRM_BUTTON_LABEL);
  });
});

describe('文字固定', () => {
  it('按鈕與勾選句的文字固定', () => {
    expect(DONE_TITLES).toEqual({ confirmed: '已記錄你的確認', declined: '已記錄你的否認' });
    expect([CONFIRM_BUTTON_LABEL, DECLINE_BUTTON_LABEL, ACKNOWLEDGE_LABEL, SCAN_UNAVAILABLE_HINT]).toEqual(['這是我簽的契約', '我沒有簽這份契約', '我已閱讀個人資料告知', '掃描檔打不開時，請向業者索取新的連結。']);
  });
  it('用「確認」，不稱電子簽署；不顯示連結期限、物件或合約的編號', () => {
    const html = page('normal') + render(ready('normal', { acknowledged: true, review: review() }));
    for (const word of ['電子簽署', '簽署完成', '電子簽章', '數位簽章', '期限', '有效期', '編號']) expect(html).not.toContain(word);
  });
});

describe('字串只留一份', () => {
  const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');
  it('「重新整理頁面」只寫在公開連結頁共用的外殼文字檔，三頁共用', () => {
    const files = ['src/lib/paper-signing/screen-texts.ts', 'src/components/paper-confirm/OfficialConfirmScreen.tsx', 'src/components/public-confirm/OfficialScreens.tsx'];
    for (const file of files) expect(read(file), file).not.toContain('重新整理頁面');
    expect(read('src/lib/public-confirm/frame-texts.ts')).toContain("reload: '重新整理頁面'");
    expect(read('src/lib/public-confirm/frame-texts.ts')).toMatch(/\/confirm\/\[code\][\s\S]*\/proxy-confirm\/\[code\][\s\S]*\/sublease-consent\/\[code\]/);
  });
  it('假回應的函式沒有多餘的訊息參數，直接用常數', () => {
    expect(paperConfirmFakeResult.length).toBeLessThanOrEqual(2);
    expect(read('src/components/paper-confirm/PrototypeFlow.tsx')).not.toContain('staleMessage');
    expect(read('src/lib/design-system/prototype-paper-confirm.ts')).not.toContain('staleMessage');
  });
});

describe('原始碼的守門', () => {
  const root = process.cwd();
  const files = ['src/components/paper-confirm/OfficialConfirmScreen.tsx', 'src/components/public-confirm/OfficialScreens.tsx', 'src/components/paper-confirm/PrototypeFlow.tsx'];
  const code = (text: string) => text.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  it('畫面檔不匯入 antd 與舊樣式檔、舊的基礎元件，不寫 inline style 與色碼', () => {
    for (const file of files) {
      const text = code(readFileSync(join(root, file), 'utf8'));
      expect(text, file).not.toMatch(/from '(antd|@ant-design[^']*)'/);
      expect(text, file).not.toMatch(/\.module\.css|\.css'/);
      expect(text, file).not.toMatch(/@\/components\/reui\/ui\//);
      expect(text, file).not.toMatch(/from '\.\/ConfirmScreen'|PublicScreens'/);
      expect(text, file).not.toMatch(/style=\{|#[0-9a-fA-F]{3,8}\b/);
      expect(text, file).not.toMatch(/https?:\/\//);
    }
  });
  it('原型不呼叫 API', () => {
    const text = code(readFileSync(join(root, 'src/components/paper-confirm/PrototypeFlow.tsx'), 'utf8'));
    expect(text).not.toMatch(/fetch\(|loadConfirmation|submitAnswer/);
  });
  it('正式頁用官方畫面元件，掃描檔連結傳同網域的 scanPath(code)', () => {
    const text = readFileSync(join(root, 'src/components/paper-confirm/ConfirmPage.tsx'), 'utf8');
    expect(text).toMatch(/import OfficialConfirmScreen from '\.\/OfficialConfirmScreen'/);
    expect(text).toContain('scanHref={scanPath(code)}');
    expect(text).not.toMatch(/from '\.\/ConfirmScreen'/);
  });
});

// 以下是原本 ConfirmScreen.test.ts（Ant Design 版）的每一項，改用官方畫面元件驗證（#1537）。
const CODE = 'A'.repeat(43);
const VIEW: ConfirmationView = {
  practice_name: '北辰租賃',
  document_name: '住宅租賃契約書',
  party_a: { title: '出租人', name: '林屋主' },
  party_b: { title: '承租人', name: '王小明' },
  property_address: '台北市大安區和平東路二段 100 號',
  signed_on: '2026-11-01',
  seat_title: '承租人',
  notice: { version: 'paper-notice-v1', paragraphs: ['這份契約由北辰租賃蒐集你的個人資料。', '蒐集的目的是履行北辰租賃與你之間的契約。'] },
  statement: { version: 'paper-statement-v1', text: '契約上的簽名是我本人簽署，或我承認並同意受此契約拘束。' },
};
const renderCode = (state: ScreenState, code = CODE) => renderToStaticMarkup(createElement(OfficialConfirmScreen, { scanHref: scanPath(code), state, handlers }));
const readyV = (extra: Partial<Extract<ScreenState, { phase: 'ready' }>> = {}): ScreenState => ({ phase: 'ready', view: VIEW, acknowledged: false, review: null, ...extra });

describe('正式頁：載入中與有效的連結', () => {
  it('載入中：顯示進度，沒有契約內容與按鈕', () => {
    const html = renderCode({ phase: 'loading' });
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('<button');
    expect(html).not.toContain(VIEW.practice_name);
  });
  const html = renderCode(readyV());
  it('順序、資料與文字全部取自 API', () => {
    const order = [VIEW.document_name, '業者', VIEW.party_a.title, VIEW.party_b.title, '租賃標的地址', '簽署日', `你是這份契約的${VIEW.seat_title}。`, '個人資料告知', ACKNOWLEDGE_LABEL, '契約掃描檔', VIEW.statement.text, CONFIRM_BUTTON_LABEL, DECLINE_BUTTON_LABEL];
    let last = -1;
    for (const text of order) {
      const at = html.indexOf(text, last + 1);
      expect(at, `「${text}」應該在前一項之後`).toBeGreaterThan(last);
      last = at;
    }
    for (const text of [VIEW.practice_name, VIEW.party_a.name, VIEW.party_b.name, VIEW.property_address, ...VIEW.notice.paragraphs, VIEW.statement.text]) expect(html).toContain(text);
  });
  it('簽署日寫成年月日；格式化函式不動不是日期的字', () => {
    expect(html).toContain('2026 年 11 月 1 日');
    expect(formatSignedOn('不是日期')).toBe('不是日期');
  });
  it('只有一個 h1，沒有後台的選單與任何登入的入口', () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    for (const word of ['<nav', '/login', '登入', '登出']) expect(html).not.toContain(word);
  });
  it('地址空白時不顯示那一列', () => {
    expect(renderCode(readyV({ view: { ...VIEW, property_address: '   ' } }))).not.toContain('租賃標的地址');
  });
  it('雙方的稱謂與姓名用 API 回的值；告知與確認文字改版時畫面跟著走', () => {
    const swapped = renderCode(readyV({ view: { ...VIEW, party_a: { title: '包租業者', name: '甲公司' }, seat_title: '包租業者' } }));
    for (const text of ['包租業者', '甲公司', '你是這份契約的包租業者。']) expect(swapped).toContain(text);
    const next = renderCode(readyV({ view: { ...VIEW, notice: { version: 'paper-notice-v2', paragraphs: ['新的告知。'] }, statement: { version: 'paper-statement-v2', text: '新的確認文字。' } } }));
    expect(next).toContain('新的告知。');
    expect(next).toContain('新的確認文字。');
    expect(next).not.toContain(VIEW.statement.text);
  });
  it('不顯示物件、合約編號、別的對方、連結期限；用「確認」不稱電子簽署', () => {
    for (const word of ['平台上', '編號', '期限', '有效期', '到期', '失效', '過期', '另一位', '其他對方', '合約已完成', '已簽署完成', '電子簽署', '簽署完成', '電子簽章', '數位簽章']) expect(html).not.toContain(word);
  });
});

describe('正式頁：勾選與掃描檔', () => {
  it('沒勾選時兩個按鈕都不能按並說明原因；勾選後都能按，提示消失', () => {
    const off = renderCode(readyV({ acknowledged: false }));
    expect(isDisabled(tagOf(off, CONFIRM_BUTTON_LABEL))).toBe(true);
    expect(isDisabled(tagOf(off, DECLINE_BUTTON_LABEL))).toBe(true);
    expect(off).toContain(`勾選「${ACKNOWLEDGE_LABEL}」後，才能按下按鈕。`);
    const on = renderCode(readyV({ acknowledged: true }));
    expect(isDisabled(tagOf(on, CONFIRM_BUTTON_LABEL))).toBe(false);
    expect(isDisabled(tagOf(on, DECLINE_BUTTON_LABEL))).toBe(false);
    expect(on).not.toContain('才能按下按鈕');
    expect(on).toContain('aria-checked="true"');
  });
  it('掃描檔：同網域的 /api/paper-confirm/<碼>/scan，新分頁，碼編碼，沒有外部網址；打不開時的一句話固定', () => {
    const html = renderCode(readyV());
    const tag = html.match(/<a [^>]*>/)?.[0] ?? '';
    expect(tag).toContain(`href="/api/paper-confirm/${CODE}/scan"`);
    expect(tag).toContain('target="_blank"');
    expect(tag).toContain('rel="noopener noreferrer"');
    expect(html).not.toMatch(/https?:\/\//);
    expect(renderCode(readyV(), 'a/b?c')).toContain('href="/api/paper-confirm/a%2Fb%3Fc/scan"');
    expect(html).toContain('掃描檔打不開時，請向業者索取新的連結。');
  });
});

describe('正式頁：再確認一次、送出後、無效與錯誤', () => {
  it('確認沒有原因欄、否認有原因欄與 200 字上限；送出中鎖住回上一步與勾選框', () => {
    const confirm = renderCode(readyV({ acknowledged: true, review: review() }));
    expect(confirm).toContain(`你要記錄「${CONFIRM_BUTTON_LABEL}」嗎？送出後不能更改。`);
    expect(confirm).toContain('送出確認');
    expect(confirm).not.toContain('<textarea');
    expect(confirm).not.toContain(DECLINE_BUTTON_LABEL);
    const decline = renderCode(readyV({ acknowledged: true, review: review({ answer: 'declined', reason: '我沒有簽' }) }));
    expect(decline).toContain('我沒有簽');
    expect(decline).toContain('送出否認');
    expect(decline).toMatch(/<textarea[^>]*maxLength="200"/);
    const busy = renderCode(readyV({ acknowledged: true, review: review({ answer: 'declined', submitting: true }) }));
    expect(isDisabled(tagOf(busy, '回上一步'))).toBe(true);
    expect(isDisabled(tagOf(busy, ACKNOWLEDGE_LABEL))).toBe(true);
  });
  it('送出後：確認與否認各顯示固定標題，沒有按鈕與契約內容，不提完成或生效', () => {
    const html = renderCode({ phase: 'done', outcome: 'confirmed' });
    expect(html).toContain('已記錄你的確認');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('<button');
    expect(html).not.toContain(VIEW.practice_name);
    for (const word of ['完成', '生效', '另一位', '其他對方']) expect(html).not.toContain(word);
    expect(renderCode({ phase: 'done', outcome: 'declined' })).toContain('已記錄你的否認');
  });
  it('無效的連結：同一個畫面與同一句話，不透露原因，送出時與載入時相同', () => {
    const html = renderCode({ phase: 'invalid', message: PAPER_LINK_INVALID_MESSAGE });
    expect(html).toContain('連結無法使用');
    expect(html).toContain(PAPER_LINK_INVALID_MESSAGE);
    expect(html).not.toContain('<button');
    for (const word of ['過期', '作廢', '已用', '已使用', '不存在', '已有結果', '期限']) expect(html.replace(PAPER_LINK_INVALID_MESSAGE, '')).not.toContain(word);
    expect(renderCode({ phase: 'invalid', message: PAPER_LINK_INVALID_MESSAGE })).toBe(html);
  });
  it('500：訊息、沒有重新整理、送出鈕仍能按；載入失敗不說是連結的問題', () => {
    const html = renderCode(readyV({ acknowledged: true, review: review({ error: { kind: 'retry', message: '處理時發生錯誤，請稍後再按一次' } }) }));
    expect(html).toContain('處理時發生錯誤，請稍後再按一次');
    expect(html).not.toContain('重新整理頁面');
    expect(isDisabled(tagOf(html, '送出確認'))).toBe(false);
    expect(renderCode({ phase: 'failed' })).not.toContain(PAPER_LINK_INVALID_MESSAGE);
  });
  it('409：個資告知已更新的訊息加重新整理按鈕', () => {
    const html = renderCode(readyV({ acknowledged: true, review: review({ error: { kind: 'stale', message: '個資告知已更新，請重新整理頁面並閱讀後再回答' } }) }));
    expect(html).toContain('個資告知已更新，請重新整理頁面並閱讀後再回答');
    expect(html).toContain('重新整理頁面');
  });
});

describe('正式頁：原始碼的守門', () => {
  const dir = __dirname;
  const sources = ['OfficialConfirmScreen.tsx', 'ConfirmPage.tsx', 'api.ts', 'state.ts', '../../app/confirm/[code]/page.tsx'].map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8') }));
  const code = (text: string) => text.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  it('不寫 inline style 與色碼，不載入第三方資源，也不放追蹤', () => {
    for (const { file, text } of sources) {
      expect(code(text), file).not.toMatch(/style=\{/);
      expect(code(text), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(code(text), file).not.toMatch(/https?:\/\//);
      expect(code(text), file).not.toMatch(/next\/script|gtag|analytics|pixel/i);
    }
  });
  it('頁面只呼叫 /api/paper-confirm', () => {
    expect(code(readFileSync(join(dir, 'api.ts'), 'utf8')).match(/\/api\/[a-z-]+/g)).toEqual(['/api/paper-confirm']);
  });
  it('頁面加 noindex、nofollow 與 no-referrer', () => {
    const page = readFileSync(join(dir, '../../app/confirm/[code]/page.tsx'), 'utf8');
    expect(page).toContain('index: false');
    expect(page).toContain('follow: false');
    expect(page).toContain("referrer: 'no-referrer'");
  });
});
