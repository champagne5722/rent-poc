import { describe, expect, it } from 'vitest';
import { LEASE_TEMPLATE_V7, bindTemplate } from '../clause-library';
import { FILLED_PREMISES_MARK, FILLED_PREMISES_TERMS } from '../lease-premises/fixtures';
import { FILLED_LESSEE_CONTACT, FILLED_LESSOR_CONTACT } from '../lease-party-contact/fixtures';
import type { PremisesMark } from '../premises-mark';
import type { LeaseContractFields, LeasePremisesTerms } from '../types';
import { buildLeaseNoticeClauses } from './clauses';
import { canonical } from '../official-forms/verbatim-kit';
import { LEASE_NOTICE_FILLING_RULES } from './deviations';
import { partRangeText } from './premises-clause';
import { FILLED_LEASE_NOTICE_TERMS } from './fixtures';
import { OFFICIAL_RECORDED_POINTS } from './official.fixture';

// 第二點租賃標的與第二十三點當事人資料的印製（#1337）。沒填的不印成已約定；填了的照公告的格式印。
// 空白草稿逐字對回公告原文的比對在 clauses.test.ts。

const BASE: LeaseContractFields = {
  landlordName: '王大明',
  landlordEmail: 'owner@example.com',
  tenantName: '李小姐',
  tenantEmail: 'lee@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  propertyBuildingNo: '01234-000',
  rightsScope: { kind: 'whole' },
  equipmentAnnex: [],
  rent: 32000,
  deposit: 64000,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  payDay: 10,
  extra: '',
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  premises: FILLED_PREMISES_MARK,
  premisesTerms: FILLED_PREMISES_TERMS,
  partyA: FILLED_LESSOR_CONTACT,
  partyB: FILLED_LESSEE_CONTACT,
  ...bindTemplate([], { template: LEASE_TEMPLATE_V7, library: [] }),
};
const point = (n: number, fields: LeaseContractFields = BASE, method: 'online' | 'paper' = 'online') =>
  buildLeaseNoticeClauses(fields, { signingMethod: method })[n - 1].body;
const withMark = (mark: PremisesMark): LeaseContractFields => ({ ...BASE, premises: { ...FILLED_PREMISES_MARK, ...mark } });
const withTerms = (terms: LeasePremisesTerms): LeaseContractFields => ({ ...BASE, premisesTerms: { ...FILLED_PREMISES_TERMS, ...terms } });

describe('第二條租賃標的：全部填好', () => {
  it('印出門牌、基地坐落、建號、權利範圍、面積、主建物、車位、他項權利、查封與租賃範圍；沒有的附屬建物與共有部分印「無」', () => {
    expect(point(2)).toBe(
      [
        '（一）租賃住宅標示：',
        '1、門牌：臺北市（示範）信義區測試路 1 號 5 樓（基地坐落測試段一小段123-4地號。）。無門牌者，其房屋稅籍編號：＿＿＿或其位置略圖。',
        '2、專有部分建號01234-000，權利範圍全部，面積共計45.67平方公尺。',
        '（1）主建物面積：5層40.12平方公尺共計40.12平方公尺，用途住家用。',
        '（2）附屬建物：無。',
        '3、共有部分：無。',
        '4、車位：□有（汽車停車位＿＿＿個、機車停車位＿＿＿個）■無。',
        '5、□有■無設定他項權利，若有，權利種類：＿＿＿。',
        '6、□有■無查封登記。',
        '（二）租賃範圍：',
        '1、租賃住宅■全部□部分：第＿＿＿層□房間＿＿＿間□第＿＿＿室，面積＿＿＿平方公尺（如「租賃住宅位置格局示意圖」標註之租賃範圍）。',
        '2、車位（如無則免填）：',
        '（1）汽車停車位種類及編號：地上（下）第＿＿＿層□平面式停車位□機械式停車位，編號第＿＿＿號車位＿＿＿個。（如無則免填）',
        '（2）機車停車位：地上（下）第＿＿＿層編號第＿＿＿號或其位置示意圖。',
        '（3）使用時間：□全日□日間□夜間□其他＿＿＿。',
        '3、租賃附屬設備：□有■無附屬設備，若有，詳如附件一租賃標的現況確認書。',
        '4、其他：無。',
      ].join('\n'),
    );
  });

  it('沒有登記標示（沒有 premises 這個鍵）和 premises 是空物件印出的條文相同，都是公告的空白表單', () => {
    const none = { ...BASE, premises: undefined, premisesTerms: undefined };
    expect(point(2, { ...none, premises: {} })).toBe(point(2, none));
    expect(point(2, none)).toContain('2、專有部分建號01234-000，權利範圍全部，面積共計＿＿＿平方公尺。');
    expect(point(2, none)).toContain('（2）附屬建物用途＿＿＿，面積＿＿＿平方公尺。');
    expect(point(2, none)).toContain('4、其他：＿＿＿。');
  });
});

