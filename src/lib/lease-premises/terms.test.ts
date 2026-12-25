import { describe, expect, it } from 'vitest';
import type { LeaseContractFields, LeasePremisesTerms } from '../types';
import { PREMISES_MARK_ITEM_LABELS, type PremisesMark } from '../premises-mark';
import { FILLED_PREMISES_MARK, FILLED_PREMISES_TERMS } from './fixtures';
import {
  LEASE_PREMISES_PROFILE,
  PREMISES_ISSUE_ORDER,
  RIGHTS_SCOPE_EMPTY_NOTICE_MESSAGE,
  PREMISES_TERM_LABELS as L,
  buildingNoInputError,
  hasLayoutDiagram,
  normalizeBuildingNo,
  normalizePremisesTerms,
  premisesIssues,
  premisesProfileOf,
  premisesTermsInputError,
  type PremisesIssueInput,
} from './terms';

// 租賃標的（公告第二點）的送簽前缺漏與存草稿的形狀檢查（#1337）。必填集合照欄位清單與「主控的判斷」。

const FILLED: PremisesIssueInput = {
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyBuildingNo: '01234-000',
  premises: FILLED_PREMISES_MARK,
  premisesTerms: FILLED_PREMISES_TERMS,
};
const issues = (input: Partial<PremisesIssueInput>) => premisesIssues({ ...FILLED, ...input });

describe('premisesProfileOf：哪些合約收這一組欄位', () => {
  it('住宅租賃每個版本都收；包租 v6、轉租 v5 起收（公告的點次各自不同），更早的版本與其他類型不收', () => {
    for (const templateVersion of [undefined, 1, 6, 7]) expect(premisesProfileOf('lease', { templateVersion })).toBe(LEASE_PREMISES_PROFILE);
    expect(premisesProfileOf('master_lease', { templateVersion: 6 })).toEqual({ premisesPoint: 1, noticePoint: 20 });
    expect(premisesProfileOf('sublease', { templateVersion: 5 })).toEqual({ premisesPoint: 2, noticePoint: 21 });
    for (const templateVersion of [undefined, 1, 5]) expect(premisesProfileOf('master_lease', { templateVersion })).toBeNull();
    for (const templateVersion of [undefined, 1, 4]) expect(premisesProfileOf('sublease', { templateVersion })).toBeNull();
    for (const type of ['management', 'letting_mandate'] as const) expect(premisesProfileOf(type, { templateVersion: 9 })).toBeNull();
  });
});

