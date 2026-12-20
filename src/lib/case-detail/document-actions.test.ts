import { describe, expect, it } from 'vitest';
import { documentActionOf, type DocumentActionInput } from './document-actions';

// 案件詳情文件項目列上的操作（#1047）：包租的附件二單獨重送、仲介成交的不動產說明書送簽、已簽檔下載。
// 顯示條件與停用原因在這裡驗；讀取與權限由 load.ts 提供事實，送出由 API 的 route 測試驗。

const LANDLORD = [{ role: '出租人', name: '陳大明' }];
const consent = (over: Partial<DocumentActionInput> = {}): DocumentActionInput => ({
  type: 'sublease_consent', documentId: null, status: null, canWrite: true, shown: true, blockedReason: null, recipients: LANDLORD, ...over,
});
const disclosure = (over: Partial<DocumentActionInput> = {}): DocumentActionInput => ({
  type: 'property_disclosure', documentId: 'D1', status: 'draft', canWrite: true, shown: true, blockedReason: null,
  recipients: [{ role: '經紀人', name: '周經紀' }, { role: '出租人', name: '陳大明' }, { role: '承租人', name: '林小華' }], ...over,
});

describe('附件二單獨重送', () => {
  it('送失敗（可重送）：出現「重送附件二」，確認視窗寫出收件人與文件名稱', () => {
    const a = documentActionOf(consent());
    expect(a.send).toEqual({ label: '重送附件二', enabled: true, disabledReason: null, recipients: LANDLORD, documentName: '附件二 轉租同意確認書' });
  });
  it('沒有失敗（不可重送）：不出現', () => {
    expect(documentActionOf(consent({ shown: false })).send).toBeNull();
  });
  it('沒有寫入權限：不出現', () => {
    expect(documentActionOf(consent({ canWrite: false })).send).toBeNull();
  });
  it('內容有問題：按鈕停用並寫出原因', () => {
    const a = documentActionOf(consent({ blockedReason: '請先填包租契約書的立約日' }));
    expect(a.send).toMatchObject({ enabled: false, disabledReason: '請先填包租契約書的立約日' });
  });
});

describe('不動產說明書送簽', () => {
  it('可送：出現「送簽不動產說明書」，收件人依簽署順序列出', () => {
    const a = documentActionOf(disclosure());
    expect(a.send).toMatchObject({ label: '送簽不動產說明書', enabled: true, documentName: '不動產說明書' });
    expect(a.send?.recipients.map((r) => r.role)).toEqual(['經紀人', '出租人', '承租人']);
  });
  it('經紀業者沒上傳：按鈕停用，原因寫在旁邊', () => {
    const a = documentActionOf(disclosure({ documentId: null, status: null, blockedReason: '經紀業者還沒上傳不動產說明書', recipients: [] }));
    expect(a.send).toMatchObject({ label: '送簽不動產說明書', enabled: false, disabledReason: '經紀業者還沒上傳不動產說明書' });
  });
  it('沒有寫入權限（非擬約的主辦組織成員）：不出現', () => {
    expect(documentActionOf(disclosure({ canWrite: false })).send).toBeNull();
  });
  it('簽署中或已完成：不出現送簽', () => {
    expect(documentActionOf(disclosure({ shown: false, status: 'signing' })).send).toBeNull();
  });
});

describe('下載已簽檔', () => {
  it('已完成：有下載', () => {
    expect(documentActionOf(disclosure({ status: 'completed', shown: false })).download).toEqual({ documentId: 'D1', label: '下載不動產說明書' });
  });
  it('沒完成或沒有文件：沒有下載', () => {
    expect(documentActionOf(disclosure({ status: 'signing', shown: false })).download).toBeNull();
    expect(documentActionOf(consent({ status: 'completed', documentId: null })).download).toBeNull();
  });
  it('沒有寫入權限仍能下載（讀取）', () => {
    expect(documentActionOf(consent({ status: 'completed', documentId: 'C1', canWrite: false })).download).toEqual({ documentId: 'C1', label: '下載附件二' });
  });
});
