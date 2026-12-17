// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PAPER_LINK_INVALID_MESSAGE } from '@/lib/paper-signing/texts';
import type { ConfirmationView } from './api';
import ConfirmScreen, {
  ACKNOWLEDGE_LABEL,
  CONFIRM_BUTTON_LABEL,
  DECLINE_BUTTON_LABEL,
  DONE_TITLES,
  formatSignedOn,
  SCAN_UNAVAILABLE_HINT,
  type Review,
  type ScreenHandlers,
  type ScreenState,
} from './ConfirmScreen';

// 紙本簽署確認頁的畫面（MIL-250 畫面段乙，驗收 6 到 10）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查文字與狀態。
// 五種狀態各有一組測試：載入、有效（含再確認一次）、無效、送出後、錯誤。

const CODE = 'A'.repeat(43);

const VIEW: ConfirmationView = {
  practice_name: '北辰租賃',
  document_name: '住宅租賃契約書',
  party_a: { title: '出租人', name: '林屋主' },
  party_b: { title: '承租人', name: '王小明' },
  property_address: '台北市大安區和平東路二段 100 號',
  signed_on: '2026-11-01',
  seat_title: '承租人',
  notice: {
    version: 'paper-notice-v1',
    paragraphs: ['這份契約由北辰租賃蒐集你的個人資料。', '蒐集的目的是履行北辰租賃與你之間的契約。'],
  },
  statement: { version: 'paper-statement-v1', text: '契約上的簽名是我本人簽署，或我承認並同意受此契約拘束。' },
};

const handlers: ScreenHandlers = {
  onAcknowledge: () => undefined,
  onStart: () => undefined,
  onReason: () => undefined,
  onBack: () => undefined,
  onSubmit: () => undefined,
  onReload: () => undefined,
};

const render = (state: ScreenState, code = CODE) => renderToStaticMarkup(createElement(ConfirmScreen, { code, state, handlers }));

const ready = (extra: Partial<Extract<ScreenState, { phase: 'ready' }>> = {}): ScreenState => ({
  phase: 'ready',
  view: VIEW,
  acknowledged: false,
  review: null,
  ...extra,
});

const review = (extra: Partial<Review> = {}): Review => ({ answer: 'confirmed', reason: '', submitting: false, error: null, ...extra });

/** 找出某個按鈕的開頭標籤。按鈕的文字在標籤之後，所以從標籤的結尾往回找最近的 <button。 */
function buttonTag(html: string, label: string): string {
  const at = html.indexOf(label);
  expect(at, `找不到按鈕「${label}」`).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<button', at);
  return html.slice(start, html.indexOf('>', start) + 1);
}

describe('載入中', () => {
  it('顯示載入中的進度，沒有契約內容與按鈕', () => {
    const html = render({ phase: 'loading' });
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('<button');
    expect(html).not.toContain(VIEW.practice_name);
  });
});

describe('有效的連結：順序與內容', () => {
  const html = render(ready());

  it('依派工單的順序顯示：文件名、業者、雙方、地址、簽署日、稱謂、個資告知、掃描檔、確認文字、按鈕', () => {
    const order = [
      VIEW.document_name,
      '業者',
      VIEW.party_a.title,
      VIEW.party_b.title,
      '租賃標的地址',
      '簽署日',
      `你是這份契約的${VIEW.seat_title}。`,
      '個人資料告知',
      ACKNOWLEDGE_LABEL,
      '契約掃描檔',
      VIEW.statement.text,
      CONFIRM_BUTTON_LABEL,
      DECLINE_BUTTON_LABEL,
    ];
    let last = -1;
    for (const text of order) {
      const at = html.indexOf(text, last + 1);
      expect(at, `「${text}」應該在前一項之後`).toBeGreaterThan(last);
      last = at;
    }
  });

  it('資料與文字全部取自 API：業者名稱、雙方姓名、告知全文、確認文字', () => {
    for (const text of [VIEW.practice_name, VIEW.party_a.name, VIEW.party_b.name, VIEW.property_address, ...VIEW.notice.paragraphs, VIEW.statement.text]) {
      expect(html).toContain(text);
    }
  });

  it('簽署日寫成年月日', () => {
    expect(html).toContain('2026 年 11 月 1 日');
    expect(formatSignedOn('2026-11-01')).toBe('2026 年 11 月 1 日');
    expect(formatSignedOn('不是日期')).toBe('不是日期');
  });

  it('只有一個 h1，沒有後台的選單與任何登入的入口', () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).not.toContain('<nav');
    expect(html).not.toContain('/login');
    expect(html).not.toContain('登入');
    expect(html).not.toContain('登出');
  });

  it('租賃標的地址是空字串時，不顯示這一列', () => {
    const noAddress = render(ready({ view: { ...VIEW, property_address: '' } }));
    expect(noAddress).not.toContain('租賃標的地址');
    expect(render(ready({ view: { ...VIEW, property_address: '   ' } }))).not.toContain('租賃標的地址');
  });

  it('雙方的稱謂與姓名用 API 回的值，不寫死', () => {
    const swapped = render(ready({ view: { ...VIEW, party_a: { title: '包租業者', name: '甲公司' }, seat_title: '包租業者' } }));
    expect(swapped).toContain('包租業者');
    expect(swapped).toContain('甲公司');
    expect(swapped).toContain('你是這份契約的包租業者。');
  });

  it('個資告知與確認文字改版時，畫面跟著 API 的文字走', () => {
    const next = render(
      ready({ view: { ...VIEW, notice: { version: 'paper-notice-v2', paragraphs: ['新的告知。'] }, statement: { version: 'paper-statement-v2', text: '新的確認文字。' } } }),
    );
    expect(next).toContain('新的告知。');
    expect(next).toContain('新的確認文字。');
    expect(next).not.toContain(VIEW.statement.text);
  });

  it('不顯示物件是否在平台、合約或物件的編號、別的對方的資料、連結的期限', () => {
    for (const word of ['平台上', '編號', '期限', '有效期', '到期', '失效', '過期', '另一位', '其他對方', '合約已完成', '已簽署完成']) {
      expect(html).not.toContain(word);
    }
  });

  it('用「確認」，不稱電子簽署，不宣稱電子簽章的效力', () => {
    for (const word of ['電子簽署', '簽署完成', '電子簽章', '數位簽章']) {
      expect(html).not.toContain(word);
    }
  });
});