describe('第二條租賃標的：標示', () => {
  it('小段留空時不印空的小段', () => {
    const text = point(2, withMark({ landSubSection: undefined }));
    expect(text).toContain('（基地坐落測試段123-4地號。）');
    expect(text).not.toContain('小段');
  });

  it('段與小段已經寫了「段」「小段」時不重複', () => {
    expect(point(2, withMark({ landSection: '測試段', landSubSection: '一小段' }))).toContain('（基地坐落測試段一小段123-4地號。）');
  });

  it('沒有門牌：門牌印空格，印房屋稅籍編號；有門牌時留著的稅籍編號不印', () => {
    const none = point(2, { ...withMark({ noDoorplate: true, houseTaxNo: 'A1234567' }), propertyAddress: '' });
    expect(none).toContain('1、門牌：＿＿＿（基地坐落');
    expect(none).toContain('其房屋稅籍編號：A1234567或其位置略圖。');
    expect(point(2, withMark({ noDoorplate: false, houseTaxNo: 'A1234567' }))).not.toContain('A1234567');
  });

  it('主建物逐層，共計是各層加總（小數相加不出現浮點誤差）；用層次寫了「層」時不重複', () => {
    const text = point(2, withMark({ mainFloors: [{ floor: '1', area: 10.1 }, { floor: '2層', area: 20.2 }, { floor: '3', area: 0.7 }] }));
    expect(text).toContain('（1）主建物面積：1層10.1平方公尺，2層20.2平方公尺，3層0.7平方公尺共計31平方公尺，用途住家用。');
  });

  it('附屬建物與共有部分有填時逐筆印', () => {
    const text = point(
      2,
      withMark({
        accessoryBuildings: [{ use: '陽台', area: 5 }, { use: '雨遮', area: 2.5 }],
        commonParts: [{ buildingNo: '01235-000', rightsScope: '10000分之123', area: 8.88 }],
      }),
    );
    expect(text).toContain('（2）附屬建物用途陽台，面積5平方公尺；用途雨遮，面積2.5平方公尺。');
    expect(text).toContain('3、共有部分建號01235-000，權利範圍10000分之123，持分面積8.88平方公尺。');
  });

  it('權利範圍是共有人的應有部分時印「N分之M」；沒有權利範圍時印空格', () => {
    expect(point(2, { ...BASE, rightsScope: { kind: 'share', num: 1, den: 3 } })).toContain('權利範圍3分之1，面積共計');
    expect(point(2, { ...BASE, rightsScope: undefined })).toContain('權利範圍＿＿＿，面積共計');
  });
});

/** 多筆附屬建物與共有部分、主建物兩層、汽車位在地下、機車位在地上。 */
const MULTI: PremisesMark = {
  mainFloors: [
    { floor: '5', area: 40.12 },
    { floor: '6', area: 30 },
  ],
  accessoryBuildings: [
    { use: '陽台', area: 5 },
    { use: '露台', area: 3 },
  ],
  commonParts: [
    { buildingNo: '01235-000', rightsScope: '1/10', area: 5 },
    { buildingNo: '01236-000', rightsScope: '1/20', area: 3 },
  ],
  hasParking: true,
  carSpaces: 1,
  motorcycleSpaces: 1,
  carParking: { level: 'below', floor: 'B1', kind: 'flat', spaceNo: '12' },
  motorcycleParking: { level: 'above', floor: '1', spaceNo: '5' },
};

