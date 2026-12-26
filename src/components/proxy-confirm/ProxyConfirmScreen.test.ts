// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PROXY_DRAFT_INVALID_MESSAGE,
  PROXY_LINK_INVALID_MESSAGE,
  PROXY_NOTICE_VERSION,
  PROXY_STORE_UNAVAILABLE_MESSAGE,
  proxyNoticeParagraphsFor,
} from '@/lib/proxy-requests/texts';
import { parseContactView, parseView, type ProxyConfirmView } from './api';
import { apiData, contactApiData, PRACTICE } from './fixtures';
import ProxyConfirmScreen from './ProxyConfirmScreen';
import type { ScreenHandlers, ScreenState } from './screen-types';
import {
  BACK_LABEL,
  CONFIRM_BUTTON_LABEL,
  CONFIRM_GATE_HINT,
  DECLINE_BUTTON_LABEL,
  DECLINE_STEP_BODY,
  DECLINE_STEP_TITLE,
  DONE_TITLES,
  NOTICE_TITLE,
  SUBMIT_DECLINE_LABEL,
  UPDATED_MESSAGE,
} from './texts';

// 代辦申請確認頁的畫面（MIL-258 畫面段乙）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查文字與狀態。
// 每種狀態各有一組測試：載入中、無效、可確認、勾選前後、確認成功、否認的兩步、版本過期、暫時失敗。

const VIEW = parseView(apiData()) as ProxyConfirmView;

const handlers: ScreenHandlers = {
  onConsent: () => undefined,
  onConfirm: () => undefined,
  onStartDecline: () => undefined,
  onSubmitDecline: () => undefined,
  onBack: () => undefined,
  onReload: () => undefined,
  onContactChange: () => undefined,
  onContactBlur: () => undefined,
  onSubmitContact: () => undefined,
};

const render = (state: ScreenState) => renderToStaticMarkup(createElement(ProxyConfirmScreen, { state, handlers }));

const ready = (extra: Partial<Extract<ScreenState, { phase: 'ready' }>> = {}): ScreenState => ({
  phase: 'ready',
  view: VIEW,
  consented: false,
  step: 'choose',
  submitting: false,
  error: null,
  updated: false,
  contact: { registeredAddress: '', mailingAddress: '', phone: '' },
  contactErrors: {},
  ...extra,
});

/** HTML 會把 < > & " ' 轉成實體。測試用同樣的轉換比對全文。 */
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

/** 告知與確認文字的全文是 API 給的，先拿掉，只檢查頁面自己寫的字。 */
function ownMarkup(html: string): string {
  const texts = [VIEW.transcript_notice.text, VIEW.principal_notice.text, ...VIEW.notice.paragraphs, ...VIEW.statement.sentences, VIEW.statement.consent_sentence];
  return texts.reduce((rest, text) => rest.replace(escapeHtml(text), ''), html);
}

const isDisabled = (tag: string) => /\sdisabled(="")?[\s>]/.test(tag);
const tagOf = (html: string, label: string) => buttonTag(html, escapeHtml(label));

/** 找出某個按鈕的開頭標籤。按鈕的文字在標籤之後，所以從標籤的結尾往回找最近的 <button。 */
function buttonTag(html: string, label: string): string {
  const at = html.indexOf(`>${label}<`) > -1 ? html.indexOf(`>${label}<`) : html.indexOf(label);
  expect(at, `找不到按鈕「${label}」`).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<button', at);
  return html.slice(start, html.indexOf('>', start) + 1);
}

describe('載入中', () => {
  it('顯示載入中的進度，沒有申請內容與按鈕', () => {
    const html = render({ phase: 'loading' });
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('<button');
    expect(html).not.toContain(PRACTICE);
  });
});