describe('個資告知勾選：兩個按鈕才能按', () => {
  it('沒勾選時，兩個按鈕都不能按，並說明原因', () => {
    const html = render(ready({ acknowledged: false }));
    expect(buttonTag(html, CONFIRM_BUTTON_LABEL)).toContain('disabled');
    expect(buttonTag(html, DECLINE_BUTTON_LABEL)).toContain('disabled');
    expect(html).toContain(`勾選「${ACKNOWLEDGE_LABEL}」後，才能按下按鈕。`);
    expect(buttonTag(html, CONFIRM_BUTTON_LABEL)).toContain('aria-describedby="paper-confirm-gate-hint"');
  });

  it('勾選後，兩個按鈕都能按，提示消失', () => {
    const html = render(ready({ acknowledged: true }));
    expect(buttonTag(html, CONFIRM_BUTTON_LABEL)).not.toContain('disabled');
    expect(buttonTag(html, DECLINE_BUTTON_LABEL)).not.toContain('disabled');
    expect(html).not.toContain('才能按下按鈕');
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
  });

  it('兩個按鈕的文字固定', () => {
    expect(CONFIRM_BUTTON_LABEL).toBe('這是我簽的契約');
    expect(DECLINE_BUTTON_LABEL).toBe('我沒有簽這份契約');
  });
});

