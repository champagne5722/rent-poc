// 住宅租賃契約書範本 v7 的第二條租賃標的與第二十三條當事人及其基本資料（#1337）。
// 租賃標的的寫法也給包租契約書 v6 第一條與轉租契約書 v5 第二條用（#1317）：三份公告只差 PremisesWording 的三處，由呼叫端傳入。
//
// 文字照公告第二點、第二十三點。沒有值的填寫處印底線、勾選框不勾，不印成雙方已經約定；有值時印值。
// 資料來源：登記標示（`premises`，由物件帶入）、契約自己的項目（`premisesTerms`）、建號（`propertyBuildingNo`）、門牌（`propertyAddress`）、權利範圍（`rightsScope`）、
// 當事人的聯絡資料（`partyA`、`partyB`）。選項切換之後不適用的舊值不印：改回「全部」之後的樓層與面積、沒有車位時的使用時間、選「無」時的他項權利種類。
// 登記標示是空物件與沒有這個鍵視為同一件事：兩者都印公告的空白表單；有登記標示之後，沒有的附屬建物與共有部分印「無」。
// 和公告原文不同的地方登記在 deviations.ts（空白草稿的差異在 LEASE_NOTICE_DEVIATIONS，有填寫時才出現的寫法在 LEASE_NOTICE_FILLING_RULES）。
// 只有純函式與字串，client 端也能引用。

import { rightsScopeText } from '../contract-clauses';
import { contractEquipmentAnnex } from '../equipment';
import { items, paragraphs } from '../lease-family-clauses';
import type { PremisesMark } from '../premises-mark';
import { BLANK, box, fill } from '../official-forms';
import type { SigningMethod } from '../signing-module/provider';
import type { LeaseContractFields, LeasePartyContact, LeasePremisesFields, LeasePremisesTerms, LeaseTermsFields } from '../types';

/** 條文與示意圖頁讀的欄位。三種租賃類契約都有。 */
export type PremisesClauseFields = LeaseTermsFields & LeasePremisesFields;

/** 公告文字不同的三處。其餘文字三份公告相同。 */
export interface PremisesWording {
  /** 基地坐落的括號裡，地號之後有沒有句號。 */
  landEnd: string;
  /** 汽車停車位「編號第＿」之後的文字。`count` 是汽車停車位的個數，沒有時是空格。 */
  carSpaceEnd: (count: string) => string;
  /** 有附屬設備時的文字。 */
  equipment: string;
}

/** 住宅租賃公告第二點。 */
const LEASE_WORDING: PremisesWording = {
  landEnd: '。',
  carSpaceEnd: (count) => `號車位${count}個。（如無則免填）`,
  equipment: '若有，詳如附件一租賃標的現況確認書。',
};

/** 住宅包租公告第一點與住宅轉租公告第二點，兩份的這三處相同。 */
export const LEASE_FAMILY_PREMISES_WORDING: PremisesWording = {
  landEnd: '',
  carSpaceEnd: () => '號。',
  equipment: '若有，除另有附屬設備清單外，詳如後附租賃標的現況確認書（如附件一）。',
};

/** 面積與個數的數字：最多兩位小數，去掉多餘的零（浮點相加的誤差也在這裡去掉）。 */
const num = (n: number | undefined): string => (typeof n === 'number' && Number.isFinite(n) ? String(Math.round(n * 100) / 100) : BLANK);
const text = (v: string | undefined): string => (typeof v === 'string' && v.trim() !== '' ? v.trim() : '');
/** 使用者已經寫了「段」「小段」「層」時不再加一次。 */
const withSuffix = (value: string, suffix: string): string => (value.endsWith(suffix) ? value : `${value}${suffix}`);
/**
 * 條文已經接了字尾的欄位（層、室、地號、號、號車位）：使用者已經寫了字尾時去掉，不印兩次。樓層與其他欄位共用這一個做法。
 * 一欄可以有幾種字尾（車位編號：「12號車位」或「12號」），取第一個符合的。去掉之後沒有東西（只填了字尾）時印空格。
 */
const bareOf = (value: string | undefined, ...suffixes: string[]): string => {
  const v = text(value);
  const hit = suffixes.find((suffix) => v.endsWith(suffix));
  return hit ? v.slice(0, -hit.length).trim() : v;
};
const bare = (value: string | undefined, suffix: string): string => bareOf(value, suffix);
const fillBare = (value: string | undefined, ...suffixes: string[]): string => bareOf(value, ...suffixes) || BLANK;
const floorText = (floor: string | undefined): string => fillBare(floor, '層');

/** 登記標示有沒有填過任何東西。空物件和沒有鍵相同。 */
const markPresent = (mark: PremisesMark | undefined): mark is PremisesMark => mark !== undefined && Object.values(mark).some((v) => v !== undefined);

