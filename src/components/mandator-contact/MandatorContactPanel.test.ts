// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import { MANDATOR_CONTACT_FIELD_LABELS, MANDATOR_CONTACT_TEXT } from '@/lib/labels/mandator-contact-labels';
import { MANDATOR_CONTACT_REVIEW_NOTE } from '@/lib/labels/review-period-labels';
import { MANDATOR_NOTICE_TEXT } from '@/lib/mandator-notice-choice';
import type { MandatorContactView } from '@/lib/mandator-contact-rules';
import { MandatorContactPanelBody, type Feedback, type PanelLoad } from './MandatorContactPanel';

// 委託人資料卡的畫面（MIL-212 畫面段乙）：能填、已填、唯讀、讀不到不顯示、存檔回饋。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。API 呼叫在 mandator-contact-api.test.ts。

const EMPTY: MandatorContactView = { contactFilled: false, editable: true, contact: { registeredAddress: '', mailingAddress: '', phone: '' }, notice: { applicable: true, choice: null } };
const FILLED: MandatorContactView = {
  contactFilled: true,
  editable: true,
  notice: { applicable: true, choice: { email: true, platform: false, chosenAt: '2026-12-24T02:30:00.000Z' } },
  contact: { registeredAddress: '台北市中正區仁愛路一段 1 號', mailingAddress: '新北市板橋區文化路一段 2 號', phone: '0912-345-678' },
};

function render(load: PanelLoad, feedback: Feedback = null, saving = false) {
  return renderToStaticMarkup(createElement(AntApp, null, createElement(MandatorContactPanelBody, { load, saving, feedback, onSave: vi.fn() })));
}

