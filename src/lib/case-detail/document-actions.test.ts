import { describe, expect, it } from 'vitest';
import { documentActionOf, type DocumentActionInput } from './document-actions';

// 案件詳情文件項目列上的操作（#1047）：包租的附件二單獨重送、仲介成交的不動產說明書送簽、已簽檔下載。
// 顯示條件與停用原因在這裡驗；讀取與權限由 load.ts 提供事實，送出由 API 的 route 測試驗。

const LANDLORD = [{ role: '出租人', name: '陳大明' }];
const consent = (over: Partial<DocumentActionInput> = {}): DocumentActionInput => ({
  type: 'sublease_consent', documentId: null, status: null, canWrite: true, shown: true, blockedReason: null, recipients: LANDLORD, canVoid: true, caseSigning: true, signers: [], ...over,
});
const disclosure = (over: Partial<DocumentActionInput> = {}): DocumentActionInput => ({
  type: 'property_disclosure', documentId: 'D1', status: 'draft', canWrite: true, shown: true, blockedReason: null,
  recipients: [{ role: '經紀人', name: '周經紀' }, { role: '出租人', name: '陳大明' }, { role: '承租人', name: '林小華' }], canVoid: true, caseSigning: true, signers: [], ...over,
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

describe('撤回簽署中的文件（#1084）', () => {
  const SIGNERS = [
    { role: 'practitioner', name: '周經紀', status: 'signed' },
    { role: 'party_a', name: '陳大明', status: 'pending' },
    { role: 'party_b', name: '林小華', status: 'pending' },
  ] as const;
  const signing = (over: Partial<DocumentActionInput> = {}) => disclosure({ status: 'signing', shown: false, signers: SIGNERS, ...over });

  it('簽署中：出現「撤回」，確認視窗寫出文件名稱與已收到簽署通知的對象（已簽的與輪到的，後面還沒輪到的不列）', () => {
    const a = documentActionOf(signing());
    expect(a.withdraw).toEqual({
      label: '撤回',
      documentId: 'D1',
      documentName: '不動產說明書',
      notified: [
        { role: '不動產經紀人', name: '周經紀', signed: true },
        { role: '出租人', name: '陳大明', signed: false },
      ],
    });
  });
  it('附件二簽署中也出現', () => {
    const a = documentActionOf(consent({ status: 'signing', documentId: 'C1', shown: false, signers: [{ role: 'party_a', name: '陳大明', status: 'pending' }] }));
    expect(a.withdraw).toMatchObject({ label: '撤回', documentName: '附件二 轉租同意確認書', notified: [{ role: '出租人', name: '陳大明', signed: false }] });
  });
  it('較早的一份附件二還在簽署中（#1673 之前的舊資料）：不論目前那一份的狀態，先給較早那一份的撤回，並寫明是哪一份', () => {
    const older = { documentId: 'C0', signers: [{ role: 'party_a', name: '陳大明', status: 'pending' }] } as const;
    for (const status of ['draft', 'signing', 'declined', 'voided'] as const) {
      expect(documentActionOf(consent({ status, documentId: 'C1', shown: false, older })).withdraw).toEqual({
        label: '撤回較早的附件二',
        documentId: 'C0',
        documentName: '附件二 轉租同意確認書（較早送出的那一份）',
        notified: [{ role: '出租人', name: '陳大明', signed: false }],
      });
    }
    // 契約書撤回之後案件回到草稿，較早的那一份仍在簽署中，不撤回就不能放棄也不能重新送簽
    expect(documentActionOf(consent({ status: 'declined', documentId: 'C1', caseSigning: false, older })).withdraw).toMatchObject({ documentId: 'C0' });
    expect(documentActionOf(consent({ status: 'declined', documentId: 'C1', canVoid: false, older })).withdraw).toBeNull();
  });
  it('其他狀態都不出現', () => {
    for (const status of ['draft', 'completed', 'declined', 'voided', null] as const) {
      expect(documentActionOf(signing({ status })).withdraw).toBeNull();
    }
  });
  it('沒有送簽權限，或案件已不在簽署中：不出現', () => {
    expect(documentActionOf(signing({ canVoid: false })).withdraw).toBeNull();
    // 撤回權限和送簽權限分開：委託無效時不能送簽，仍能撤回
    expect(documentActionOf(signing({ canWrite: false })).withdraw).not.toBeNull();
    expect(documentActionOf(signing({ caseSigning: false })).withdraw).toBeNull();
  });
  it('還沒有文件編號：不出現', () => {
    expect(documentActionOf(signing({ documentId: null })).withdraw).toBeNull();
  });
  it('查不到簽署任務：仍出現，已通知的對象是空的，視窗改寫通用說明', () => {
    expect(documentActionOf(signing({ signers: [] })).withdraw).toMatchObject({ notified: [] });
  });
});