describe('送簽前的缺漏', () => {
  it('全部填好沒有缺漏', () => {
    expect(issues({})).toEqual([]);
  });

  it('什麼都沒填：順序照公告第二點的次序（門牌、基地坐落、建號、權利範圍、面積、主建物、車位、他項權利、查封、租賃範圍）', () => {
    expect(premisesIssues({ propertyAddress: '', premises: undefined, premisesTerms: undefined })).toEqual([
      L.doorplate,
      '基地坐落：段',
      '地號',
      L.buildingNo,
      '專有部分面積共計',
      '主建物各層面積',
      '主建物用途',
      '車位',
      L.encumbrance,
      L.seizure,
      L.scope,
    ]);
  });

  it('premises 是空物件和沒有這個鍵視為同一件事', () => {
    expect(issues({ premises: {} })).toEqual(issues({ premises: undefined }));
  });

  it('門牌：沒有門牌時改要房屋稅籍編號，不再要門牌；有門牌時，留著的稅籍編號不影響', () => {
    expect(issues({ propertyAddress: '' })).toEqual([L.doorplate]);
    const none: PremisesMark = { ...FILLED_PREMISES_MARK, noDoorplate: true };
    expect(issues({ propertyAddress: '', premises: none })).toEqual(['房屋稅籍編號']);
    expect(issues({ propertyAddress: '', premises: { ...none, houseTaxNo: 'A1234567' } })).toEqual([]);
    expect(issues({ premises: { ...FILLED_PREMISES_MARK, noDoorplate: false, houseTaxNo: undefined } })).toEqual([]);
  });

  it('車位：選有車位才要使用時間；選「其他」要寫說明；沒有車位時舊的使用時間不擋', () => {
    const parking: PremisesMark = { ...FILLED_PREMISES_MARK, hasParking: true, carSpaces: 1, motorcycleSpaces: 0, carParking: { level: 'below', floor: 'B1', kind: 'flat', spaceNo: '12' } };
    expect(issues({ premises: parking, premisesTerms: { ...FILLED_PREMISES_TERMS, parkingUse: undefined } })).toEqual([L.parkingUse]);
    expect(issues({ premises: parking, premisesTerms: { ...FILLED_PREMISES_TERMS, parkingUse: 'other' } })).toEqual([L.parkingUseNote]);
    expect(issues({ premises: parking, premisesTerms: { ...FILLED_PREMISES_TERMS, parkingUse: 'other', parkingUseNote: '週末' } })).toEqual([]);
    expect(issues({ premises: { ...parking, hasParking: false }, premisesTerms: { ...FILLED_PREMISES_TERMS, parkingUse: undefined } })).toEqual([]);
    expect(issues({ premises: { ...parking, hasParking: false }, premisesTerms: { ...FILLED_PREMISES_TERMS, parkingUse: 'other' } })).toEqual([]);
  });

  it('車位的位置缺漏排在租賃範圍之後、使用時間之前（公告第二點（二）2 的次序）', () => {
    const parking: PremisesMark = { ...FILLED_PREMISES_MARK, hasParking: true, carSpaces: 1, motorcycleSpaces: 1 };
    expect(issues({ premises: parking, premisesTerms: { ...FILLED_PREMISES_TERMS, scope: undefined, parkingUse: undefined } })).toEqual([
      L.scope,
      '汽車停車位的位置',
      '機車停車位的位置',
      L.parkingUse,
    ]);
  });

  it('他項權利：選「有」要寫種類；選「無」時舊的種類不擋；查封只選有無', () => {
    expect(issues({ premisesTerms: { ...FILLED_PREMISES_TERMS, encumbrance: 'yes', encumbranceKind: ' ' } })).toEqual([L.encumbranceKind]);
    expect(issues({ premisesTerms: { ...FILLED_PREMISES_TERMS, encumbrance: 'yes', encumbranceKind: '抵押權' } })).toEqual([]);
    expect(issues({ premisesTerms: { ...FILLED_PREMISES_TERMS, encumbrance: 'no', encumbranceKind: undefined } })).toEqual([]);
    expect(issues({ premisesTerms: { ...FILLED_PREMISES_TERMS, seizure: undefined } })).toEqual([L.seizure]);
    expect(issues({ premisesTerms: { ...FILLED_PREMISES_TERMS, seizure: 'yes' } })).toEqual([]);
  });

  describe('租賃範圍', () => {
    const part = (terms: LeasePremisesTerms) => issues({ premisesTerms: { ...FILLED_PREMISES_TERMS, ...terms } });

    it('選「全部」不要樓層、房間與面積；從「部分」改回「全部」時，留著的舊值不擋', () => {
      expect(part({ scope: 'whole' })).toEqual([]);
      expect(part({ scope: 'whole', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 })).toEqual([]);
    });

    it('選「部分」：樓層、房間數或室號、面積都必填，而且沒有位置格局示意圖時列為缺漏', () => {
      expect(part({ scope: 'part' })).toEqual([L.partFloor, L.partRoom, L.partArea, L.layoutDiagram]);
      expect(part({ scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 })).toEqual([L.layoutDiagram]);
      expect(part({ scope: 'part', partFloor: '3', partRoomKind: 'unit', partUnitNo: '301', partArea: 20 })).toEqual([L.layoutDiagram]);
    });

    it('位置格局示意圖看契約欄位的 layoutDiagramId：有編號就不缺；選「全部」時有沒有圖都不影響', () => {
      const filled = { scope: 'part' as const, partFloor: '3', partRoomKind: 'rooms' as const, partRooms: 2, partArea: 20 };
      const withDiagram = (layoutDiagramId: string | undefined, terms: LeasePremisesTerms = filled) =>
        issues({ premisesTerms: { ...FILLED_PREMISES_TERMS, ...terms }, layoutDiagramId });
      expect(withDiagram('01KDIAGRAM000000000000000A')).toEqual([]);
      expect(withDiagram('')).toEqual([L.layoutDiagram]);
      expect(withDiagram(undefined)).toEqual([L.layoutDiagram]);
      expect(withDiagram(undefined, { scope: 'whole' })).toEqual([]);
      expect(hasLayoutDiagram({ layoutDiagramId: '01KDIAGRAM000000000000000A' })).toBe(true);
      expect(hasLayoutDiagram({})).toBe(false);
    });

    it('房間數要是 1 以上的整數、室號不得空白、面積必須大於 0：每一種只缺那一項，其餘（含示意圖缺漏）照次序列出', () => {
      const base = { scope: 'part' as const, partFloor: '3', partArea: 20 };
      expect(part({ ...base, partRoomKind: 'rooms', partRooms: 0 })).toEqual([L.partRoom, L.layoutDiagram]);
      expect(part({ ...base, partRoomKind: 'unit', partUnitNo: ' ' })).toEqual([L.partRoom, L.layoutDiagram]);
      expect(part({ ...base, partRoomKind: 'rooms', partRooms: 2, partArea: 0 })).toEqual([L.partArea, L.layoutDiagram]);
      // 選房間數時，留著的室號不算
      expect(part({ ...base, partRoomKind: 'rooms', partUnitNo: '301' })).toEqual([L.partRoom, L.layoutDiagram]);
    });
  });

  describe('面積超過兩位小數（#1492）：舊版草稿升版、物件的舊登記標示、續約帶入的值，存檔擋不到，由這裡列出', () => {
    const RULE = '（最多兩位小數，請改成兩位以內）';

    it('登記標示：逐項列出，清單寫明是第幾列，順序照公告', () => {
      const premises: PremisesMark = {
        ...FILLED_PREMISES_MARK,
        exclusiveArea: 45.678,
        mainFloors: [{ floor: '4', area: 40.12 }, { floor: '5', area: 40.123 }],
        accessoryBuildings: [{ use: '陽台', area: 5.001 }, { use: '雨遮', area: 1 }, { use: '露台', area: 2.345 }],
        commonParts: [{ buildingNo: '01235-000', rightsScope: '10000 分之 123', area: 10.555 }],
      };
      expect(issues({ premises })).toEqual([
        `專有部分面積共計${RULE}`,
        `主建物各層面積第 2 列${RULE}`,
        `附屬建物第 1、3 列${RULE}`,
        `共有部分第 1 列${RULE}`,
      ]);
    });

    it('兩位以內不列', () => {
      const premises: PremisesMark = {
        ...FILLED_PREMISES_MARK,
        exclusiveArea: 1.1,
        accessoryBuildings: [{ use: '陽台', area: 0.29 }],
        commonParts: [{ buildingNo: '01235-000', rightsScope: '10000 分之 123', area: 1005.35 }],
      };
      expect(issues({ premises })).toEqual([]);
    });

    it('租賃範圍的面積：選「部分」才列；改回「全部」時留著的舊值不擋', () => {
      const terms: LeasePremisesTerms = { ...FILLED_PREMISES_TERMS, partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20.123 };
      const layoutDiagramId = '01KDIAGRAM000000000000000A';
      expect(issues({ premisesTerms: { ...terms, scope: 'part' }, layoutDiagramId })).toEqual([`${L.partArea}${RULE}`]);
      expect(issues({ premisesTerms: { ...terms, scope: 'whole' }, layoutDiagramId })).toEqual([]);
    });
  });

  it('建號沒有時列為缺漏；建號只有空白也算沒有', () => {
    expect(issues({ propertyBuildingNo: '  ' })).toEqual([L.buildingNo]);
  });

  it('權利範圍使用者不能改：缺漏不看它（沒有值時送簽前檢查改用提醒，見 contracts.lease-premises.route.test.ts），提醒的文字點名這一格', () => {
    expect(premisesIssues({ ...FILLED, rightsScope: undefined } as PremisesIssueInput)).toEqual([]);
    expect(RIGHTS_SCOPE_EMPTY_NOTICE_MESSAGE).toContain(L.rightsScope);
  });

  it('登記標示的每一個項目都在順序表裡（premises-mark 新增項目時，這裡必須跟著排位置）', () => {
    for (const key of Object.keys(PREMISES_MARK_ITEM_LABELS)) expect(PREMISES_ISSUE_ORDER, key).toContain(key);
  });
});