describe('第二條租賃標的：填寫後的寫法都登記在差異清單（#1337 第 11 項）', () => {
  it('主建物隨列數、多筆附屬建物與共有部分用「；」相接、「地上（下）」印成其中一個：每一行都有登記的寫法', () => {
    const lines = point(2, withMark(MULTI)).split('\n');
    const lineStarting = (prefix: string) => canonical(lines.find((l) => l.startsWith(prefix)) ?? '');
    expect(lineStarting('（1）主建物面積')).toBe(canonical('（1）主建物面積：5層40.12平方公尺，6層30平方公尺共計70.12平方公尺，用途住家用。'));
    expect(lineStarting('（2）附屬建物')).toBe(canonical('（2）附屬建物用途陽台，面積5平方公尺；用途露台，面積3平方公尺。'));
    expect(lineStarting('3、共有部分')).toBe(canonical('3、共有部分建號01235-000，權利範圍1/10，持分面積5平方公尺；建號01236-000，權利範圍1/20，持分面積3平方公尺。'));
    for (const prefix of ['（1）主建物面積', '（2）附屬建物', '3、共有部分', '（1）汽車停車位種類及編號', '（2）機車停車位']) {
      const line = lineStarting(prefix);
      expect(
        LEASE_NOTICE_FILLING_RULES.some((rule) => line.includes(canonical(rule.ours))),
        `${prefix} 填寫後的寫法沒有登記在 LEASE_NOTICE_FILLING_RULES`,
      ).toBe(true);
    }
  });
});

describe('第二條租賃標的：車位', () => {
  const parking: PremisesMark = {
    hasParking: true,
    carSpaces: 2,
    motorcycleSpaces: 1,
    carParking: { level: 'below', floor: 'B1', kind: 'mechanical', spaceNo: '12' },
    motorcycleParking: { level: 'above', floor: '1', spaceNo: '5' },
  };

  it('有車位：印個數、汽車與機車停車位的位置與選的使用時間', () => {
    const text = point(2, { ...withMark(parking), premisesTerms: { ...FILLED_PREMISES_TERMS, parkingUse: 'night' } });
    expect(text).toContain('4、車位：■有（汽車停車位2個、機車停車位1個）□無。');
    expect(text).toContain('（1）汽車停車位種類及編號：地下第B1層□平面式停車位■機械式停車位，編號第12號車位2個。（如無則免填）');
    expect(text).toContain('（2）機車停車位：地上第1層編號第5號或其位置示意圖。');
    expect(text).toContain('（3）使用時間：□全日□日間■夜間□其他＿＿＿。');
  });

  it('使用時間選「其他」印說明；沒選時四個框都不勾', () => {
    expect(point(2, { ...withMark(parking), premisesTerms: { ...FILLED_PREMISES_TERMS, parkingUse: 'other', parkingUseNote: '週末' } })).toContain('□全日□日間□夜間■其他週末。');
    expect(point(2, withMark(parking))).toContain('（3）使用時間：□全日□日間□夜間□其他＿＿＿。');
  });

  it('沒有車位：留著的使用時間與車位位置不印', () => {
    const text = point(2, { ...withMark({ ...parking, hasParking: false }), premisesTerms: { ...FILLED_PREMISES_TERMS, parkingUse: 'all_day' } });
    expect(text).toContain('4、車位：□有（汽車停車位＿＿＿個、機車停車位＿＿＿個）■無。');
    expect(text).toContain('（1）汽車停車位種類及編號：地上（下）第＿＿＿層□平面式停車位');
    expect(text).toContain('（3）使用時間：□全日□日間□夜間□其他＿＿＿。');
  });

  it('只填了一種個數：沒填的那一種印空格，不印成 0 個（#1337）；送簽前由缺漏「車位個數」擋下', () => {
    expect(point(2, withMark({ ...parking, carSpaces: undefined }))).toContain('4、車位：■有（汽車停車位＿＿＿個、機車停車位1個）□無。');
    expect(point(2, withMark({ ...parking, motorcycleSpaces: undefined }))).toContain('4、車位：■有（汽車停車位2個、機車停車位＿＿＿個）□無。');
    expect(point(2, withMark({ ...parking, carSpaces: undefined, motorcycleSpaces: undefined }))).toContain('4、車位：■有（汽車停車位＿＿＿個、機車停車位＿＿＿個）□無。');
  });

  it('只有機車位時，汽車停車位照公告印空白', () => {
    const text = point(2, withMark({ ...parking, carSpaces: 0 }));
    expect(text).toContain('（汽車停車位0個、機車停車位1個）');
    expect(text).toContain('（1）汽車停車位種類及編號：地上（下）第＿＿＿層');
  });
});

