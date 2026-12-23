import { describe, expect, it } from 'vitest';
import type { Contract, SignatureField } from '../types';
import { signatureBoxBlockers } from './signature-blockers';

// 送簽前缺項裡的簽名框（#950）：每個簽署席位至少一個框；規則列要求的席位在現況確認附件頁也要有框。
// 純函式。草稿續編頁的簽署區與文件頁、案件詳情的「送簽前還差」用同一個函式，不各寫一份。

const box = (signer: SignatureField['signer'], page = 0, slot?: string): SignatureField => ({ id: `${signer}-${page}-${slot ?? ''}`, signer, ...(slot ? { slot } : {}), page, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });

function lease(over: Partial<Contract> = {}): Contract {
  return { id: 'C1', status: 'draft', contract_type: 'lease', signing_method: 'online', signature_fields: [], fields: {}, ...over } as unknown as Contract;
}

describe('signatureBoxBlockers', () => {
  it('兩方都沒有框：每位簽署人一條，用法定稱謂，依簽署順序', () => {
    expect(signatureBoxBlockers(lease(), null)).toEqual(['承租人還沒有簽名框', '出租人還沒有簽名框']);
  });

  it('只缺一方：只列缺的那一方', () => {
    expect(signatureBoxBlockers(lease({ signature_fields: [box('party_b')] }), null)).toEqual(['出租人還沒有簽名框']);
  });

  it('每位簽署人都有框：沒有缺項', () => {
    expect(signatureBoxBlockers(lease({ signature_fields: [box('party_a'), box('party_b')] }), null)).toEqual([]);
  });

  it('紙本簽署不需要簽名框', () => {
    expect(signatureBoxBlockers(lease({ signing_method: 'paper' } as never), null)).toEqual([]);
  });

  it.each([null, undefined])('簽署方式還沒選（%s）：簽名框只屬於線上，不列（#1137）', (signing_method) => {
    expect(signatureBoxBlockers(lease({ signing_method }), null)).toEqual([]);
  });

  it('不是草稿沒有缺項', () => {
    expect(signatureBoxBlockers(lease({ status: 'awaiting_tenant' } as never), null)).toEqual([]);
  });

  it('分流條件算不出簽署順序時不列簽名框缺項（原因另列）', () => {
    expect(signatureBoxBlockers(lease({ fields: { routing: 'bad' } } as never), null)).toEqual([]);
  });
});
