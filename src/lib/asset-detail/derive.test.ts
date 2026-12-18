import { describe, expect, it } from 'vitest';
import { holdingFacts, rentalModeSummary } from './derive';

// 資產詳情屬性欄的文字（#888）。出租方式本身由 case-model 推導，這裡只把各租賃單位的結果合成一句。

describe('rentalModeSummary', () => {
  it('一個租賃單位：寫它的出租方式；沒有出租安排時照實寫', () => {
    expect(rentalModeSummary([{ rentalMode: '純代租' }])).toBe('純代租');
    expect(rentalModeSummary([{ rentalMode: null }])).toBe('還沒有出租安排');
  });

  it('各單位相同：只寫一次', () => {
    expect(rentalModeSummary([{ rentalMode: '自己出租' }, { rentalMode: '自己出租' }])).toBe('自己出租');
  });

  it('各單位不同：每種寫出租賃單位數，依第一次出現的順序', () => {
    expect(rentalModeSummary([{ rentalMode: '代租代管' }, { rentalMode: null }, { rentalMode: '代租代管' }])).toBe('代租代管（2 個租賃單位）、還沒有出租安排（1 個租賃單位）');
  });

  it('沒有租賃單位時寫還沒有出租安排', () => {
    expect(rentalModeSummary([])).toBe('還沒有出租安排');
  });
});

describe('holdingFacts', () => {
  const lines = (...l: [string, string][]) => l.map(([label, value]) => ({ label, value }));

  it('同名的列合成一列，姓名用頓號接', () => {
    const out = holdingFacts({ form: 'tenants_in_common', text: '分別共有', lines: lines(['所有權人', '甲 1/2'], ['所有權人', '乙 1/2']) });
    expect(out).toEqual([{ label: '持有方式', value: '分別共有' }, { label: '所有權人', value: '甲 1/2、乙 1/2' }]);
  });

  it('公同共有一定寫出依據；資料沒有記時寫未載明', () => {
    const withBasis = holdingFacts({ form: 'joint_ownership', text: '公同共有（繼承）', lines: lines(['依據', '繼承'], ['共有人', '甲（1/2）']) });
    expect(withBasis.find((f) => f.label === '依據')!.value).toBe('繼承');
    const without = holdingFacts({ form: 'joint_ownership', text: '公同共有', lines: lines(['共有人', '甲（1/2）']) });
    expect(without.find((f) => f.label === '依據')!.value).toBe('未載明');
    expect(without.find((f) => f.label === '所有權人')!.value).toBe('甲（1/2）');
  });

  it('信託寫出受託人與關係人', () => {
    const out = holdingFacts({ form: 'trust', text: '信託（受託人 銀行；關係人 張）', lines: lines(['受託人', '銀行'], ['關係人', '張（委託人兼受益人）']) });
    expect(out.map((f) => f.label)).toEqual(['持有方式', '受託人', '關係人']);
  });
});