describe('第二條租賃標的：使用者已經寫了字尾時不再加一次（#1337 第 10 項，做法同樓層）', () => {
  it('室號：填「301室」印「第301室」，不印「第301室室」', () => {
    const text = point(2, withTerms({ scope: 'part', partFloor: '3', partRoomKind: 'unit', partUnitNo: '301室', partArea: 20 }));
    expect(text).toContain('■第301室，面積20平方公尺');
    expect(text).not.toContain('室室');
  });

  it('地號：填「123-4地號」印「123-4地號」，不印「地號地號」', () => {
    const text = point(2, withMark({ landLotNos: '123-4地號' }));
    expect(text).toContain('（基地坐落測試段一小段123-4地號。）');
    expect(text).not.toContain('地號地號');
  });

  it('車位編號：填「12號」印「編號第12號車位」，機車位同樣', () => {
    const text = point(2, withMark({ hasParking: true, carSpaces: 1, motorcycleSpaces: 1, carParking: { level: 'below', floor: 'B1', kind: 'flat', spaceNo: '12號' }, motorcycleParking: { floor: '1', spaceNo: '5號' } }));
    expect(text).toContain('編號第12號車位1個');
    expect(text).toContain('編號第5號或其位置示意圖');
    expect(text).not.toContain('號號');
  });

  it('車位編號：填「12號車位」印「編號第12號車位」，不印「號車位號車位」（#1337 第二段）', () => {
    const text = point(2, withMark({ hasParking: true, carSpaces: 1, motorcycleSpaces: 0, carParking: { level: 'below', floor: 'B1', kind: 'flat', spaceNo: '12號車位' } }));
    expect(text).toContain('編號第12號車位1個');
    expect(text).not.toContain('號車位號車位');
    expect(text).not.toContain('車位車位');
  });

  it('只填字尾的欄位印空格，不印空字串：樓層「層」、室號「室」、地號「地號」、車位編號「號」與「號車位」', () => {
    const part = point(2, withTerms({ scope: 'part', partFloor: '層', partRoomKind: 'unit', partUnitNo: '室', partArea: 20 }));
    expect(part).toContain('第＿＿＿層□房間＿＿＿間■第＿＿＿室，面積20平方公尺');
    const lot = point(2, withMark({ landLotNos: '地號' }));
    expect(lot).toContain('＿＿＿地號');
    const parking = point(2, withMark({ hasParking: true, carSpaces: 1, motorcycleSpaces: 1, carParking: { level: 'below', floor: '層', kind: 'flat', spaceNo: '號車位' }, motorcycleParking: { floor: '層', spaceNo: '號' } }));
    expect(parking).toContain('地下第＿＿＿層■平面式停車位');
    expect(parking).toContain('編號第＿＿＿號車位1個');
    expect(parking).toContain('編號第＿＿＿號或其位置示意圖');
    const range = partRangeText({ partFloor: '層', partRoomKind: 'unit', partUnitNo: '室', partArea: 20 });
    expect(range).toBe('第＿＿＿層第＿＿＿室，面積20平方公尺');
  });

  it('沒有重複字尾的值照舊；空白前後去掉', () => {
    expect(point(2, withTerms({ scope: 'part', partFloor: '3', partRoomKind: 'unit', partUnitNo: ' 301 ', partArea: 20 }))).toContain('■第301室，面積');
  });
});

describe('第二條租賃標的：租賃範圍、他項權利、查封與其他', () => {
  it('出租一部分：印樓層與房間數或室號與面積；選室號時留著的房間數不印', () => {
    const rooms = point(2, withTerms({ scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partUnitNo: '301', partArea: 20.5 }));
    expect(rooms).toContain('1、租賃住宅□全部■部分：第3層■房間2間□第＿＿＿室，面積20.5平方公尺（如「租賃住宅位置格局示意圖」標註之租賃範圍）。');
    const unit = point(2, withTerms({ scope: 'part', partFloor: '3', partRoomKind: 'unit', partRooms: 2, partUnitNo: '301', partArea: 20.5 }));
    expect(unit).toContain('第3層□房間＿＿＿間■第301室，面積20.5平方公尺');
  });

  it('改回「全部」之後，留著的樓層、房間與面積不印', () => {
    const text = point(2, withTerms({ scope: 'whole', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20.5 }));
    expect(text).toContain('1、租賃住宅■全部□部分：第＿＿＿層□房間＿＿＿間□第＿＿＿室，面積＿＿＿平方公尺');
  });

  it('他項權利選「有」印種類；選「無」時留著的種類不印；查封印有或無', () => {
    expect(point(2, withTerms({ encumbrance: 'yes', encumbranceKind: '抵押權', seizure: 'yes' }))).toContain('5、■有□無設定他項權利，若有，權利種類：抵押權。\n6、■有□無查封登記。');
    const stale = point(2, withTerms({ encumbrance: 'no', encumbranceKind: '抵押權' }));
    expect(stale).toContain('5、□有■無設定他項權利，若有，權利種類：＿＿＿。');
    expect(stale).not.toContain('抵押權');
  });

  it('沒選過他項權利與查封時，兩個框都不勾', () => {
    const text = point(2, { ...BASE, premisesTerms: {} });
    expect(text).toContain('5、□有□無設定他項權利');
    expect(text).toContain('6、□有□無查封登記。');
  });

  it('其他有填就印', () => {
    expect(point(2, withTerms({ otherNote: '另有儲藏室一間' }))).toContain('4、其他：另有儲藏室一間。');
  });
});

