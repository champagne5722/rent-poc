import { describe, expect, it } from 'vitest';
import { isUlid } from '../pg/ulid';
import { createPaperProvider } from './paper-adapter';
import type { SignableDocument, Signer } from './provider';

// 紙本 adapter 的專屬行為。與其他 adapter 共用的契約在 provider.contract.test.ts。

const document: SignableDocument = {
  fileName: '租賃合約-測試物件',
  pdf: new Uint8Array([37, 80, 68, 70]),
  pageSize: { width: 595.28, height: 841.89 },
};
const signers: Signer[] = [{ role: 'party_b', name: '王租客', email: 'tenant@example.com', signatureFields: [] }];
const subject = { type: 'contract', id: '01HZX0000000000000000000AA' } as const;

const scan = new Uint8Array([1, 2, 3]);

describe('紙本 adapter', () => {
  it('任務編號是 ULID，不依賴外部服務', async () => {
    const provider = createPaperProvider({ readScan: async () => scan });
    const { taskRef } = await provider.createTask({ subject, document, signers });
    expect(isUlid(taskRef)).toBe(true);
  });

  it('下載已簽的 PDF 讀回掃描檔原檔', async () => {
    const provider = createPaperProvider({ readScan: async (ref) => (ref === 'ref-1' ? scan : null) });
    await expect(provider.downloadFile('ref-1', 'signed_pdf')).resolves.toEqual(scan);
  });

  it.each([
    ['讀不到掃描檔', async () => null],
    ['掃描檔是空的', async () => new Uint8Array()],
  ])('%s時丟出訊息，不回空檔', async (_label, readScan) => {
    const provider = createPaperProvider({ readScan });
    await expect(provider.downloadFile('ref-1', 'signed_pdf')).rejects.toThrow('找不到紙本簽署的掃描檔');
  });

  it('簽署紀錄檔標為不支援，已簽的 PDF 不標', () => {
    const provider = createPaperProvider({ readScan: async () => scan });
    expect(provider.unsupported.files?.audit_trail).toBeTruthy();
    expect(provider.unsupported.files?.signed_pdf).toBeUndefined();
  });

  it('只接受對方確認與對方否認兩種直接送入的事件', () => {
    expect(createPaperProvider({ readScan: async () => scan }).directEvents).toEqual(['completed', 'declined']);
  });

  it('簽署連結與重寄回固定的訊息', async () => {
    const provider = createPaperProvider({ readScan: async () => scan });
    await expect(provider.getSignLink('ref-1', 'tenant@example.com')).rejects.toThrow(provider.unsupported.signLink);
    await expect(provider.resend('ref-1', 'tenant@example.com')).rejects.toThrow(provider.unsupported.resend);
  });
});
