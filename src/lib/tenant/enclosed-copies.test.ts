import { describe, expect, it } from 'vitest';
import { BUSINESS_DEFINITIONS } from '../case-model';
import { enclosedCopySources } from './enclosed-copies';

// #929：業務定義的 enclosedCopies 換成「經哪一種前提關係、找哪一種文件」。

describe('enclosedCopySources', () => {
  it('轉租案件：經 sublet_under 到包租案件找附件二（條例第 29 條第 2 項）', () => {
    expect(enclosedCopySources('sublease')).toEqual([{ link: 'sublet_under', documentType: 'sublease_consent' }]);
  });

  it.each(['lease', 'management', 'master_lease', 'letting_mandate'])('%s 沒有附給承租人的文件', (kind) => {
    expect(enclosedCopySources(kind)).toEqual([]);
  });

  it('附副本的文件與它的前提都沒有適用條件：有了條件時，承租人端要改成依案件條件判斷', () => {
    for (const definition of Object.values(BUSINESS_DEFINITIONS)) {
      for (const document of definition.documents.filter((d) => (d.enclosedCopies ?? []).length > 0)) {
        expect(document.appliesWhen, `${definition.kind} ${document.key}`).toBeUndefined();
        for (const key of document.enclosedCopies!) {
          const prerequisiteKind = key.split('.')[0];
          const prerequisite = definition.prerequisites.find((p) => p.caseKind === prerequisiteKind);
          expect(prerequisite?.appliesWhen, `${definition.kind} ${key}`).toBeUndefined();
          const source = BUSINESS_DEFINITIONS[prerequisiteKind as keyof typeof BUSINESS_DEFINITIONS].documents.find((d) => d.key === key);
          expect(source?.appliesWhen, `${prerequisiteKind} ${key}`).toBeUndefined();
        }
      }
    }
  });
});