describe('第二十三條當事人及其基本資料', () => {
  it('線上簽署：承租人在前、出租人在後；不印統一編號這一格；個人印姓名與戶籍地址、通訊地址、聯絡電話', () => {
    expect(point(23, BASE, 'online')).toBe(
      [
        '本契約應記載當事人及其基本資料：',
        '（一）承租人之姓名：李小姐、戶籍地址：新北市（示範）板橋區測試街 20 號、通訊地址：新北市（示範）板橋區測試街 20 號 5 樓、聯絡電話：0922-000-222。',
        '（二）出租人之姓名：王大明、戶籍地址：臺北市（示範）大安區測試路 10 號、通訊地址：臺北市（示範）大安區測試路 10 號 3 樓、聯絡電話：0912-000-111。',
      ].join('\n'),
    );
  });

  it('紙本簽署：統一編號（身分證明文件編號）印空格，留給當事人自己填', () => {
    const text = point(23, BASE, 'paper');
    expect(text).toContain('（一）承租人之姓名：李小姐、統一編號（身分證明文件編號）：＿＿＿、戶籍地址：');
    expect(text).toContain('（二）出租人之姓名：王大明、統一編號（身分證明文件編號）：＿＿＿、戶籍地址：');
  });

  it('公司：標籤換成名稱與營業登記地址，仍印通訊地址與聯絡電話', () => {
    const text = point(23, { ...BASE, partyA: { ...FILLED_LESSOR_CONTACT, kind: 'company' }, landlordName: '示範不動產有限公司' });
    expect(text).toContain('（二）出租人之名稱：示範不動產有限公司、營業登記地址：臺北市（示範）大安區測試路 10 號、通訊地址：臺北市（示範）大安區測試路 10 號 3 樓、聯絡電話：0912-000-111。');
  });

  it('沒填的欄位印空格，不用別的欄位代替', () => {
    const text = point(23, { ...BASE, partyA: undefined, partyB: undefined, tenantName: '' });
    expect(text).toContain('（一）承租人之姓名：＿＿＿、戶籍地址：＿＿＿、通訊地址：＿＿＿、聯絡電話：＿＿＿。');
    expect(text).toContain('（二）出租人之姓名：王大明、戶籍地址：＿＿＿、通訊地址：＿＿＿、聯絡電話：＿＿＿。');
  });
});

describe('第二十條通知：郵寄用通訊地址，電子郵件與簡訊用契約上既有的資料', () => {
  it('第二十條不印地址：郵寄的地址就是第二十三條的通訊地址；選電子郵件印雙方 Email，選簡訊不多印欄位', () => {
    const sms = { ...BASE, leaseTerms: { ...FILLED_LEASE_NOTICE_TERMS, electronicNotice: 'agreed' as const, electronicNoticeWays: ['sms' as const] } };
    expect(point(20, sms)).toContain('□電子郵件信箱：＿＿＿■手機簡訊□即時通訊軟體');
    expect(point(20, BASE)).toContain('■電子郵件信箱：出租人 owner@example.com、承租人 lee@example.com');
    expect(point(20, BASE)).toContain('應以本契約所記載之地址為準');
    expect(point(23, BASE)).toContain('通訊地址：新北市（示範）板橋區測試街 20 號 5 樓');
  });
});

describe('有填寫時才出現的寫法都有登記', () => {
  it('每一筆的公告原文真的在第二點，登記的寫法真的印在填好的條文裡', () => {
    const official = canonical(OFFICIAL_RECORDED_POINTS[1].body);
    const printed = canonical([point(2, withMark({ landSubSection: undefined })), point(2), point(2, withMark(MULTI))].join('\n'));
    expect(LEASE_NOTICE_FILLING_RULES.length).toBeGreaterThan(0);
    for (const rule of LEASE_NOTICE_FILLING_RULES) {
      expect(rule.where).toBe('第二點');
      expect(official, rule.official).toContain(canonical(rule.official));
      expect(printed, rule.ours).toContain(canonical(rule.ours));
      expect(rule.reason.length).toBeGreaterThan(10);
    }
  });
});
