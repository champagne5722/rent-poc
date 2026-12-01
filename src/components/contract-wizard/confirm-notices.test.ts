// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ContractNotice from '@/components/ContractNotice';
import { MANAGEMENT_WIZARD_STEPS, WIZARD_STEPS } from '@/lib/contract-wizard';
import { SEND_BLOCK_TITLE, confirmNoticeItems, type ConfirmNoticeInput } from './confirm-notices';
import WizardFrame from './WizardFrame';

// 確認送簽步驟的合併提示框（#261）與 WizardFrame 收 5 步。

const SEQUENCE = { title: '依序簽署', body: '送簽後依序簽署：委託人、受託人。每位簽完才輪到下一位，全部簽完合約才成立。' };
const BASE: ConfirmNoticeInput = { stepError: null, sendReasons: [], consentNotice: null, reviewCleared: false, renewalNotices: [], sequence: SEQUENCE };
const render = (input: ConfirmNoticeInput) => renderToStaticMarkup(createElement(ContractNotice, { items: confirmNoticeItems(input) }));
const alerts = (html: string) => (html.match(/class="ant-alert /g) ?? []).length;

describe('確認送簽的合併提示框', () => {
  it('只有簽署順序時：一個提示框，標題與內文就是那一項，沒有件數', () => {
    const html = render(BASE);
    expect(alerts(html)).toBe(1);
    expect(html).toContain('依序簽署');
    expect(html).toContain('全部簽完合約才成立');
    expect(html).not.toContain('件事需要處理');
  });

  it('多項時：一個提示框，標題寫件數，每項有小標題；失敗原因與送簽原因在簽署順序之前', () => {
    const html = render({
      ...BASE,
      stepError: '草稿儲存失敗',
      sendReasons: ['請先完成欄位：委託期間迄日', '尚未指派執業人員'],
      reviewCleared: true,
      renewalNotices: [{ seatRuleId: 'seat-1', message: '陳怡君的證書將於 2027-01-01 期滿' }],
    });
    expect(alerts(html)).toBe(1);
    expect(html).toContain('有 5 件事需要處理');
    expect(html).toContain(SEND_BLOCK_TITLE);
    expect(html).toContain('・請先完成欄位：委託期間迄日');
    expect(html).toContain('・尚未指派執業人員');
    expect(html).toContain('內容已改動，請重新記錄交付日');
    expect(html).toContain('換證期限將到');
    expect(html.indexOf('草稿儲存失敗')).toBeLessThan(html.indexOf(SEND_BLOCK_TITLE));
    expect(html.indexOf(SEND_BLOCK_TITLE)).toBeLessThan(html.indexOf('依序簽署'));
  });
});

describe('WizardFrame 收委託管理的 5 步', () => {
  const frame = (steps?: typeof MANAGEMENT_WIZARD_STEPS) =>
    renderToStaticMarkup(
      createElement(WizardFrame, { title: '建立合約', current: 2, steps, draft: 'saved', prev: null, next: null } as Parameters<typeof WizardFrame>[0], createElement('div', null, '內容')),
    );

  it('步驟條有 5 步，標籤依序是範本到確認送簽', () => {
    const html = frame(MANAGEMENT_WIZARD_STEPS);
    expect((html.match(/ant-steps-item-title/g) ?? []).length).toBe(5);
    for (const step of MANAGEMENT_WIZARD_STEPS) expect(html).toContain(step.title);
  });

  it('沒有傳步驟時維持租賃類的 4 步', () => {
    const html = frame();
    expect((html.match(/ant-steps-item-title/g) ?? []).length).toBe(4);
    for (const step of WIZARD_STEPS) expect(html).toContain(step.title);
    expect(html).not.toContain('雙方與期間');
  });
});
