// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { UNSETTLED_REASON_PRIVACY_HINT, type SettlementRecord } from '@/lib/case-settlement/types';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import { casePanes } from '../case-panes';
import { SettlementBody, type CloseSubmit, type SettlementLoad } from './CaseSettlement';

// 新版案件詳情「結算」頁籤（#1043，R2）：什麼時候顯示表單與未結原因欄、提示、確認與錯誤。API 的形狀在 settlement-api.test.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const submit = (over: Partial<CloseSubmit> = {}): CloseSubmit => ({ busy: false, failure: null, subleases: null, reasonRequiredByServer: false, onSubmit: async () => true, ...over });
const render = (load: SettlementLoad, over: { caseState?: string; submit?: CloseSubmit; notice?: string } = {}) =>
  renderToStaticMarkup(createElement(SettlementBody, { caseId: 'C1', caseState: over.caseState ?? 'settling', load, submit: over.submit ?? submit(), today: '2026-12-21', notice: over.notice }));

const RECORD: SettlementRecord = { id: 'R1', caseId: 'C1', method: 'external', settledOn: '2026-12-20', note: '押金已退還', hasEvidence: false, evidenceName: null, evidenceContentType: null, recordedAt: '2026-12-20T03:00:00.000Z' };

describe('表單', () => {
  it('押金餘額是 0：沒有未結原因欄', () => {
    const html = render({ status: 'ready', record: null, canClose: true, unsettledReasonRequired: false });
    expect(html).toContain('name="settledOn"');
    expect(html).toContain('name="note"');
    expect(html).not.toContain('name="unsettledReason"');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>記錄並結案<\/button>/);
  });

  it('押金餘額不是 0：有必填的未結原因欄，旁邊顯示不可刪除與不要填個資的提示', () => {
    const html = render({ status: 'ready', record: null, canClose: true, unsettledReasonRequired: true });
    expect(html).toContain('name="unsettledReason"');
    expect(html).toMatch(/<textarea[^>]*name="unsettledReason"[^>]*aria-required="true"/);
    expect(html).toContain(UNSETTLED_REASON_PRIVACY_HINT);
    expect(text(html)).toContain('押金餘額不是 0');
    expect(text(html)).toContain('0／200 字');
  });

  it('讀取後伺服器才要求未結原因（422）：補顯示這一欄', () => {
    const html = render({ status: 'ready', record: null, canClose: true, unsettledReasonRequired: false }, { submit: submit({ reasonRequiredByServer: true, failure: '押金餘額不是 0，請填未結原因。' }) });
    expect(html).toContain('name="unsettledReason"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('押金餘額不是 0，請填未結原因。');
  });

  it('失敗訊息與被擋下的轉租案件清單顯示在表單上方', () => {
    const html = render({ status: 'ready', record: null, canClose: true }, { submit: submit({ failure: '包租案件底下還有未結束的轉租案件，請先結束這些轉租案件。', subleases: { ids: ['01HZ0000000000000000000001'], total: 3 } }) });
    expect(text(html)).toContain('底下還有未結束的轉租案件');
    expect(text(html)).toContain('共 3 筆');
    expect(html).toContain('href="/cases/01HZ0000000000000000000001"');
  });

  it('送出中：按鈕停用', () => {
    expect(render({ status: 'ready', record: null, canClose: true }, { submit: submit({ busy: true }) })).toMatch(/<button[^>]*disabled=""[^>]*>記錄並結案<\/button>/);
  });
});

describe('其他狀態', () => {
  it('讀取中與讀不到：寫狀態，沒有表單', () => {
    expect(text(render({ status: 'loading' }))).toContain('正在載入系統外結算');
    const html = render({ status: 'unavailable' });
    expect(text(html)).toContain('目前無法操作');
    expect(html).not.toContain('<form');
  });
  it('沒有寫入權限：說明只有主辦組織的管理員與業務人員能記錄', () => {
    const html = render({ status: 'ready', record: null, canClose: false });
    expect(text(html)).toContain('只有主辦組織的管理員與業務人員能記錄系統外結算');
    expect(html).not.toContain('<form');
  });
  it('已結案：唯讀紀錄，沒有表單', () => {
    const html = render({ status: 'ready', record: RECORD, canClose: false }, { caseState: 'closed', notice: '已記錄系統外結算，案件已結案。' });
    expect(text(html)).toContain('已記錄的系統外結算');
    expect(text(html)).toContain('押金已退還');
    expect(text(html)).toContain('已記錄系統外結算，案件已結案。');
    expect(html).not.toContain('<form');
  });
});

