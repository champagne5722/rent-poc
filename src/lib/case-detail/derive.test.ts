import { describe, expect, it } from 'vitest';
import type { CaseFacts } from '../case-model';
import { deriveDetailParts, type DetailInput } from './derive';

// 案件詳情由案件模型推導的部分（#874）。示範資料裡沒有被前提擋住的案件，所以用合成的事實證明。

const NOW = new Date('2026-12-17T04:00:00Z');
const base: CaseFacts = {
  caseKind: 'lease',
  state: 'draft',
  conditions: { businessType: 'managed', brokered: true, coOwned: false },
  targetCount: 1,
  filledSeats: ['lessor', 'lessee'],
  authorityConfirmed: true,
  prerequisites: [],
  documents: [],
};
const input = (facts: Partial<CaseFacts>, otherOperator: DetailInput['otherOperator'] = new Set()): DetailInput => ({ facts: { ...base, ...facts }, now: NOW, day: (d) => d, otherOperator });

describe('被前提擋住的案件', () => {
  it('寫出等哪一件案件生效；前提屬於別家業者時加註，不寫對方是誰', () => {
    const parts = deriveDetailParts(
      input(
        {
          prerequisites: [
            { link: 'managed_under', effective: false },
            { link: 'brokered_under', effective: false },
          ],
        },
        new Set(['brokered_under']),
      ),
    );
    expect(parts.waiting).toEqual(['委託管理案件', '委託租賃案件（別家業者）']);
    const contract = [...parts.signingItems, ...parts.otherItems].find((i) => i.title.includes('契約'))!;
    expect(contract.status).toBe('blocked');
    expect(contract.next).toBe('等委託管理案件、委託租賃案件（別家業者）生效');
  });

  it('前提已經結束時寫已結束，還沒生效的照舊寫等它生效（#1675）', () => {
    const parts = deriveDetailParts(
      input({
        prerequisites: [
          { link: 'managed_under', effective: false, ended: true },
          { link: 'brokered_under', effective: false },
        ],
      }),
    );
    expect(parts.waiting).toEqual(['委託管理案件', '委託租賃案件']);
    expect(parts.ended).toEqual({ names: ['委託管理案件'], inSigning: false });
    const contract = [...parts.signingItems, ...parts.otherItems].find((i) => i.title.includes('契約'))!;
    expect(contract.next).toBe('委託管理案件已結束，等委託租賃案件生效');
    expect(deriveDetailParts(input({ prerequisites: [] })).ended).toBeNull();
  });

  it('前提生效後就不再擋；只剩一件沒生效時只寫那一件', () => {
    const parts = deriveDetailParts(
      input({
        prerequisites: [
          { link: 'managed_under', effective: true },
          { link: 'brokered_under', effective: false },
        ],
      }),
    );
    expect(parts.waiting).toEqual(['委託租賃案件']);
  });

  it('還沒連結前提案件時也寫出等哪一種', () => {
    expect(deriveDetailParts(input({ prerequisites: [] })).waiting).toEqual(['委託管理案件', '委託租賃案件']);
  });

  it('案件生效之後不再看前提', () => {
    expect(deriveDetailParts(input({ state: 'active', prerequisites: [{ link: 'managed_under', effective: false }] })).waiting).toEqual([]);
  });
});

describe('進度與步驟', () => {
  it('進度只算生效前必須完成的項目；選填與生效後的項目放另一組', () => {
    const parts = deriveDetailParts(input({ conditions: { businessType: 'self_managed', brokered: false, coOwned: false } }));
    expect(parts.progress.total).toBe(parts.signingItems.length);
    expect(parts.signingItems.every((i) => i.required)).toBe(true);
    expect(parts.stepNumber).toBeGreaterThanOrEqual(1);
    expect(parts.stepNumber).toBeLessThanOrEqual(6);
  });
});