describe('可確認：順序與內容', () => {
  const html = render(ready());

  it('依派工單的順序顯示：業者與統一編號、屋主姓名、地址與建號、三份告知、確認文字、同意句、按鈕', () => {
    const order = [
      '業者',
      PRACTICE,
      '統一編號',
      VIEW.practice.tax_id,
      '屋主姓名（業者代填）',
      VIEW.owner_name,
      '物件地址',
      VIEW.property.address,
      '建號',
      VIEW.property.building_text ?? '',
      NOTICE_TITLE,
      VIEW.transcript_notice.title,
      VIEW.principal_notice.title,
      '確認文字',
      VIEW.statement.sentences[0],
      VIEW.statement.sentences[1],
      VIEW.statement.consent_sentence,
      CONFIRM_BUTTON_LABEL,
      DECLINE_BUTTON_LABEL,
    ].map(escapeHtml);
    let last = -1;
    for (const text of order) {
      const at = html.indexOf(text, last + 1);
      expect(at, `「${text}」應該在前一項之後`).toBeGreaterThan(last);
      last = at;
    }
  });

  it('三份告知的全文完整顯示：代辦告知的每一段、兩份既有告知的整段文字', () => {
    for (const paragraph of VIEW.notice.paragraphs) expect(html).toContain(escapeHtml(paragraph));
    expect(html).toContain(escapeHtml(VIEW.transcript_notice.text));
    expect(html).toContain(escapeHtml(VIEW.principal_notice.text));
  });

  it('既有告知照 API 的文字顯示，不加不刪，現行版沒有草稿標示（MIL-262）', () => {
    expect(VIEW.transcript_notice.text).not.toContain('待法務確認');
    expect(VIEW.principal_notice.text).not.toContain('待法務確認');
    expect(html).not.toContain('待法務確認');
  });

  it('告知不摺疊、不截斷：沒有展開鈕、details、line-clamp', () => {
    expect(html).not.toContain('<details');
    expect(html).not.toMatch(/aria-expanded="/);
    expect(html).not.toContain('line-clamp');
    expect(html).not.toContain('collapse');
  });

  it('資料與文字全部取自 API，改版時畫面跟著走', () => {
    const next = parseView({
      ...apiData(),
      notice: { version: 'proxy-notice-v2', paragraphs: ['新的代辦告知。'] },
      transcript_notice: { version: 3, title: '新的謄本告知', text: '新的謄本告知全文。' },
      statement: { version: 'proxy-statement-v2', sentences: ['新的確認句。'], consent_sentence: '新的同意句。' },
    }) as ProxyConfirmView;
    const changed = render(ready({ view: next }));
    for (const text of ['新的代辦告知。', '新的謄本告知', '新的謄本告知全文。', '新的確認句。', '新的同意句。']) expect(changed).toContain(text);
    expect(changed).not.toContain(VIEW.statement.consent_sentence);
  });

  it('只有一個 h1，沒有後台的選單與任何登入的入口', () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).not.toContain('<nav');
    expect(html).not.toContain('/login');
    expect(ownMarkup(html)).not.toContain('登入');
    expect(ownMarkup(html)).not.toContain('登出');
  });

  it('地址或建號是空的時，不顯示那一列', () => {
    const noBuilding = render(ready({ view: { ...VIEW, property: { address: VIEW.property.address, building_text: null } } }));
    expect(noBuilding).not.toContain('>建號<');
    expect(render(ready())).toContain('>建號<');
    const noAddress = render(ready({ view: { ...VIEW, property: { address: '  ', building_text: '大安段 1 建號' } } }));
    expect(noAddress).not.toContain('物件地址');
  });

  it('不顯示物件是否在平台、核對狀態、別人的申請、連結的期限、謄本', () => {
    const own = ownMarkup(html);
    for (const word of ['已在平台', '平台上', '核對中', '核對未通過', '期限', '有效期', '到期', '過期', '作廢', '另一位', '其他申請']) {
      expect(own, word).not.toContain(word);
    }
  });

  it('用「確認」，不稱電子簽署，不宣稱電子簽章的效力', () => {
    for (const word of ['電子簽署', '簽署完成', '電子簽章', '數位簽章']) {
      expect(html).not.toContain(word);
    }
  });

  it('標題層級不跳級：h1、h2、h3', () => {
    const levels = [...html.matchAll(/<h([1-6])/g)].map((m) => Number(m[1]));
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i += 1) expect(levels[i] - levels[i - 1]).toBeLessThanOrEqual(1);
  });
});

