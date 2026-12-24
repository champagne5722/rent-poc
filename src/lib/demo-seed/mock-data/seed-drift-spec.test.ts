import { describe, expect, it } from 'vitest';
import type { FlowStatus } from '../../asset-list/flow';
import type { UnitCode } from './codes';
import { PROPERTIES } from './properties';
import { SPEC_ASSET_ACCOUNTS, specAssetsOf, specEstablishedProperties, specUnitFlow } from './seed-drift-spec';

// 種子差異檢查的規格那一邊（#1242）。期望值取自示範資料規格 4.3、4.4 與決定 6，不由被測的函式算出。
// 原本在資產列表的示範列的測試（asset-list-rows.test.ts）裡；示範列刪除後，規格這一邊留在這裡。

describe('示範帳號', () => {
  it('是規格 4.4 的八個帳號', () => {
    expect(SPEC_ASSET_ACCOUNTS.map((a) => a.email)).toEqual([
      'lin@example.com', 'chen.ming@example.com', 'haoju.admin@example.com', 'chang@example.com',
      'huang@example.com', 'e.partner1@example.com', 'd.admin@example.com', 'c.admin@example.com',
    ]);
  });
});

describe('流動狀況（決定 6）：逐件比對示範資料的每個租賃單位', () => {
  const EXPECTED: Record<UnitCode, FlowStatus> = {
    'RE-01/0000': 'renting', 'RE-02/0000': 'letting',
    'RE-03/0001': 'renting', 'RE-03/0002': 'letting', 'RE-03/0003': 'letting', 'RE-03/0004': 'letting',
    'RE-04/0000': 'letting', 'RE-05/0000': 'renting', 'RE-06/0000': 'renting', 'RE-07/0000': 'renting', 'RE-08/0000': 'renting',
    'RE-09/0000': 'idle',
    'RE-10/0001': 'renting', 'RE-10/0002': 'renting', 'RE-10/0003': 'renting', 'RE-10/0004': 'renting', 'RE-10/0005': 'renting',
    'RE-11/0000': 'idle', 'RE-12/0000': 'idle', 'RE-13/0000': 'idle', 'RE-14/0000': 'idle', 'RE-15/0000': 'idle', 'RE-16/0000': 'idle',
    'RE-17/0000': 'letting', 'RE-18/0000': 'idle',
  };

  it('25 個租賃單位都有預期值，結果逐一相同', () => {
    const units = PROPERTIES.flatMap((p) => p.units.map((u) => u.code as UnitCode));
    expect(Object.keys(EXPECTED).sort()).toEqual([...units].sort());
    for (const unit of units) expect(specUnitFlow(unit), unit).toBe(EXPECTED[unit]);
  });
});

describe('待轉租（#1323）：承租單位的包租業者看到的流動狀況', () => {
  // RE-10 是包租 P-05（業者 B，生效中）底下的五個分租單位：S-05 轉租生效，S-04 簽署中，S-01、S-02、S-03 草擬中。
  // 屋主與其他業者看到的和 specUnitFlow(unit) 相同：全部出租中。
  const OF_B: Record<string, FlowStatus> = {
    'RE-10/0001': 'renting', 'RE-10/0002': 'letting', 'RE-10/0003': 'letting', 'RE-10/0004': 'letting', 'RE-10/0005': 'letting',
  };

  it('包租業者 B：轉租生效的出租中，簽署中與草擬中的是招租中', () => {
    for (const [unit, expected] of Object.entries(OF_B)) expect(specUnitFlow(unit as UnitCode, 'B'), unit).toBe(expected);
  });

  it('屋主與別家業者看到的不變：全部出租中', () => {
    for (const unit of Object.keys(OF_B)) {
      expect(specUnitFlow(unit as UnitCode, 'OW-HAOJU'), unit).toBe('renting');
      expect(specUnitFlow(unit as UnitCode, 'C'), unit).toBe('renting');
      expect(specUnitFlow(unit as UnitCode), unit).toBe('renting');
    }
  });

  it('不是包租案件主辦的單位，業者看到的和沒帶 viewerOrg 的相同', () => {
    expect(specUnitFlow('RE-05/0000', 'C')).toBe('renting');
    expect(specUnitFlow('RE-02/0000', 'B')).toBe('letting');
  });
});

