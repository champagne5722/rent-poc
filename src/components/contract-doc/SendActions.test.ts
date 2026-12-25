// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SEND_TEXT } from '@/lib/labels/contract-send-labels';
import { SendBlockersNote, SendConfirmSummary } from './SendActions';

// 送簽的確認內容與缺項說明（#945）。送簽後合約不能再改（ADR-0006），所以確認視窗要寫明後果、合約名稱與簽署順序。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('SendConfirmSummary', () => {
  const html = renderToStaticMarkup(
    createElement(SendConfirmSummary, {
      documentName: '住宅租賃契約',
      signers: [
        { order: 1, role: '承租人', name: '林小華' },
        { order: 2, role: '出租人', name: '陳大明' },
        { order: 3, role: '執業人員', name: null },
      ],
      method: 'online',
    }),
  );

  it('列出合約名稱，與依簽署順序的有序清單：序號、稱謂、姓名', () => {
    const t = text(html);
    expect(t).toContain('住宅租賃契約');
    expect(html).toMatch(/<ol\b/);
    expect(t.indexOf('承租人')).toBeLessThan(t.indexOf('出租人'));
    expect(t.indexOf('出租人')).toBeLessThan(t.indexOf('執業人員'));
    expect(t).toContain('林小華');
    expect(t).toContain('陳大明');
  });

  it('姓名在送簽時才決定的簽署人（執業人員）寫明由送簽時指派，不留空白', () => {
    expect(text(html)).toContain(SEND_TEXT.assignedAtSend);
  });

  it('紙本簽署：寫明列印簽章、之後上傳掃描檔，平台不寄通知', () => {
    const paper = renderToStaticMarkup(createElement(SendConfirmSummary, { documentName: '住宅租賃契約', signers: [], method: 'paper' }));
    expect(text(paper)).toContain(SEND_TEXT.methodHeading);
    expect(text(paper)).toContain('紙本簽署');
    expect(text(paper)).toContain('上傳掃描檔');
    expect(text(html)).toContain('線上簽署');
  });

  it('簽署人清單是空的（規則算不出來）時不畫空清單', () => {
    const empty = renderToStaticMarkup(createElement(SendConfirmSummary, { documentName: '住宅租賃契約', signers: [], method: 'online' }));
    expect(empty).not.toMatch(/<ol\b/);
  });
});

describe('SendBlockersNote', () => {
  it('列出還差的項目，一項一條；沒有缺項時不畫', () => {
    const html = renderToStaticMarkup(createElement(SendBlockersNote, { blockers: ['租金還沒填', '請先記錄交付契約全文的日期'] }));
    expect(text(html)).toContain('送簽前還差');
    expect((html.match(/<li\b/g) ?? []).length).toBe(2);
    expect(renderToStaticMarkup(createElement(SendBlockersNote, { blockers: [] }))).toBe('');
  });
});

describe('確認視窗的文字', () => {
  it('寫明不可逆的後果與下一步；確認鈕寫動作本身，不寫「確定」', () => {
    expect(SEND_TEXT.warning).toContain('不能再修改');
    expect(SEND_TEXT.warning).toContain('撤回');
    expect(SEND_TEXT.confirm).toBe('確認送簽');
    expect(SEND_TEXT.cancel).toBe('取消');
  });
});

describe('SendBlockersNote 的「繼續編輯」連結（#949）', () => {
  const render = (links: (string | null)[]) => renderToStaticMarkup(createElement(SendBlockersNote, { blockers: ['租金還沒填', '簽署順序算不出來'], links }));

  it('有連結的缺項在同一列放「繼續編輯」，連到對應欄位', () => {
    const html = render(['/contracts/C1/edit#f-rent', null]);
    expect(html).toContain('href="/contracts/C1/edit#f-rent"');
    expect(text(html)).toContain('繼續編輯');
    expect((html.match(/href=/g) ?? []).length).toBe(1);
  });

  it('連結有完整的名稱，讀螢幕的人知道是哪一項', () => {
    expect(render(['/contracts/C1/edit#f-rent', null])).toContain('aria-label="繼續編輯：租金還沒填"');
  });

  it('沒給連結時維持原本只列文字', () => {
    const html = renderToStaticMarkup(createElement(SendBlockersNote, { blockers: ['租金還沒填'] }));
    expect(html).not.toContain('href=');
  });
});

describe('SendBlockersNote 的連結文字寫去處（#1116）', () => {
  it('出租權源連到物件頁寫「查看物件」，不動產說明書連到案件頁寫「前往案件」；沒給文字時是「繼續編輯」', () => {
    const html = renderToStaticMarkup(
      createElement(SendBlockersNote, {
        blockers: ['物件尚未通過平台的文件核對', '請先完成不動產說明書的簽署', '租金還沒填'],
        links: ['/properties/P1', '/cases/K1', '/contracts/C1/edit#f-rent'],
        linkLabels: ['查看物件', '前往案件', null],
      }),
    );
    expect(html).toContain('href="/properties/P1"');
    expect(html).toContain('aria-label="查看物件：物件尚未通過平台的文件核對"');
    expect(html).toContain('aria-label="前往案件：請先完成不動產說明書的簽署"');
    expect(html).toContain('aria-label="繼續編輯：租金還沒填"');
  });
});

describe('SendBlockersNote：沒有連結的項目寫明找誰處理（#1167）', () => {
  it('owners 有值時寫在該項後面，沒有值的不寫', () => {
    const html = renderToStaticMarkup(createElement(SendBlockersNote, { blockers: ['尚未指派執業人員', '租金還沒填'], links: [null, '/contracts/C1/edit#f-rent'], owners: ['執業人員或所屬組織的管理者', null] }));
    expect(text(html)).toContain('請洽執業人員或所屬組織的管理者處理');
    expect(text(html).match(/請洽/g)).toHaveLength(1);
  });
});
