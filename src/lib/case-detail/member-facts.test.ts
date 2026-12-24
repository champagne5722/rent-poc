import { describe, expect, it } from 'vitest';
import { memberFactsOf } from './member-facts';

// 案件詳情「屬性」裡的成員列（#1354）：正式頁（load.ts）與展示站的案件詳情原型共用這一份規則。
const members = [
  { relation: 'lessor', name: '王大明' },
  { relation: 'lessee', name: '林小美' },
  { relation: 'practitioner', name: '陳經紀' },
] as const;

describe('案件詳情屬性的成員列', () => {
  it('主辦組織看不到出租人與簽章人員這兩列，其他成員用席位的名稱', () => {
    expect(memberFactsOf('lease', members, true)).toEqual([{ label: '承租人', value: '林小美' }]);
  });

  it('案件成員身分（別家組織）看得到全部有席位名稱的成員', () => {
    expect(memberFactsOf('lease', members, false).map((f) => f.value)).toEqual(['王大明', '林小美', '陳經紀']);
  });

  it('沒有席位名稱的關係不列出', () => {
    expect(memberFactsOf('lease', [{ relation: 'co_lessee', name: '共同承租人甲' }, { relation: 'not_a_seat', name: '乙' }], false).map((f) => f.value)).not.toContain('乙');
  });

  it('沒有成員時是空的', () => {
    expect(memberFactsOf('lease', [], true)).toEqual([]);
  });
});