describe('委託人資料卡', () => {
  it('讀不到身分（404）時什麼都不畫，也沒有提示', () => {
    const html = render({ status: 'hidden' });
    expect(html).toBe(renderToStaticMarkup(createElement(AntApp, null)));
    expect(html).not.toContain(MANDATOR_CONTACT_TEXT.title);
  });

  it('載入中不畫卡片，避免非委託人看到閃一下', () => {
    expect(render({ status: 'loading' })).not.toContain(MANDATOR_CONTACT_TEXT.title);
  });

  it('伺服器暫時出錯時顯示固定說明', () => {
    expect(render({ status: 'error' })).toContain(MANDATOR_CONTACT_TEXT.loadFailed);
  });

  it('還沒填：顯示三個欄位、儲存按鈕與未填標籤', () => {
    const html = render({ status: 'ready', view: EMPTY });
    for (const label of Object.values(MANDATOR_CONTACT_FIELD_LABELS)) expect(html).toContain(label);
    expect(html).toContain(MANDATOR_CONTACT_TEXT.title);
    expect(html).toContain(MANDATOR_CONTACT_TEXT.unfilledTag);
    // antd 在兩個中文字的按鈕文字中間補一個空格
    expect(html).toMatch(/儲\s?存/);
    expect(html).toContain('type="submit"');
    expect(html).toContain(MANDATOR_CONTACT_TEXT.editableNote);
    // 委託人改聯絡資料會清空交付日（MIL-242），表單提示業者要重新記錄
    expect(html).toContain(MANDATOR_CONTACT_REVIEW_NOTE);
    expect(html).not.toContain('甲方');
  });

  it('欄位有具體的 autocomplete，且不是 off', () => {
    const html = render({ status: 'ready', view: EMPTY });
    expect(html.match(/autocomplete="street-address"/gi)).toHaveLength(2);
    expect(html).toMatch(/autocomplete="tel"/i);
    expect(html).not.toMatch(/autocomplete="off"/i);
    expect(html).toMatch(/type="tel"/);
  });

  it('已填：輸入框帶入現值，標籤是已填寫', () => {
    const html = render({ status: 'ready', view: FILLED });
    expect(html).toContain(FILLED.contact.registeredAddress);
    expect(html).toContain(FILLED.contact.mailingAddress);
    expect(html).toContain(FILLED.contact.phone);
    expect(html).toContain(MANDATOR_CONTACT_TEXT.filledTag);
  });

  it('合約已送出簽署：唯讀顯示現值，沒有輸入框與儲存按鈕', () => {
    const html = render({ status: 'ready', view: { ...FILLED, editable: false } });
    expect(html).toContain(FILLED.contact.phone);
    expect(html).toContain(MANDATOR_CONTACT_TEXT.readOnlyNoteWithNotice);
    expect(html).not.toContain(MANDATOR_CONTACT_REVIEW_NOTE);
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('type="submit"');
  });

  it('唯讀且沒填的欄位顯示「尚未填寫」', () => {
    expect(render({ status: 'ready', view: { ...EMPTY, editable: false } })).toContain(MANDATOR_CONTACT_TEXT.empty);
  });

  it('存檔成功：在 role=status 的區域顯示已儲存', () => {
    expect(render({ status: 'ready', view: FILLED }, { kind: 'saved' })).toMatch(/role="status"[^>]*>已儲存</);
  });

  it('沒有回饋時 role=status 區域是空的', () => {
    expect(render({ status: 'ready', view: FILLED })).toMatch(/role="status"[^>]*><\/p>/);
  });

  it('存檔失敗：顯示固定錯誤，輸入的值還在', () => {
    const html = render({ status: 'ready', view: FILLED }, { kind: 'error', message: MANDATOR_CONTACT_TEXT.saveFailed });
    expect(html).toContain(MANDATOR_CONTACT_TEXT.saveFailed);
    expect(html).toContain(FILLED.contact.phone);
  });

  describe('電子通知的同意（#1321）', () => {
    it('能填時：兩項各有同意與不同意可選，說明寫在選項之前，必填', () => {
      const html = render({ status: 'ready', view: EMPTY });
      expect(html).toContain(MANDATOR_NOTICE_TEXT.title);
      expect(html).toContain(MANDATOR_NOTICE_TEXT.intro);
      expect(html).toContain(MANDATOR_NOTICE_TEXT.email);
      expect(html).toContain(MANDATOR_NOTICE_TEXT.platform);
      expect(html.match(/type="radio"/g)).toHaveLength(4);
      // 還沒選：沒有預先選好的選項
      expect(html).not.toMatch(/type="radio"[^>]*checked/);
      expect(html.indexOf(MANDATOR_NOTICE_TEXT.title)).toBeLessThan(html.indexOf('type="submit"'));
    });

    it('走查的找法對得上（#1321 修正輪）：欄位的 label 指向輸入框、兩組單選有名稱、每個選項的名稱是同意或不同意', () => {
      const html = render({ status: 'ready', view: EMPTY });
      for (const [id, label] of [['registeredAddress', '戶籍地址'], ['mailingAddress', '通訊地址'], ['phone', '聯絡電話']]) {
        expect(html).toMatch(new RegExp(`<label for="${id}"[^>]*>${label}</label>`));
        expect(html).toMatch(new RegExp(`<(input|textarea)[^>]*id="${id}"`));
      }
      for (const name of [MANDATOR_NOTICE_TEXT.email, MANDATOR_NOTICE_TEXT.platform]) {
        expect(html).toMatch(new RegExp(`role="radiogroup"[^>]*aria-label="${name}"|aria-label="${name}"[^>]*role="radiogroup"`));
      }
      // 選項：原生 radio 包在 label 裡，label 的文字就是選項的名稱
      expect(html.match(/<label class="[^"]*ant-radio-wrapper[^"]*"[^>]*>.*?<input[^>]*type="radio"[^>]*>.*?<span[^>]*>同意<\/span><\/label>/g)).toHaveLength(2);
      expect(html.match(/<label class="[^"]*ant-radio-wrapper[^"]*"[^>]*>.*?<input[^>]*type="radio"[^>]*>.*?<span[^>]*>不同意<\/span><\/label>/g)).toHaveLength(2);
      expect(render({ status: 'ready', view: EMPTY }, { kind: 'saved' })).toMatch(/role="status"[^>]*>已儲存</);
    });

    it('選過：帶入選擇', () => {
      const html = render({ status: 'ready', view: FILLED });
      expect(html.match(/type="radio"[^>]*checked|checked[^>]*type="radio"/g)).toHaveLength(2);
    });

    it('唯讀：顯示選擇與選擇時間，沒有選項', () => {
      const html = render({ status: 'ready', view: { ...FILLED, editable: false } });
      expect(html).toContain(MANDATOR_NOTICE_TEXT.email);
      expect(html).toContain(MANDATOR_NOTICE_TEXT.agree);
      expect(html).toContain(MANDATOR_NOTICE_TEXT.chosenAt);
      expect(html).not.toContain('type="radio"');
    });

    it('三項填了、還沒選：標籤是尚未填寫', () => {
      expect(render({ status: 'ready', view: { ...FILLED, notice: { applicable: true, choice: null } } })).toContain(MANDATOR_CONTACT_TEXT.unfilledTag);
    });

    it('這份合約不問（代辦帳號、舊範本）：不顯示這一題', () => {
      const html = render({ status: 'ready', view: { ...EMPTY, notice: { applicable: false, choice: null } } });
      expect(html).not.toContain(MANDATOR_NOTICE_TEXT.title);
    });
  });
});