function landLine(mark: PremisesMark, end: string): string {
  const section = text(mark.landSection);
  const sub = text(mark.landSubSection);
  const lot = bare(mark.landLotNos, '地號');
  // 小段留空時不印空的小段；整段都還沒填時照公告印空白表單
  const subPart = sub ? withSuffix(sub, '小段') : section || lot ? '' : `${BLANK}小段`;
  return `（基地坐落${section ? withSuffix(section, '段') : `${BLANK}段`}${subPart}${lot || BLANK}地號${end}）`;
}

function mainBuildingLine(mark: PremisesMark): string {
  const floors = mark.mainFloors ?? [];
  const use = fill(mark.mainUse);
  if (floors.length === 0) return `（1）主建物面積：${BLANK}層${BLANK}平方公尺，${BLANK}層${BLANK}平方公尺，${BLANK}層${BLANK}平方公尺共計${BLANK}平方公尺，用途${use}。`;
  const total = floors.reduce((sum, f) => sum + f.area, 0);
  return `（1）主建物面積：${floors.map((f) => `${floorText(f.floor)}層${num(f.area)}平方公尺`).join('，')}共計${num(total)}平方公尺，用途${use}。`;
}

function parkingLines(mark: PremisesMark, terms: LeasePremisesTerms, wording: PremisesWording): { summary: string; car: string; motorcycle: string; useTime: string } {
  const has = mark.hasParking;
  const summary = `${box(has === true)}有（汽車停車位${has === true ? num(mark.carSpaces) : BLANK}個、機車停車位${has === true ? num(mark.motorcycleSpaces) : BLANK}個）${box(has === false)}無`;
  const car = has === true && (mark.carSpaces ?? 0) > 0 ? mark.carParking : undefined;
  const moto = has === true && (mark.motorcycleSpaces ?? 0) > 0 ? mark.motorcycleParking : undefined;
  const levelText = (level: 'above' | 'below' | undefined) => (level === 'above' ? '地上' : level === 'below' ? '地下' : '地上（下）');
  const use = has === true ? terms.parkingUse : undefined;
  return {
    summary,
    car: `${levelText(car?.level)}第${floorText(car?.floor)}層${box(car?.kind === 'flat')}平面式停車位${box(car?.kind === 'mechanical')}機械式停車位，編號第${fillBare(car?.spaceNo, '號車位', '號')}${wording.carSpaceEnd(car ? num(mark.carSpaces) : BLANK)}`,
    motorcycle: `${levelText(moto?.level)}第${floorText(moto?.floor)}層編號第${fillBare(moto?.spaceNo, '號車位', '號')}號或其位置示意圖。`,
    useTime: `${box(use === 'all_day')}全日${box(use === 'day')}日間${box(use === 'night')}夜間${box(use === 'other')}其他${use === 'other' ? fill(terms.parkingUseNote) : BLANK}。`,
  };
}

function scopeLine(terms: LeasePremisesTerms): string {
  const part = terms.scope === 'part';
  const rooms = part && terms.partRoomKind === 'rooms';
  const unit = part && terms.partRoomKind === 'unit';
  return `租賃住宅${box(terms.scope === 'whole')}全部${box(part)}部分：第${part ? floorText(terms.partFloor) : BLANK}層${box(rooms)}房間${rooms ? num(terms.partRooms) : BLANK}間${box(unit)}第${unit ? fillBare(terms.partUnitNo, '室') : BLANK}室，面積${part ? num(terms.partArea) : BLANK}平方公尺（如「租賃住宅位置格局示意圖」標註之租賃範圍）。`;
}

/**
 * 位置格局示意圖頁標明的租賃範圍（#1337）：「第3層房間2間，面積20平方公尺」或「第3層第301室，面積20平方公尺」。
 * 寫法同 scopeLine，樓層、室號的字尾也照同一套處理。沒填的項目印空白。
 */
export function partRangeText(terms: LeasePremisesTerms): string {
  const where = terms.partRoomKind === 'rooms' ? `房間${num(terms.partRooms)}間` : terms.partRoomKind === 'unit' ? `第${fillBare(terms.partUnitNo, '室')}室` : '';
  return `第${floorText(terms.partFloor)}層${where}，面積${num(terms.partArea)}平方公尺`;
}

/**
 * 門牌與無門牌時的房屋稅籍編號（公告第二點（一）1）。第二條與位置格局示意圖頁用同一個判斷，兩處才不會前後矛盾（#1337）。
 * 沒有門牌（登記標示選了「無門牌」）時門牌留空，改寫房屋稅籍編號；有門牌時只有門牌。沒填的值是空字串。
 */
