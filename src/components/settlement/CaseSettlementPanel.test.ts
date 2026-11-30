// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import type { SettlementRecord } from '@/lib/case-settlement/types';
import { SETTLEMENT_TEXT } from '@/lib/labels/case-settlement-labels';
import { SettlementPanelBody, type SettlementLoad, type SettlementPanelBodyProps, type SettlementSubmit } from './CaseSettlementPanel';

// 案件詳情的系統外結算區段（MIL-243 畫面段）：能記錄、唯讀顯示、404 不顯示、被轉租案件擋下、錯誤文字。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。欄位檢查在 settlement-form.test.ts，API 在 settlement-api.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

const CASE_ID = '01HZ0000000000000000000001';
const SUBLEASE_A = '01HZ00000000000000000AAAAA';
const SUBLEASE_B = '01HZ00000000000000000BBBBB';

const RECORD: SettlementRecord = {
  id: '01HZ0000000000000000000050',
  caseId: CASE_ID,
  method: 'external',
  settledOn: '2026-11-28',
  note: '押金已在系統外退還\n第二行',
  hasEvidence: true,
  evidenceName: '退款截圖.png',
  evidenceContentType: 'image/png',
  recordedAt: '2026-11-29T03:00:00.000Z',
};

const noSubmit: SettlementSubmit = { busy: false, failure: null, subleases: null, onSubmit: async () => true, onDismissFailure: () => undefined };

function render(load: SettlementLoad, patch: Partial<SettlementPanelBodyProps> = {}): string {
  const props: SettlementPanelBodyProps = { caseId: CASE_ID, caseState: 'settling', load, submit: noSubmit, today: '2026-11-29', ...patch };
  return renderToStaticMarkup(createElement(AntApp, null, createElement(SettlementPanelBody, props)));
}

describe('能記錄', () => {
  const html = render({ status: 'ready', record: null, canClose: true });

  it('顯示表單標題、固定說明與三個欄位', () => {
    expect(html).toContain(SETTLEMENT_TEXT.formTitle);
    expect(html).toContain('押金與款項的結算在系統外完成。這裡只記錄結算日與備註，系統不經手款項。');
    expect(html).toContain(SETTLEMENT_TEXT.settledOn);
    expect(html).toContain(SETTLEMENT_TEXT.note);
    expect(html).toContain(SETTLEMENT_TEXT.evidence);
  });

  it('備註欄提示不要填身分證字號與帳號', () => {
    expect(html).toContain('不要填身分證字號與帳號');
  });

  it('結算日預設今天，上限是今天', () => {
    expect(html).toContain('value="2026-11-29"');
    expect(html).toContain('max="2026-11-29"');
  });

  it('證明檔只收 PDF、JPEG、PNG，欄位名稱照資料段', () => {
    expect(html).toContain('accept="application/pdf,image/jpeg,image/png"');
    expect(html).toContain('name="settledOn"');
    expect(html).toContain('name="note"');
    expect(html).toContain('name="evidence"');
  });

  it('有送出按鈕，欄位錯誤在互動之前不顯示', () => {
    expect(html).toContain(SETTLEMENT_TEXT.submit);
    expect(html).not.toContain('請填備註。');
    expect(html).not.toContain('aria-invalid="true"');
  });

  it('不顯示失敗訊息與轉租案件清單', () => {
    expect(html).not.toContain(SETTLEMENT_TEXT.subleasesTitle);
  });
});

