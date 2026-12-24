import { describe, expect, it } from 'vitest';
import { holdingFacts, livePropertyHolding, managersText, movableHoldingText, movablesText, rentalModeSummary } from './derive';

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

describe('managersText', () => {
  it('寫組織與委託種類；沒有時照實寫', () => {
    expect(managersText([{ hostOrgName: '安家租賃', caseName: '委託管理案件' }, { hostOrgName: '大城經紀', caseName: '委託租賃案件' }])).toBe('安家租賃（委託管理案件）、大城經紀（委託租賃案件）');
    expect(managersText([])).toBe('沒有委託的管理方');
  });
});

describe('movablesText', () => {
  it('服務類另寫，不計入件數', () => {
    expect(movablesText([{ service: false }, { service: false }, { service: true }])).toBe('2 項放在這件資產裡（另有 1 項服務）');
    expect(movablesText([{ service: false }])).toBe('1 項放在這件資產裡');
    expect(movablesText([])).toBe('沒有放在這件資產裡的動產');
  });
});

describe('movableHoldingText', () => {
  it('沒有有效的持有關係是歸屬待確認', () => {
    expect(movableHoldingText([])).toBe('歸屬待確認');
  });
  it('單獨所有寫姓名，分別共有寫姓名與應有部分', () => {
    expect(movableHoldingText([{ name: '林○○', mode: 'sole', shareNum: 1, shareDen: 1 }])).toBe('單獨所有：林○○');
    expect(movableHoldingText([{ name: '甲', mode: 'common', shareNum: 1, shareDen: 2 }, { name: '乙', mode: 'common', shareNum: 1, shareDen: 2 }])).toBe('分別共有：甲 1/2、乙 1/2');
  });
  it('公同共有不寫應有部分', () => {
    expect(movableHoldingText([{ name: '甲', mode: 'joint', shareNum: null, shareDen: null }, { name: '乙', mode: 'joint', shareNum: null, shareDen: null }])).toBe('公同共有：甲、乙');
  });
});

describe('livePropertyHolding（資料庫版的持有方式）', () => {
  const rows = [{ holderMasked: '陳○明', shareNum: 1, shareDen: 2 }, { holderMasked: '陳○華', shareNum: 1, shareDen: 2 }];
  it('分別共有：每位所有權人寫應有部分', () => {
    const h = livePropertyHolding({ ownershipType: 'common', rows, trust: null });
    expect(h.form).toBe('tenants_in_common');
    expect(h.lines).toEqual([{ label: '所有權人', value: '陳○明 1/2' }, { label: '所有權人', value: '陳○華 1/2' }]);
  });
  it('公同共有：沒有依據的資料，屬性欄寫未載明', () => {
    const h = livePropertyHolding({ ownershipType: 'joint', rows: rows.map((r) => ({ ...r, shareNum: null, shareDen: null })), trust: null });
    expect(h.form).toBe('joint_ownership');
    expect(holdingFacts(h).find((f) => f.label === '依據')!.value).toBe('未載明');
  });
  it('謄本有信託登記時是信託：寫受託人、關係人與依據', () => {
    const h = livePropertyHolding({
      ownershipType: 'sole',
      rows: [{ holderMasked: '示範信託銀行', shareNum: null, shareDen: null }],
      trust: { registeredOwner: '示範信託銀行', relatedParties: '張○○（委託人兼受益人）', registrationStatus: '信託登記中', leaseClause: '受託人得為出租' },
    });
    expect(h.form).toBe('trust');
    const facts = holdingFacts(h);
    expect(facts.map((f) => f.label)).toEqual(['持有方式', '受託人', '關係人', '依據']);
    expect(facts.find((f) => f.label === '依據')!.value).toBe('信託登記（信託登記中）；受託人得為出租');
  });
  it('唯讀成員沒有關係人欄位（#1272）：持有方式與屬性欄都不寫關係人，也不留「關係人」後面的空白', () => {
    const h = livePropertyHolding({
      ownershipType: 'sole',
      rows: [{ holderMasked: '示範信託銀行', shareNum: null, shareDen: null }],
      trust: { registeredOwner: '示範○行', registrationStatus: '信託登記中', leaseClause: '受託人得為出租' },
    });
    expect(h.form).toBe('trust');
    expect(h.text).toBe('信託（受託人 示範○行）');
    expect(h.lines.map((l) => l.label)).toEqual(['受託人', '依據']);
    const facts = holdingFacts(h);
    expect(facts.map((f) => f.label)).toEqual(['持有方式', '受託人', '依據']);
    expect(JSON.stringify(h)).not.toContain('關係人');
  });
  it('關係人欄位存在但是空字串：管理員看到沒填，照舊寫出這一列', () => {
    const h = livePropertyHolding({
      ownershipType: 'sole',
      rows: [{ holderMasked: '銀行', shareNum: null, shareDen: null }],
      trust: { registeredOwner: '銀行', relatedParties: '', registrationStatus: '', leaseClause: '' },
    });
    expect(h.lines.map((l) => l.label)).toEqual(['受託人', '關係人', '依據']);
  });
  it('單獨所有：寫所有權人', () => {
    expect(livePropertyHolding({ ownershipType: 'sole', rows: [rows[0]], trust: null }).lines).toEqual([{ label: '所有權人', value: '陳○明' }]);
  });
});
