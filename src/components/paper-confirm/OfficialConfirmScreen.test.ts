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
import { ACKNOWLEDGE_LABEL, CONFIRM_BUTTON_LABEL, DECLINE_BUTTON_LABEL, DONE_TITLES, FRAME_TEXT, formatSignedOn, SCAN_UNAVAILABLE_HINT } from '@/lib/paper-signing/screen-texts';
import { PAPER_LINK_INVALID_MESSAGE, PAPER_PROCESSING_FAILED_MESSAGE } from '@/lib/paper-signing/texts';
import * as legacy from './ConfirmScreen';
import { parseView, type ConfirmationView } from './api';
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
  it('順序與現行頁相同：文件名、業者、雙方、地址、簽署日、稱謂、個資告知、掃描檔、確認文字、按鈕', () => {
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
    expect(tagOf(html, CONFIRM_BUTTON_LABEL)).toContain('h-11');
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
    expect(paperConfirmFakeResult('normal', PAPER_CONFIRM_STALE_MESSAGE)).toEqual({ kind: 'done' });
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
    expect(html).toContain('h-11');
    expect(html).not.toContain(PAPER_LINK_INVALID_MESSAGE);
  });
});

describe('狀況：送出失敗', () => {
  it('第一次送出失敗，再按一次成功；選擇與已填的原因保留，按鈕仍能再按，錯誤訊息關聯到按鈕與原因欄', () => {
    expect(paperConfirmFakeResult('submit-failed', PAPER_CONFIRM_STALE_MESSAGE, 1)).toEqual({ kind: 'retry', message: PAPER_PROCESSING_FAILED_MESSAGE });
    expect(paperConfirmFakeResult('submit-failed', PAPER_CONFIRM_STALE_MESSAGE, 2)).toEqual({ kind: 'done' });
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
    expect(html).toMatch(/<textarea[^>]*aria-describedby="paper-confirm-error"/);
    expect(html).toContain('id="paper-confirm-error"');
  });
});

describe('狀況：內容已更新', () => {
  it('送出時回報內容已更新，請對方重新整理：訊息加重新整理按鈕', () => {
    expect(paperConfirmFakeResult('stale', PAPER_CONFIRM_STALE_MESSAGE)).toEqual({ kind: 'stale', message: PAPER_CONFIRM_STALE_MESSAGE });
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

describe('切換與外框', () => {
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
    expect(html).not.toContain(CONFIRM_BUTTON_LABEL);
  });
});

describe('文字和現行頁同一份', () => {
  it('現行畫面匯出的文字與格式就是共用檔的值', () => {
    expect(legacy.ACKNOWLEDGE_LABEL).toBe(ACKNOWLEDGE_LABEL);
    expect(legacy.CONFIRM_BUTTON_LABEL).toBe(CONFIRM_BUTTON_LABEL);
    expect(legacy.DECLINE_BUTTON_LABEL).toBe(DECLINE_BUTTON_LABEL);
    expect(legacy.DONE_TITLES).toBe(DONE_TITLES);
    expect(legacy.formatSignedOn).toBe(formatSignedOn);
    expect([CONFIRM_BUTTON_LABEL, DECLINE_BUTTON_LABEL, ACKNOWLEDGE_LABEL, SCAN_UNAVAILABLE_HINT]).toEqual(['這是我簽的契約', '我沒有簽這份契約', '我已閱讀個人資料告知', '掃描檔打不開時，請向業者索取新的連結。']);
  });
  it('用「確認」，不稱電子簽署；不顯示連結期限、物件或合約的編號', () => {
    const html = page('normal') + render(ready('normal', { acknowledged: true, review: review() }));
    for (const word of ['電子簽署', '簽署完成', '電子簽章', '數位簽章', '期限', '有效期', '編號']) expect(html).not.toContain(word);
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
  it('現行頁仍用現行畫面元件', () => {
    expect(readFileSync(join(root, 'src/components/paper-confirm/ConfirmPage.tsx'), 'utf8')).toMatch(/import ConfirmScreen[^\n]*from '\.\/ConfirmScreen'/);
  });
});