describe('唯讀顯示', () => {
  const html = render({ status: 'ready', record: RECORD, canClose: false }, { caseState: 'closed' });

  it('顯示結算日、備註、方式與記錄時間', () => {
    expect(html).toContain(SETTLEMENT_TEXT.recordTitle);
    expect(html).toContain('2026-11-28');
    expect(html).toContain('押金已在系統外退還');
    expect(html).toContain('系統外結算');
    expect(html).toContain('2026-11-29 11:00');
  });

  it('有證明檔時顯示下載連結，指向 evidence route', () => {
    expect(html).toContain(`href="/api/cases/${CASE_ID}/settlement/evidence"`);
    expect(html).toContain('下載 退款截圖.png');
  });

  it('沒有證明檔時不放連結', () => {
    const none = render({ status: 'ready', record: { ...RECORD, hasEvidence: false, evidenceName: null, evidenceContentType: null }, canClose: false }, { caseState: 'closed' });
    expect(none).not.toContain('/settlement/evidence');
    expect(none).toContain(SETTLEMENT_TEXT.recordNoEvidence);
  });

  it('已有紀錄時不顯示表單', () => {
    expect(html).not.toContain(SETTLEMENT_TEXT.formTitle);
    expect(html).not.toContain('<form');
  });

  it('紀錄存在時，即使 canClose 為 true 也不顯示表單', () => {
    const both = render({ status: 'ready', record: RECORD, canClose: true });
    expect(both).not.toContain('<form');
  });
});

describe('讀不到', () => {
  it('404 或網路失敗：什麼都不顯示', () => {
    const props: SettlementPanelBodyProps = { caseId: CASE_ID, caseState: 'settling', load: { status: 'unavailable' }, submit: noSubmit };
    expect(renderToStaticMarkup(createElement(SettlementPanelBody, props))).toBe('');
  });

  it('載入中：顯示進度，不用 live region', () => {
    const html = render({ status: 'loading' });
    expect(html).toContain('<progress');
    expect(html).not.toContain('aria-live');
  });
});

describe('不能記錄也沒有紀錄', () => {
  it('案件在結算中但呼叫者沒有權限（例如 viewer）：說明誰能記錄，不顯示表單', () => {
    const html = render({ status: 'ready', record: null, canClose: false });
    expect(html).toContain(SETTLEMENT_TEXT.noPermission);
    expect(html).not.toContain('<form');
  });

  it('案件還沒進結算中：說明要等結算中', () => {
    const html = render({ status: 'ready', record: null, canClose: false }, { caseState: 'active' });
    expect(html).toContain(SETTLEMENT_TEXT.notYetSettling);
  });

  it('案件已結案但沒有紀錄：寫明沒有紀錄', () => {
    const html = render({ status: 'ready', record: null, canClose: false }, { caseState: 'closed' });
    expect(html).toContain(SETTLEMENT_TEXT.closedWithoutRecord);
  });
});

describe('被擋下與失敗', () => {
  const ready: SettlementLoad = { status: 'ready', record: null, canClose: true };

  it('被未結束的轉租案件擋下：列出每個轉租案件的連結與總數', () => {
    const html = render(ready, {
      submit: { ...noSubmit, failure: '包租案件底下還有未結束的轉租案件，請先結束這些轉租案件。', subleases: { ids: [SUBLEASE_A, SUBLEASE_B], total: 2 } },
    });
    expect(html).toContain(SETTLEMENT_TEXT.subleasesTitle);
    expect(html).toContain('共 2 筆');
    expect(html).toContain(`href="/cases/${SUBLEASE_A}"`);
    expect(html).toContain(`href="/cases/${SUBLEASE_B}"`);
    expect(html).not.toContain('只列出前');
  });

  it('清單被截斷時寫明只列出幾筆', () => {
    const html = render(ready, { submit: { ...noSubmit, failure: 'x', subleases: { ids: [SUBLEASE_A], total: 130 } } });
    expect(html).toContain('共 130 筆');
    expect(html).toContain('只列出前 1 筆，全部共 130 筆');
  });

  it('被擋下時表單仍在，輸入的欄位不被清空', () => {
    const html = render(ready, { submit: { ...noSubmit, failure: 'x', subleases: { ids: [SUBLEASE_A], total: 1 } } });
    expect(html).toContain('<form');
    expect(html).toContain('value="2026-11-29"');
  });

  it('其他錯誤只顯示在確認視窗內，頁面上不重複，表單仍在', () => {
    const html = render(ready, { submit: { ...noSubmit, failure: '案件目前不在結算中，不能記錄。請重新整理頁面確認案件狀態。' } });
    expect(html).not.toContain('案件目前不在結算中');
    expect(html).toContain('<form');
    expect(html).not.toContain(SETTLEMENT_TEXT.subleasesTitle);
  });
});