describe('取消應收期別的顯示條件（#1196）', () => {
  const ready = (over: Partial<Extract<SettlementLoad, { status: 'ready' }>>): SettlementLoad => ({ status: 'ready', record: null, canClose: true, ...over });
  const CANCEL = '取消終止日之後的應收期別';

  it('canCancelPeriods 是 true 而且有終止日：顯示，帶出終止日與按鈕', () => {
    const html = render(ready({ canCancelPeriods: true, terminationDate: '2026-12-10' }));
    expect(text(html)).toContain(CANCEL);
    expect(html).toContain('終止日是 2026-12-10');
    expect(html).toMatch(/<button[^>]*>取消應收期別<\/button>/);
  });
  it('到期的案件（true 與 null）：不顯示', () => {
    expect(text(render(ready({ canCancelPeriods: true, terminationDate: null })))).not.toContain(CANCEL);
  });
  it('沒有權限（false 與有值）：不顯示', () => {
    expect(text(render(ready({ canCancelPeriods: false, terminationDate: '2026-12-10' })))).not.toContain(CANCEL);
  });
  it('兩者都沒有：不顯示', () => {
    expect(text(render(ready({ canCancelPeriods: false, terminationDate: null })))).not.toContain(CANCEL);
    expect(text(render(ready({})))).not.toContain(CANCEL);
  });
  it('能取消期別但不能結案：看得到取消應收期別，看不到結案表單', () => {
    const html = render(ready({ canClose: false, canCancelPeriods: true, terminationDate: '2026-12-10' }));
    expect(text(html)).toContain(CANCEL);
    expect(html).toContain('終止日是 2026-12-10');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('name="settledOn"');
  });
  it('能結案也能取消期別：兩區都在', () => {
    const html = render(ready({ canCancelPeriods: true, terminationDate: '2026-12-10' }));
    expect(text(html)).toContain(CANCEL);
    expect(html).toContain('name="settledOn"');
  });
  it('已結案的紀錄頁：不顯示取消應收期別', () => {
    expect(text(render({ status: 'ready', record: RECORD, canClose: false, canCancelPeriods: true, terminationDate: '2026-12-10' }, { caseState: 'closed' }))).not.toContain(CANCEL);
  });
  it('終止日取自結算的讀取結果：畫面不再為了終止日另讀案件', () => {
    const src = readRepoFile('src/components/case-detail/settlement/CaseCancelPeriods.tsx');
    expect(src).not.toContain('getTerminationDate');
    expect(src).not.toContain('fetch(');
    expect(readRepoFile('src/components/case-detail/settlement/cancel-periods-api.ts')).not.toContain('/api/cases/${caseId}`');
  });
});

describe('再次確認與頁籤', () => {
  it('結案是重大操作：送出只開確認視窗，API 在確認鍵的處理函式裡；視窗寫明結案後唯讀、不能修改刪除', () => {
    const src = readRepoFile('src/components/case-detail/settlement/CaseSettlement.tsx');
    const ask = src.slice(src.indexOf('const onAsk'), src.indexOf('const onSend'));
    expect(ask).toContain('setConfirmOpen(true)');
    expect(ask).not.toContain('onSubmit');
    expect(src).toContain('SETTLEMENT_TEXT.confirmTitle');
    expect(readRepoFile('src/lib/labels/case-settlement-labels.ts')).toMatch(/confirmBody: '結案後案件變成唯讀，不能再寫入。紀錄寫入後不能修改或刪除/);
  });
  it('結算中的租賃案件有結算頁籤的內容；生效中沒有', () => {
    const detail = (state: string) => ({ id: 'C1', kind: 'lease', state, scope: 'host', members: [], businessType: null }) as unknown as Parameters<typeof casePanes>[0];
    expect(casePanes(detail('settling')).settlement).toBeTruthy();
    expect(casePanes(detail('closed')).settlement).toBeTruthy();
    expect(casePanes(detail('active')).settlement).toBeUndefined();
  });
});