export function doorplateOf(f: PremisesClauseFields): { noDoorplate: boolean; address: string; houseTaxNo: string } {
  const noDoorplate = markPresent(f.premises) && f.premises.noDoorplate === true;
  return {
    noDoorplate,
    address: noDoorplate ? '' : text(f.propertyAddress),
    houseTaxNo: noDoorplate ? text(f.premises?.houseTaxNo) : '',
  };
}

/** 租賃標的：住宅租賃與轉租是第二條，包租是第一條。沒有帶 `wording` 時是住宅租賃公告的文字。 */
export function premisesClause(f: PremisesClauseFields, wording: PremisesWording = LEASE_WORDING): string {
  const mark = markPresent(f.premises) ? f.premises : undefined;
  const m: PremisesMark = mark ?? {};
  const terms = f.premisesTerms ?? {};
  const scope = f.rightsScope ? rightsScopeText(f.rightsScope) : BLANK;
  const hasEquipment = contractEquipmentAnnex(f).length > 0;
  const { noDoorplate } = doorplateOf(f);
  const accessory = m.accessoryBuildings ?? [];
  const common = m.commonParts ?? [];
  const parking = parkingLines(m, terms, wording);
  const other = text(terms.otherNote);
  // 登記標示填過之後，選填的項目沒有就印「無」；整份都還沒填時照公告印空白表單
  const none = mark !== undefined;
  const yes = terms.encumbrance === 'yes';
  return paragraphs(
    '（一）租賃住宅標示：',
    `1、門牌：${noDoorplate ? BLANK : fill(f.propertyAddress)}${landLine(m, wording.landEnd)}。無門牌者，其房屋稅籍編號：${noDoorplate ? fill(m.houseTaxNo) : BLANK}或其位置略圖。`,
    `2、專有部分建號${fill(f.propertyBuildingNo)}，權利範圍${scope}，面積共計${num(m.exclusiveArea)}平方公尺。`,
    mainBuildingLine(m),
    accessory.length > 0
      ? `（2）附屬建物${accessory.map((a) => `用途${a.use}，面積${num(a.area)}平方公尺`).join('；')}。`
      : none
        ? '（2）附屬建物：無。'
        : `（2）附屬建物用途${BLANK}，面積${BLANK}平方公尺。`,
    common.length > 0
      ? `3、共有部分${common.map((c) => `建號${c.buildingNo}，權利範圍${c.rightsScope}，持分面積${num(c.area)}平方公尺`).join('；')}。`
      : none
        ? '3、共有部分：無。'
        : `3、共有部分建號${BLANK}，權利範圍${BLANK}，持分面積${BLANK}平方公尺。`,
    `4、車位：${parking.summary}。`,
    `5、${box(yes)}有${box(terms.encumbrance === 'no')}無設定他項權利，若有，權利種類：${yes ? fill(terms.encumbranceKind) : BLANK}。`,
    `6、${box(terms.seizure === 'yes')}有${box(terms.seizure === 'no')}無查封登記。`,
    '（二）租賃範圍：',
    `1、${scopeLine(terms)}`,
    '2、車位（如無則免填）：',
    `（1）汽車停車位種類及編號：${parking.car}`,
    `（2）機車停車位：${parking.motorcycle}`,
    `（3）使用時間：${parking.useTime}`,
    `3、租賃附屬設備：${box(hasEquipment)}有${box(!hasEquipment)}無附屬設備，${wording.equipment}`,
    `4、其他：${other || (none || Object.values(terms).some((v) => v !== undefined) ? '無' : BLANK)}。`,
  );
}

/** 一方當事人的一行。統一編號平台不蒐集：線上簽署不印這一格，紙本印空格，留給當事人自己填。個人與公司只換標籤。 */
function partyLine(title: string, name: string, contact: LeasePartyContact | undefined, method: SigningMethod): string {
  const company = contact?.kind === 'company';
  const id = method === 'paper' ? `統一編號（身分證明文件編號）：${BLANK}、` : '';
  return `${title}之${company ? '名稱' : '姓名'}：${fill(name)}、${id}${company ? '營業登記地址' : '戶籍地址'}：${fill(contact?.registeredAddress)}、通訊地址：${fill(contact?.mailingAddress)}、聯絡電話：${fill(contact?.phone)}。`;
}

/** 第二十三條：當事人及其基本資料。承租人在前、出租人在後，和公告的次序相同。 */
export function partiesClause(f: LeaseContractFields, titles: { lessor: string; lessee: string }, method: SigningMethod): string {
  return paragraphs(
    '本契約應記載當事人及其基本資料：',
    items([partyLine(titles.lessee, f.tenantName, f.partyB, method), partyLine(titles.lessor, f.landlordName, f.partyA, method)]),
  );
}