describe('掃描檔的連結', () => {
  const html = render(ready());

  it('用新分頁開啟同網域的 /api/paper-confirm/<碼>/scan，碼不會帶到別的網域', () => {
    const tag = html.match(/<a [^>]*>/)?.[0] ?? '';
    expect(tag).toContain(`href="/api/paper-confirm/${CODE}/scan"`);
    expect(tag).toContain('target="_blank"');
    expect(tag).toContain('rel="noopener noreferrer"');
    expect(html).not.toMatch(/https?:\/\//);
  });

  it('固定顯示打不開時的一句話，不說明原因', () => {
    expect(html).toContain(SCAN_UNAVAILABLE_HINT);
    expect(SCAN_UNAVAILABLE_HINT).toBe('掃描檔打不開時，請向業者索取新的連結。');
  });

  it('碼放進連結前會編碼', () => {
    expect(render(ready(), 'a/b?c')).toContain('href="/api/paper-confirm/a%2Fb%3Fc/scan"');
  });
});

describe('再確認一次', () => {
  it('確認：顯示確認文字，說明送出後不能更改，按鈕是「送出確認」與「回上一步」', () => {
    const html = render(ready({ acknowledged: true, review: review({ answer: 'confirmed' }) }));
    expect(html).toContain('再確認一次');
    expect(html).toContain(`你要記錄「${CONFIRM_BUTTON_LABEL}」嗎？送出後不能更改。`);
    expect(html).toContain('送出確認');
    expect(html).toContain('回上一步');
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain(DECLINE_BUTTON_LABEL);
  });

  it('否認：能選填原因，200 字以內', () => {
    const html = render(ready({ acknowledged: true, review: review({ answer: 'declined', reason: '我沒有簽' }) }));
    expect(html).toContain(`你要記錄「${DECLINE_BUTTON_LABEL}」嗎？送出後不能更改。`);
    expect(html).toContain('原因（選填，200 字以內）');
    expect(html).toMatch(/<textarea[^>]*maxLength="200"/);
    expect(html).toContain('我沒有簽');
    expect(html).toContain('送出否認');
  });

  it('原因欄有看得見的標籤，並與欄位關聯', () => {
    const html = render(ready({ acknowledged: true, review: review({ answer: 'declined' }) }));
    expect(html).toContain('for="paper-confirm-reason"');
    expect(html).toContain('id="paper-confirm-reason"');
  });

  it('送出中：回上一步與原因欄不能動，勾選框也鎖住', () => {
    const html = render(ready({ acknowledged: true, review: review({ answer: 'declined', submitting: true }) }));
    expect(buttonTag(html, '回上一步')).toContain('disabled');
    expect(html).toMatch(/<textarea[^>]*disabled/);
    expect(html).toMatch(/<input[^>]*disabled[^>]*type="checkbox"/);
    expect(html).toContain('ant-btn-loading');
  });
});

describe('送出後', () => {
  it('確認：顯示「已記錄你的確認」，不顯示契約是否已完成', () => {
    const html = render({ phase: 'done', outcome: 'confirmed' });
    expect(html).toContain('已記錄你的確認');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('<button');
    expect(html).not.toContain(VIEW.practice_name);
    for (const word of ['完成', '生效', '另一位', '其他對方']) expect(html).not.toContain(word);
  });

  it('否認：顯示「已記錄你的否認」', () => {
    const html = render({ phase: 'done', outcome: 'declined' });
    expect(html).toContain('已記錄你的否認');
    expect(html).not.toContain('已記錄你的確認');
    expect(DONE_TITLES).toEqual({ confirmed: '已記錄你的確認', declined: '已記錄你的否認' });
  });
});

describe('無效的連結：同一個畫面與同一句話', () => {
  const html = render({ phase: 'invalid', message: PAPER_LINK_INVALID_MESSAGE });

  it('顯示 API 回的訊息，沒有契約內容與按鈕', () => {
    expect(html).toContain('連結無法使用');
    expect(html).toContain(PAPER_LINK_INVALID_MESSAGE);
    expect(html).not.toContain('<button');
  });

  it('不透露原因：沒有過期、作廢、已用過、不存在的字樣', () => {
    for (const word of ['過期', '作廢', '已用', '已使用', '不存在', '已有結果', '期限']) {
      expect(html.replace(PAPER_LINK_INVALID_MESSAGE, '')).not.toContain(word);
    }
  });

  it('送出時才發現連結失效，畫面與載入時發現的完全相同', () => {
    expect(render({ phase: 'invalid', message: PAPER_LINK_INVALID_MESSAGE })).toBe(html);
  });
});

describe('錯誤', () => {
  it('409：顯示 API 的訊息並提供重新整理頁面的按鈕', () => {
    const html = render(
      ready({ acknowledged: true, review: review({ error: { kind: 'stale', message: '個資告知已更新，請重新整理頁面並閱讀後再回答' } }) }),
    );
    expect(html).toContain('個資告知已更新，請重新整理頁面並閱讀後再回答');
    expect(html).toContain('重新整理頁面');
    expect(html).toContain('role="alert"');
  });

  it('500：顯示 API 的訊息，不顯示重新整理，送出按鈕仍然能按', () => {
    const html = render(
      ready({ acknowledged: true, review: review({ error: { kind: 'retry', message: '處理時發生錯誤，請稍後再按一次' } }) }),
    );
    expect(html).toContain('處理時發生錯誤，請稍後再按一次');
    expect(html).not.toContain('重新整理頁面');
    expect(buttonTag(html, '送出確認')).not.toContain('disabled');
  });

  it('載入失敗：不說是連結的問題，提供重新整理', () => {
    const html = render({ phase: 'failed' });
    expect(html).toContain('暫時無法開啟');
    expect(html).toContain('重新整理頁面');
    expect(html).not.toContain(PAPER_LINK_INVALID_MESSAGE);
  });
});

describe('原始碼的守門', () => {
  const dir = __dirname;
  const sources = ['ConfirmScreen.tsx', 'ConfirmPage.tsx', 'api.ts', 'state.ts', '../../app/confirm/[code]/page.tsx'].map((file) => ({
    file,
    text: readFileSync(join(dir, file), 'utf8'),
  }));
  const code = (text: string) => text.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');

  it('不寫 inline style，不寫死色碼', () => {
    for (const { file, text } of sources) {
      expect(code(text), file).not.toMatch(/style=\{/);
      expect(code(text), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    expect(readFileSync(join(dir, 'ConfirmScreen.module.css'), 'utf8')).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('不載入第三方資源，也不放追蹤', () => {
    for (const { file, text } of sources) {
      expect(code(text), file).not.toMatch(/https?:\/\//);
      expect(code(text), file).not.toMatch(/next\/script|gtag|analytics|pixel/i);
    }
  });

  it('頁面不碰別的資料來源：只呼叫 /api/paper-confirm', () => {
    const api = code(readFileSync(join(dir, 'api.ts'), 'utf8'));
    expect(api.match(/\/api\/[a-z-]+/g)).toEqual(['/api/paper-confirm']);
  });

  it('頁面加 noindex、nofollow 與 no-referrer', () => {
    const page = readFileSync(join(dir, '../../app/confirm/[code]/page.tsx'), 'utf8');
    expect(page).toContain('index: false');
    expect(page).toContain('follow: false');
    expect(page).toContain("referrer: 'no-referrer'");
  });
});