describe('勾選同意句：「確認」才能按', () => {
  it('同意句是一個獨立的勾選框，文字與確認文字分開', () => {
    const html = render(ready());
    expect(html.match(/role="checkbox"/g)).toHaveLength(1);
    expect(html).toContain(escapeHtml(VIEW.statement.consent_sentence));
    const confirmTextBlock = html.slice(html.indexOf('確認文字'), html.indexOf(escapeHtml(VIEW.statement.consent_sentence)));
    expect(confirmTextBlock).toContain(escapeHtml(VIEW.statement.sentences[0]));
    expect(html.indexOf(VIEW.statement.sentences[1])).toBeLessThan(html.indexOf(escapeHtml(VIEW.statement.consent_sentence)));
  });

  it('沒勾選時，「確認」不能按並說明原因，「否認」仍能按', () => {
    const html = render(ready({ consented: false }));
    expect(isDisabled(buttonTag(html, CONFIRM_BUTTON_LABEL))).toBe(true);
    expect(isDisabled(buttonTag(html, DECLINE_BUTTON_LABEL))).toBe(false);
    expect(html).toContain(CONFIRM_GATE_HINT);
    expect(buttonTag(html, CONFIRM_BUTTON_LABEL)).toContain('aria-describedby="proxy-confirm-gate-hint"');
    expect(html).toContain('role="checkbox"');
    expect(html).toContain('aria-checked="false"');
  });

  it('勾選後，「確認」能按，提示消失', () => {
    const html = render(ready({ consented: true }));
    expect(isDisabled(buttonTag(html, CONFIRM_BUTTON_LABEL))).toBe(false);
    expect(isDisabled(buttonTag(html, DECLINE_BUTTON_LABEL))).toBe(false);
    expect(html).not.toContain(CONFIRM_GATE_HINT);
    expect(html).toContain('aria-checked="true"');
  });

  it('兩個按鈕的文字固定', () => {
    expect(CONFIRM_BUTTON_LABEL).toBe('確認');
    expect(DECLINE_BUTTON_LABEL).toBe('否認');
  });

  it('送出確認中：按鈕轉圈而且停用，勾選框與「否認」鎖住', () => {
    const html = render(ready({ consented: true, submitting: true }));
    expect(html).toContain('aria-busy="true"');
    expect(isDisabled(buttonTag(html, CONFIRM_BUTTON_LABEL))).toBe(true);
    expect(isDisabled(buttonTag(html, DECLINE_BUTTON_LABEL))).toBe(true);
    expect(isDisabled(tagOf(html, VIEW.statement.consent_sentence))).toBe(true);
  });
});

describe('否認：頁面內的第二步', () => {
  const second = render(ready({ step: 'decline' }));

  it('第二步說明送出後不能更改，按鈕是「送出否認」與「回上一步」', () => {
    expect(second).toContain(DECLINE_STEP_TITLE);
    expect(second).toContain(DECLINE_STEP_BODY);
    expect(second).toContain(SUBMIT_DECLINE_LABEL);
    expect(second).toContain(BACK_LABEL);
  });

  it('第二步不需要勾選，也沒有「確認」按鈕與同意句', () => {
    expect(isDisabled(buttonTag(second, SUBMIT_DECLINE_LABEL))).toBe(false);
    expect(second).not.toContain('role="checkbox"');
    expect(second).not.toContain(`>${CONFIRM_BUTTON_LABEL}<`);
    expect(second).not.toContain(CONFIRM_GATE_HINT);
  });

  it('第二步的標題接手焦點', () => {
    expect(second).toMatch(/<h2[^>]*tabindex="-1"[^>]*>再確認一次/);
  });

  it('送出中：「回上一步」鎖住，送出鈕轉圈而且停用', () => {
    const html = render(ready({ step: 'decline', submitting: true }));
    expect(isDisabled(buttonTag(html, BACK_LABEL))).toBe(true);
    expect(isDisabled(buttonTag(html, SUBMIT_DECLINE_LABEL))).toBe(true);
    expect(html).toContain('aria-busy="true"');
  });

  it('三份告知與確認文字在第二步仍然顯示', () => {
    expect(second).toContain(escapeHtml(VIEW.transcript_notice.text));
    expect(second).toContain(escapeHtml(VIEW.statement.sentences[0]));
  });
});

describe('送出後', () => {
  it('確認：顯示固定文字，不提物件是否已在平台，也不提核對', () => {
    const html = render({ phase: 'done', outcome: 'confirmed' });
    expect(html).toContain('已記錄你的確認');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('<button');
    expect(html).not.toContain(PRACTICE);
    for (const word of ['平台上', '核對', '完成', '生效', '成立', '帳號']) expect(html).not.toContain(word);
  });

  it('否認：顯示「已記錄你的否認」', () => {
    const html = render({ phase: 'done', outcome: 'declined' });
    expect(html).toContain('已記錄你的否認');
    expect(html).not.toContain('已記錄你的確認');
    expect(DONE_TITLES).toEqual({ confirmed: '已記錄你的確認', declined: '已記錄你的否認', filled: '已記錄你的聯絡資料' });
  });
});