describe('每個帳號依規格看得到的成立的物件', () => {
  const of = (email: string) => specEstablishedProperties(email as never);
  const ids = (email: string) => of(email).map((p) => p.id);

  it('規格 4.4：每個帳號看得到哪些成立的物件', () => {
    expect(ids('lin@example.com')).toEqual(['RE-01', 'RE-02', 'RE-17']);
    expect(ids('chen.ming@example.com')).toEqual(['RE-03', 'RE-04', 'RE-05']);
    expect(ids('haoju.admin@example.com')).toEqual(['RE-10', 'RE-11', 'RE-12', 'RE-13', 'RE-18']);
    expect(ids('chang@example.com')).toEqual(['RE-09', 'RE-16']);
    expect(ids('huang@example.com')).toEqual(['RE-06', 'RE-15']);
    expect(ids('d.admin@example.com')).toEqual(['RE-03', 'RE-17']);
    expect(ids('c.admin@example.com')).toEqual(['RE-05', 'RE-06', 'RE-08', 'RE-15', 'RE-16']);
  });

  it('規格 4.3：健康度的預期表', () => {
    const level = (email: string, id: string) => of(email).find((p) => p.id === id)!.health;
    expect(level('lin@example.com', 'RE-17')).toBe('at_risk');
    expect(level('lin@example.com', 'RE-02')).toBe('attention');
    expect(level('lin@example.com', 'RE-01')).toBe('attention');
    expect(level('chen.ming@example.com', 'RE-03')).toBe('attention');
    expect(level('chen.ming@example.com', 'RE-04')).toBe('attention');
    expect(level('chen.ming@example.com', 'RE-05')).toBe('on_track');
    expect(level('huang@example.com', 'RE-06')).toBe('on_track');
    expect(level('haoju.admin@example.com', 'RE-10')).toBe('on_track');
  });

  it('屋主看到物件的全部租賃單位與案件，業者只看到自己主辦案件所在的單位', () => {
    const owner = of('chen.ming@example.com').find((p) => p.id === 'RE-03')!;
    expect(owner.units.map((u) => u.label)).toEqual(['0001 套房', '0002 套房', '0003 雅房', '0004 雅房']);
    const operator = of('d.admin@example.com').find((p) => p.id === 'RE-03')!;
    expect(operator.units).toHaveLength(4);
    const ownerRe05 = of('chen.ming@example.com').find((p) => p.id === 'RE-05')!;
    expect(ownerRe05.units[0]!.cases.map((c) => c.caseName).sort()).toEqual(['委託租賃案件', '委託管理案件', '租賃案件']);
    const brokerRe05 = of('c.admin@example.com').find((p) => p.id === 'RE-05')!;
    expect(brokerRe05.units[0]!.cases.map((c) => c.caseName)).toEqual(['委託租賃案件']);
  });
});

describe('每個帳號依規格看得到的資產（規格 4.4）', () => {
  const of = (email: string) => specAssetsOf(email as never);

  it('物件含審核中的登錄申請；動產含不再使用的', () => {
    expect(of('lin@example.com').properties.map((p) => p.id)).toEqual(['RE-01', 'RE-02', 'RE-17']);
    expect(of('lin@example.com').movableCount).toBe(11);
    expect(of('chen.ming@example.com').movableCount).toBe(11);
    expect(of('huang@example.com').properties.map((p) => [p.id, p.established])).toEqual([['RA-19', false], ['RE-06', true], ['RE-15', true]]);
    expect(of('d.admin@example.com').movableCount).toBe(2);
    expect(of('c.admin@example.com').movableCount).toBe(0);
  });

  it('持有方式與租賃單位：陳家 RE-03 分別共有、RE-04 公同共有；屋主看到的單位是全部', () => {
    const chen = of('chen.ming@example.com').properties;
    expect(chen.find((p) => p.id === 'RE-03')).toMatchObject({ holdingForm: 'tenants_in_common', unitLabels: ['0001 套房', '0002 套房', '0003 雅房', '0004 雅房'] });
    expect(chen.find((p) => p.id === 'RE-04')!.holdingForm).toBe('joint_ownership');
    expect(of('chang@example.com').properties.find((p) => p.id === 'RE-09')!.holdingForm).toBe('trust');
    expect(of('huang@example.com').properties.find((p) => p.id === 'RA-19')!.unitLabels).toEqual([]);
  });
});