describe('存草稿的形狀檢查：premisesTerms', () => {
  it('原型鏈上的名稱（constructor、toString）不是認得的欄位', () => {
    for (const key of ['constructor', 'toString', '__proto__']) {
      for (const value of ['"x"', 'null']) expect(premisesTermsInputError(JSON.parse(`{"${key}":${value}}`)), `${key}=${value}`).toBe(`${L.premisesTerms}有不認得的欄位`);
    }
  });

  it.each([
    ['不是物件', [], `${L.premisesTerms}的格式有誤`],
    ['不認得的鍵', { hacked: 1 }, `${L.premisesTerms}有不認得的欄位`],
    ['全部或部分不認得', { scope: 'half' }, `${L.scope}的選項有誤`],
    ['房間數是小數', { partRooms: 1.5 }, `${L.partRoom}的房間數必須是 1 到 99 的整數`],
    ['房間數是負數', { partRooms: -1 }, `${L.partRoom}的房間數必須是 1 到 99 的整數`],
    ['面積是負數', { partArea: -3 }, `${L.partArea}必須是大於 0 的平方公尺數`],
    ['面積是 0', { partArea: 0 }, `${L.partArea}必須是大於 0 的平方公尺數`],
    ['面積不是數字', { partArea: '20' }, `${L.partArea}必須是大於 0 的平方公尺數`],
    ['使用時間不認得', { parkingUse: 'weekend' }, `${L.parkingUse}的選項有誤`],
    ['他項權利不認得', { encumbrance: 'maybe' }, `${L.encumbrance}的選項有誤`],
    ['查封不認得', { seizure: true }, `${L.seizure}的選項有誤`],
    ['樓層太長', { partFloor: '字'.repeat(51) }, `${L.partFloor}最多 50 字`],
    ['權利種類太長', { encumbranceKind: '字'.repeat(101) }, `${L.encumbranceKind}最多 100 字`],
    ['其他太長', { otherNote: '字'.repeat(501) }, `${L.otherNote}最多 500 字`],
    ['其他不是文字', { otherNote: 5 }, `${L.otherNote}必須是文字`],
  ])('%s：回說明', (_name, value, error) => {
    expect(premisesTermsInputError(value)).toBe(error);
  });

  it('沒有值、null、全部選好、選項清成 null 都通過', () => {
    expect(premisesTermsInputError(undefined)).toBeNull();
    expect(premisesTermsInputError(null)).toBeNull();
    expect(premisesTermsInputError({})).toBeNull();
    expect(premisesTermsInputError(FILLED_PREMISES_TERMS)).toBeNull();
    expect(premisesTermsInputError({ scope: null, partArea: null, otherNote: null })).toBeNull();
  });
});