describe('無效的連結：同一個畫面與同一句話', () => {
  const html = render({ phase: 'invalid', message: PROXY_LINK_INVALID_MESSAGE });

  it('顯示 API 回的訊息，沒有申請內容與按鈕', () => {
    expect(html).toContain('連結無法使用');
    expect(html).toContain(PROXY_LINK_INVALID_MESSAGE);
    expect(html).not.toContain('<button');
  });

  it('不透露原因：沒有過期、作廢、已用過、不存在的字樣', () => {
    for (const word of ['過期', '作廢', '已用', '已使用', '不存在', '已確認', '已否認', '期限']) {
      expect(html.replace(PROXY_LINK_INVALID_MESSAGE, '')).not.toContain(word);
    }
  });

  it('送出時才發現連結失效，畫面與載入時發現的完全相同', () => {
    expect(render({ phase: 'invalid', message: PROXY_LINK_INVALID_MESSAGE })).toBe(html);
  });
});

describe('版本過期（409）之後', () => {
  it('重新讀取後，顯示請對方從頭再讀的提示，勾選是空的，確認不能按', () => {
    const html = render(ready({ updated: true }));
    expect(html).toContain(UPDATED_MESSAGE);
    expect(html).toContain('role="alert"');
    expect(isDisabled(buttonTag(html, CONFIRM_BUTTON_LABEL))).toBe(true);
  });

  it('一般的畫面沒有這個提示', () => {
    expect(render(ready())).not.toContain(UPDATED_MESSAGE);
  });
});

describe('暫時失敗：連結仍然有效，能再按一次', () => {
  it('422：顯示 API 的固定訊息，「確認」仍然能按', () => {
    const html = render(ready({ consented: true, error: { message: PROXY_DRAFT_INVALID_MESSAGE } }));
    expect(html).toContain(escapeHtml(PROXY_DRAFT_INVALID_MESSAGE));
    expect(html).toContain('role="alert"');
    expect(isDisabled(buttonTag(html, CONFIRM_BUTTON_LABEL))).toBe(false);
    expect(html).not.toContain('連結無法使用');
  });

  it('503：顯示 API 的固定訊息，「確認」仍然能按', () => {
    const html = render(ready({ consented: true, error: { message: PROXY_STORE_UNAVAILABLE_MESSAGE } }));
    expect(html).toContain(PROXY_STORE_UNAVAILABLE_MESSAGE);
    expect(isDisabled(buttonTag(html, CONFIRM_BUTTON_LABEL))).toBe(false);
  });

  it('否認的第二步失敗：訊息在第二步，送出鈕仍然能按', () => {
    const html = render(ready({ step: 'decline', error: { message: '請稍後再按一次' } }));
    expect(html).toContain('請稍後再按一次');
    expect(isDisabled(buttonTag(html, SUBMIT_DECLINE_LABEL))).toBe(false);
  });

  it('載入失敗：不說是連結的問題，提供重新整理', () => {
    const html = render({ phase: 'failed' });
    expect(html).toContain('暫時無法開啟');
    expect(html).toContain('重新整理頁面');
    expect(html).not.toContain(PROXY_LINK_INVALID_MESSAGE);
  });
});

describe('原始碼的守門', () => {
  const dir = __dirname;
  const files = ['ProxyConfirmScreen.tsx', 'ProxyContactFields.tsx', 'screen-types.ts', 'ProxyConfirmPage.tsx', 'api.ts', 'state.ts', 'texts.ts', '../../app/proxy-confirm/[code]/page.tsx'];
  const sources = files.map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8') }));
  const code = (text: string) => text.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');

  it('不寫 inline style，不寫死色碼', () => {
    for (const { file, text } of sources) {
      expect(code(text), file).not.toMatch(/style=\{/);
      expect(code(text), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });

  it('不載入第三方資源，也不放追蹤', () => {
    for (const { file, text } of sources) {
      expect(code(text), file).not.toMatch(/https?:\/\//);
      expect(code(text), file).not.toMatch(/next\/script|gtag|analytics|pixel/i);
    }
  });

  it('不讀也不寫 cookie 與任何瀏覽器儲存，憑證模式不是 omit', () => {
    const shared = readFileSync(join(dir, '../public-confirm/request.ts'), 'utf8');
    for (const { file, text } of [...sources, { file: 'request.ts', text: shared }]) {
      expect(code(text), file).not.toMatch(/document\.cookie|localStorage|sessionStorage|indexedDB|cookies\(/);
      expect(code(text), file).not.toMatch(/credentials:\s*'omit'/);
    }
    expect(code(shared)).toContain("credentials: 'same-origin'");
  });

  it('頁面不碰別的資料來源：只呼叫 /api/proxy-confirm', () => {
    const api = code(readFileSync(join(dir, 'api.ts'), 'utf8'));
    expect(api.match(/\/api\/[a-z-]+/g)).toEqual(['/api/proxy-confirm']);
  });

  it('頁面加 noindex、nofollow 與 no-referrer', () => {
    const page = readFileSync(join(dir, '../../app/proxy-confirm/[code]/page.tsx'), 'utf8');
    expect(page).toContain('index: false');
    expect(page).toContain('follow: false');
    expect(page).toContain("referrer: 'no-referrer'");
  });

  it('server 端不查碼：頁面只把碼交給 client 元件', () => {
    const page = code(readFileSync(join(dir, '../../app/proxy-confirm/[code]/page.tsx'), 'utf8'));
    expect(page).not.toMatch(/withTx|viewProxyLink|fetch\(/);
  });

  it('畫面文字不寫「電子簽署」', () => {
    for (const { file, text } of sources) expect(code(text), file).not.toMatch(/電子簽署/);
  });
});

describe('屋主填三項（MIL-265）', () => {
  it('委託管理申請：確認之前顯示戶籍地址、通訊地址與聯絡電話三個欄位，業者名稱在說明裡', () => {
    const html = render(ready());
    expect(html).toContain('你的聯絡資料');
    for (const label of ['戶籍地址', '通訊地址', '聯絡電話']) expect(html).toContain(label);
    expect(html).toContain(`${PRACTICE}看得到你填的這三項`);
  });

  it('欄位的錯誤顯示在欄位下，值保留', () => {
    const html = render(ready({ contact: { registeredAddress: '台北市某路 1 號', mailingAddress: '', phone: 'abc' }, contactErrors: { phone: '聯絡電話格式有誤' } }));
    expect(html).toContain('聯絡電話格式有誤');
    expect(html).toContain('台北市某路 1 號');
  });

  it('住宅包租申請沒有這三個欄位', () => {
    const paragraphs = proxyNoticeParagraphsFor(PRACTICE, PROXY_NOTICE_VERSION, 'master_lease');
    const html = render(ready({ view: { ...VIEW, kind: 'master_lease', notice: { ...VIEW.notice, paragraphs } } }));
    expect(html).not.toContain('你的聯絡資料');
    expect(html).not.toContain('戶籍地址');
  });

  it('否認的第二步不顯示三個欄位', () => {
    expect(render(ready({ step: 'decline' }))).not.toContain('你的聯絡資料');
  });

  const contactState = (extra: Partial<Extract<ScreenState, { phase: 'contact' }>> = {}): ScreenState => ({
    phase: 'contact',
    view: parseContactView(contactApiData())!,
    contact: { registeredAddress: '', mailingAddress: '', phone: '' },
    contactErrors: {},
    consented: false,
    submitting: false,
    error: null,
    updated: false,
    ...extra,
  });

  it('補填頁：先顯示新增的告知，再填三項，勾選同意句後才能送出，沒有確認與否認', () => {
    const html = render(contactState());
    expect(html).toContain('補填聯絡資料');
    expect(html).toContain('補填聯絡資料的個資告知');
    for (const line of parseContactView(contactApiData())!.notice.lines) expect(html).toContain(escapeHtml(line));
    expect(html.indexOf('蒐集的目的：')).toBeLessThan(html.indexOf('戶籍地址'));
    for (const label of ['戶籍地址', '通訊地址', '聯絡電話']) expect(html).toContain(label);
    expect(html).toContain('我已讀完上方的告知，同意');
    expect(html).toContain('勾選上面的同意句後，才能按「送出」');
    expect(isDisabled(buttonTag(html, '送出'))).toBe(true);
    expect(html).not.toContain('>確認<');
    expect(html).not.toContain('>否認<');
  });

  it('補填頁：勾選之後送出鈕能按，也沒有提示', () => {
    const html = render(contactState({ consented: true }));
    expect(isDisabled(buttonTag(html, '送出'))).toBe(false);
    expect(html).not.toContain('勾選上面的同意句後');
  });

  it('補填頁：告知版本過期後重新讀取，顯示請從頭再讀的提示', () => {
    expect(render(contactState({ updated: true }))).toContain('告知或確認文字已更新');
  });

  it('確認頁的告知是第三版：委託管理申請顯示三項，住宅包租申請不顯示', () => {
    const management = render(ready());
    expect(management).toContain('蒐集的目的有四項');
    expect(management).toContain('戶籍地址、通訊地址與聯絡電話記載在你與北辰租賃的委託管理契約');
    const other = render(ready({ view: { ...VIEW, kind: 'master_lease', notice: { ...VIEW.notice, paragraphs: proxyNoticeParagraphsFor(PRACTICE, PROXY_NOTICE_VERSION, 'master_lease') } } }));
    expect(other).toContain('蒐集的目的有三項');
    expect(other).not.toContain('戶籍地址');
  });

  it('補填完成的畫面', () => {
    expect(render({ phase: 'done', outcome: 'filled' })).toContain('已記錄你的聯絡資料');
  });
});

describe('官方元件版的畫面（#1537）', () => {
  const html = render(ready({ consented: true }));

  it('告知全文的換行原樣保留：既有告知用 whitespace-pre-line，長字換行', () => {
    expect(html).toMatch(/<p[^>]*whitespace-pre-line[^>]*>/);
    expect(html).toContain(escapeHtml(VIEW.transcript_notice.text));
    expect(html).toMatch(/<p[^>]*break-words/);
  });

  it('標題層級：h1 是頁面標題，區段是 h2，每份告知的標題是 h3', () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html.match(/<h3/g)).toHaveLength(3);
  });

  it('整列可點的核取方塊：同意句整列是標籤，至少 44 px 高，名稱用 aria-labelledby 指到句子', () => {
    expect(html).toMatch(/<label[^>]*min-h-11/);
    expect(html).toMatch(/<button[^>]*role="checkbox"[^>]*aria-labelledby="proxy-confirm-consent-title"/);
    expect(html).toContain('id="proxy-confirm-consent-title"');
  });

  it('按鈕至少 44 px 高，確認是主要按鈕、否認是次要按鈕', () => {
    expect(tagOf(html, CONFIRM_BUTTON_LABEL)).toMatch(/\bmin-h-11\b/);
    expect(tagOf(html, CONFIRM_BUTTON_LABEL)).toContain('data-variant="default"');
    expect(tagOf(html, DECLINE_BUTTON_LABEL)).toContain('data-variant="outline"');
  });

  it('三個聯絡欄位：標籤、必填、提示、autocomplete、type、inputMode 照 mandator-contact-labels 的寫法；提示用 aria-describedby 關聯', () => {
    const phone = html.match(/<input[^>]*id="proxy-contact-phone"[^>]*>/)?.[0] ?? '';
    expect(phone).toContain('type="tel"');
    expect(phone).toMatch(/inputMode="tel"/);
    expect(phone).toContain('autoComplete="tel"');
    expect(phone).toContain('aria-required="true"');
    expect(phone).toContain('aria-describedby="proxy-contact-hint-phone"');
    expect(html).toContain('id="proxy-contact-hint-phone"');
    const address = html.match(/<textarea[^>]*id="proxy-contact-registeredAddress"[^>]*>/)?.[0] ?? '';
    expect(address).toContain('autoComplete="street-address"');
    expect(address).toContain('aria-required="true"');
    expect(html.match(/for="proxy-contact-(registeredAddress|mailingAddress|phone)"/g)).toHaveLength(3);
  });

  it('欄位錯誤：用 aria-describedby 關聯、aria-invalid、role=alert，提示仍在', () => {
    const bad = render(ready({ contactErrors: { phone: '聯絡電話格式有誤' } }));
    const phone = bad.match(/<input[^>]*id="proxy-contact-phone"[^>]*>/)?.[0] ?? '';
    expect(phone).toContain('aria-invalid="true"');
    expect(phone).toMatch(/aria-describedby="proxy-contact-error-phone proxy-contact-hint-phone"/);
    expect(bad).toMatch(/<div[^>]*id="proxy-contact-error-phone"[^>]*role="alert"|<div[^>]*role="alert"[^>]*id="proxy-contact-error-phone"/);
  });

  it('三個聯絡欄位都有 name（前端指引 F2），放在官方的 FieldGroup 裡，欄位之間 gap-6', () => {
    for (const key of ['registeredAddress', 'mailingAddress', 'phone']) expect(html).toMatch(new RegExp(`<(input|textarea)[^>]*name="${key}"`));
    const group = html.match(/<div[^>]*data-slot="field-group"[^>]*>/)?.[0] ?? '';
    expect(group).toMatch(/\bgap-6\b/);
    expect(html.indexOf('data-slot="field-group"')).toBeLessThan(html.indexOf('id="proxy-contact-registeredAddress"'));
  });

  // 送出用原生的送出按鈕（前端指引 F14）。在手機欄位按 Enter 只觸發表單的主要送出，不觸發「否認」或「回上一步」。
  const formOf = (page: string) => page.slice(page.indexOf('<form'), page.indexOf('</form>'));
  const typeOf = (tag: string) => tag.match(/\stype="(\w+)"/)?.[1];

  it('確認：三個欄位、同意句與兩個按鈕在同一個表單，「確認」是送出鈕，「否認」明寫 type=button', () => {
    const form = formOf(html);
    expect(html.match(/<form/g)).toHaveLength(1);
    for (const key of ['registeredAddress', 'mailingAddress', 'phone']) expect(form).toContain(`id="proxy-contact-${key}"`);
    expect(form).toContain('role="checkbox"');
    expect(typeOf(buttonTag(form, CONFIRM_BUTTON_LABEL))).toBe('submit');
    expect(typeOf(buttonTag(form, DECLINE_BUTTON_LABEL))).toBe('button');
    expect(typeOf(html.match(/<button[^>]*role="checkbox"[^>]*>/)?.[0] ?? '')).toBe('button');
    expect(html.match(/type="submit"/g)).toHaveLength(1);
  });

  it('否認的第二步：送出鈕是送出鈕，「回上一步」明寫 type=button', () => {
    const form = formOf(render(ready({ step: 'decline' })));
    expect(typeOf(buttonTag(form, SUBMIT_DECLINE_LABEL))).toBe('submit');
    expect(typeOf(buttonTag(form, BACK_LABEL))).toBe('button');
  });

  it('住宅包租申請：沒有聯絡欄位，確認鈕仍在表單裡', () => {
    const paragraphs = proxyNoticeParagraphsFor(PRACTICE, PROXY_NOTICE_VERSION, 'master_lease');
    const other = render(ready({ consented: true, view: { ...VIEW, kind: 'master_lease', notice: { ...VIEW.notice, paragraphs } } }));
    expect(typeOf(buttonTag(formOf(other), CONFIRM_BUTTON_LABEL))).toBe('submit');
  });

  it('補填頁：欄位、同意句與「送出」在同一個表單，「送出」是送出鈕', () => {
    const state: ScreenState = {
      phase: 'contact',
      view: parseContactView(contactApiData())!,
      contact: { registeredAddress: '', mailingAddress: '', phone: '' },
      contactErrors: {},
      consented: true,
      submitting: false,
      error: null,
      updated: false,
    };
    const page = render(state);
    const form = formOf(page);
    expect(page.match(/<form/g)).toHaveLength(1);
    expect(form).toContain('id="proxy-contact-phone"');
    expect(form).toContain('role="checkbox"');
    expect(typeOf(buttonTag(form, '送出'))).toBe('submit');
  });

  it('三個頁面共用官方外殼；不引用 antd、舊的基礎元件與舊樣式檔', () => {
    for (const file of ['ProxyConfirmScreen.tsx', 'ProxyContactFields.tsx']) {
      const text = readFileSync(join(__dirname, file), 'utf8');
      expect(text, file).not.toMatch(/from '(antd|@ant-design[^']*)'|\.module\.css|PublicScreens'|reui\/ui\//);
      expect(text, file).toContain('official/ui/');
    }
  });
});