describe('存草稿的形狀檢查：建號', () => {
  it('文字、最多 50 字；null 與沒有都通過', () => {
    expect(buildingNoInputError('01234-000')).toBeNull();
    expect(buildingNoInputError(undefined)).toBeNull();
    expect(buildingNoInputError(null)).toBeNull();
    expect(buildingNoInputError(12)).toBe(`${L.buildingNo}必須是文字`);
    expect(buildingNoInputError('1'.repeat(51))).toBe(`${L.buildingNo}最多 50 字`);
  });
});

describe('型別', () => {
  it('LeaseContractFields 收這三個鍵', () => {
    const fields: Pick<LeaseContractFields, 'premisesTerms' | 'propertyBuildingNo' | 'partyA'> = { premisesTerms: {}, propertyBuildingNo: 'x', partyA: { kind: 'company' } };
    expect(Object.keys(fields)).toHaveLength(3);
  });
});

describe('整理存檔的值', () => {
  it('premisesTerms：去掉 null 與空字串、前後空白，保留 0 與選項', () => {
    expect(normalizePremisesTerms({ scope: 'part', partFloor: ' 3 ', partRooms: null, partUnitNo: '', otherNote: undefined, partArea: 20 })).toEqual({ scope: 'part', partFloor: '3', partArea: 20 });
    expect(normalizePremisesTerms({ partRooms: null })).toEqual({});
  });

  it('建號：去掉前後空白，空字串是沒有', () => {
    expect(normalizeBuildingNo(' 01234-000 ')).toBe('01234-000');
    expect(normalizeBuildingNo('  ')).toBeUndefined();
    expect(normalizeBuildingNo(null)).toBeUndefined();
  });
});
