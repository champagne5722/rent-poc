// 租賃標的（公告第二點）：租賃類契約共用的標籤、送簽前的缺漏與存草稿的形狀檢查（#1337）。
//
// 住宅租賃契約書、包租契約書 v6 與轉租契約書 v5（#1317）用同一份：哪些合約收，由 premisesProfileOf 依合約類型與範本版本決定。
// 資料分兩處，缺漏在這裡合成一份，順序照公告第二點的次序：
// - 登記標示（地號、面積、主建物、車位等）：`fields.premises`，型別與「還差哪幾項」的函式在 src/lib/premises-mark/，這裡不另寫一份必填集合。
// - 契約自己的項目（租賃範圍、車位使用時間、其他、他項權利與查封）與建號：`fields.premisesTerms`、`fields.propertyBuildingNo`。
// 每一項都沒有預設值：沒選過的不印成約定，送簽前列在「送簽前還差」。標籤同時是缺漏的 `field` 值。
// 只有純函式與常數，client 端也能引用。

import type { ContractType } from '../labels';
import { usesAgreedTerms } from '../lease-notice/agreed-terms';
import { hasAtMostTwoDecimals, missingPremisesItems, overPreciseAreas, type PremisesMark } from '../premises-mark';
import {
  LEASE_SCOPES,
  PARKING_USE_TIMES,
  PART_ROOM_KINDS,
  type LeaseContractFields,
  type LeasePremisesTerms,
  type TemplateBinding,
} from '../types';

/** 一份公告的哪幾點用到這一組欄位。條文的文字各照各的公告寫，不放這裡。 */
export interface LeasePremisesProfile {
  /** 租賃標的在公告的點次：租賃與轉租是第二點，包租是第一點。 */
  premisesPoint: number;
  /** 履行契約之通知的點次：租賃第二十點、轉租第二十一點、包租第二十點。 */
  noticePoint: number;
}

/** 住宅租賃公告：租賃標的第二點、通知第二十點。 */
export const LEASE_PREMISES_PROFILE: LeasePremisesProfile = { premisesPoint: 2, noticePoint: 20 };

/** 住宅包租公告：租賃標的第一點、通知第二十點。 */
export const MASTER_LEASE_PREMISES_PROFILE: LeasePremisesProfile = { premisesPoint: 1, noticePoint: 20 };

/** 住宅轉租公告：租賃標的第二點、通知第二十一點。 */
export const SUBLEASE_PREMISES_PROFILE: LeasePremisesProfile = { premisesPoint: 2, noticePoint: 21 };

/**
 * 這份合約有沒有租賃標的的欄位。沒有時回 null：存檔丟掉這組欄位，也不檢查、不印。
 * 住宅租賃契約的每個版本都收（v6 以下存著但不印）；包租從 v6 起、轉租從 v5 起才收，更早的版本行為不變（#1317）。
 */
export function premisesProfileOf(type: ContractType, binding: TemplateBinding): LeasePremisesProfile | null {
  if (type === 'lease') return LEASE_PREMISES_PROFILE;
  if (!usesAgreedTerms(type, binding)) return null;
  return type === 'master_lease' ? MASTER_LEASE_PREMISES_PROFILE : type === 'sublease' ? SUBLEASE_PREMISES_PROFILE : null;
}

/** 欄位與缺漏的名稱。登記標示自己的項目用 premises-mark 的標籤。 */
export const PREMISES_TERM_LABELS = {
  premisesTerms: '租賃標的的契約項目',
  doorplate: '門牌',
  buildingNo: '專有部分建號',
  rightsScope: '專有部分權利範圍',
  scope: '租賃住宅全部或部分',
  partFloor: '租賃範圍：樓層',
  partRoom: '租賃範圍：房間數或室號',
  partArea: '租賃範圍：面積',
  layoutDiagram: '租賃住宅位置格局示意圖',
  parkingUse: '車位使用時間',
  parkingUseNote: '車位使用時間的說明',
  otherNote: '租賃標的的其他事項',
  encumbrance: '有無設定他項權利',
  encumbranceKind: '他項權利的種類',
  seizure: '有無查封登記',
} as const;
const L = PREMISES_TERM_LABELS;

export const LEASE_SCOPE_OPTIONS = [
  { value: 'whole', label: '全部' },
  { value: 'part', label: '部分' },
] as const;

export const PART_ROOM_KIND_OPTIONS = [
  { value: 'rooms', label: '房間數' },
  { value: 'unit', label: '室號' },
] as const;

export const PARKING_USE_OPTIONS = [
  { value: 'all_day', label: '全日' },
  { value: 'day', label: '日間' },
  { value: 'night', label: '夜間' },
  { value: 'other', label: '其他' },
] as const;

export const YES_NO_OPTIONS = [
  { value: 'yes', label: '有' },
  { value: 'no', label: '無' },
] as const;

/** 字數上限：樓層與室號、他項權利的種類、車位使用時間的說明、其他、建號。 */
export const PREMISES_TEXT_MAX = 50;
export const ENCUMBRANCE_KIND_MAX = 100;
export const PARKING_USE_NOTE_MAX = 100;
export const PREMISES_OTHER_NOTE_MAX = 500;
/** 房間數與面積的上限。 */
export const PART_ROOMS_MAX = 99;
export const PART_AREA_MAX = 1_000_000;

const filled = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

/**
 * 位置格局示意圖有沒有附。出租一部分時公告引用這張圖標示租賃範圍（第二點（二）1），所以沒有圖時列為缺漏（主控的判斷）。
 * 看契約欄位的 `layoutDiagramId`：圖由伺服器寫入（POST /api/contracts/[id]/layout-diagram），編號存在才算有。
 * 檔案讀不讀得到不在這裡判斷：預覽與送簽產出 PDF 時讀檔，讀不到或內容不符就停止（src/lib/lease-premises/layout-diagram.ts）。
 */
export function hasLayoutDiagram(fields: Pick<LeaseContractFields, 'layoutDiagramId'>): boolean {
  return layoutDiagramIdOf(fields) !== undefined;
}

/** 契約引用的位置格局示意圖編號：非空字串才算，其餘（沒有這個鍵、空字串、不是文字）都是沒有。「有沒有圖」的判斷只寫在這裡。 */
export function layoutDiagramIdOf(fields: object): string | undefined {
  const id = (fields as { layoutDiagramId?: unknown }).layoutDiagramId;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/**
 * 專有部分權利範圍是空的時，送簽前檢查的提醒（不是缺漏，#1337）。
 * 權利範圍由伺服器端建立草稿時算出，業者改不了（PUT /api/contracts/[id] 丟掉請求的值）：屋主自管用最新核對的所有權部；
 * 業者代管讀不到屋主的所有權部，改用委託管理申請的值（registry.request_unit_marks，ownership/consent-facts.ts 的 practiceRightsScopeOf）；
 * 包租用這個案件來源申請的值，轉租用涵蓋這個單位、已簽完的包租契約的值（#1317）。
 * 兩個來源都沒有的（沒有所有權部資料的舊物件、委託人不在最新的所有權部）沒有這個值，列為缺漏會讓這份契約永遠送不出去。條文印空格，所以用提醒告訴業者這一格是空的。
 * 只有印這一格的版本才提醒（住宅租賃 v7、包租 v6、轉租 v5 起），呼叫端判斷。
 */
export const RIGHTS_SCOPE_EMPTY_NOTICE_MESSAGE = `${L.rightsScope}是空的，契約印空格。這一格由平台依所有權部資料帶入，草稿上不能修改，送簽前請確認。`;

export type PremisesIssueInput = Pick<LeaseContractFields, 'propertyAddress' | 'propertyBuildingNo' | 'premises' | 'premisesTerms' | 'layoutDiagramId'>;

/** 登記標示的項目對應的位置。照公告第二點的次序排：（一）標示，再（二）租賃範圍與車位。 */
export const PREMISES_ISSUE_ORDER = [
  'doorplate',
  'houseTaxNo',
  'landSection',
  'landLotNos',
  'buildingNo',
  'exclusiveArea',
  'mainFloors',
  'mainUse',
  'accessoryBuildings',
  'commonParts',
  'hasParking',
  'parkingSpaces',
  'encumbrance',
  'encumbranceKind',
  'seizure',
  'scope',
  'partFloor',
  'partRoom',
  'partArea',
  'layoutDiagram',
  'carParking',
  'motorcycleParking',
  'parkingUse',
  'parkingUseNote',
] as const;
type IssueKey = (typeof PREMISES_ISSUE_ORDER)[number];

/** 面積超過兩位小數時接在項目名稱後面，寫明怎麼改（#1492）。不替使用者四捨五入。 */
const AREA_DECIMALS_HINT = '（最多兩位小數，請改成兩位以內）';

/**
 * 送簽前的缺漏：租賃標的還沒填的項目，順序照公告第二點（門牌、基地坐落、建號、專有部分面積、主建物、附屬建物、共有部分、車位、他項權利、查封，再租賃範圍、車位的位置與使用時間）。
 * 面積超過兩位小數的也列（#1492），附屬建物與共有部分只有這種情形才列：存檔只擋新存的值，舊版草稿升版、物件的舊登記標示與續約帶入的值由這裡擋下。只有印租賃標的的範本版本呼叫這個函式。
 * 登記標示的缺漏取自 missingPremisesItems。權利範圍不列缺漏（見 RIGHTS_SCOPE_EMPTY_NOTICE_MESSAGE）。不適用的舊值不擋：改回「全部」之後的樓層與面積、沒有車位時的使用時間、選「無」時的他項權利種類。
 */
export function premisesIssues(input: PremisesIssueInput): string[] {
  const mark: PremisesMark | null = input.premises ?? null;
  const terms: LeasePremisesTerms = input.premisesTerms ?? {};
  const labelOf: Partial<Record<IssueKey, string>> = {};
  for (const item of missingPremisesItems(mark)) labelOf[item.key] = item.label;
  const has = new Set<IssueKey>(Object.keys(labelOf) as IssueKey[]);
  const add = (key: IssueKey, label: string) => {
    labelOf[key] = label;
    has.add(key);
  };
  for (const item of overPreciseAreas(mark ?? {})) add(item.key, `${item.label}${AREA_DECIMALS_HINT}`);
  // 沒有門牌時，登記標示會要房屋稅籍編號；有門牌時一定要有門牌
  if (mark?.noDoorplate !== true && !filled(input.propertyAddress)) add('doorplate', L.doorplate);
  if (!filled(input.propertyBuildingNo)) add('buildingNo', L.buildingNo);
  if (terms.encumbrance === undefined) add('encumbrance', L.encumbrance);
  else if (terms.encumbrance === 'yes' && !filled(terms.encumbranceKind)) add('encumbranceKind', L.encumbranceKind);
  if (terms.seizure === undefined) add('seizure', L.seizure);
  if (terms.scope === undefined) add('scope', L.scope);
  else if (terms.scope === 'part') {
    if (!filled(terms.partFloor)) add('partFloor', L.partFloor);
    const room = terms.partRoomKind === 'rooms' ? Number.isInteger(terms.partRooms) && (terms.partRooms ?? 0) >= 1 : terms.partRoomKind === 'unit' && filled(terms.partUnitNo);
    if (!room) add('partRoom', L.partRoom);
    if (!(typeof terms.partArea === 'number' && terms.partArea > 0)) add('partArea', L.partArea);
    else if (!hasAtMostTwoDecimals(terms.partArea)) add('partArea', `${L.partArea}${AREA_DECIMALS_HINT}`);
    if (!hasLayoutDiagram(input)) add('layoutDiagram', L.layoutDiagram);
  }
  if (mark?.hasParking === true) {
    if (terms.parkingUse === undefined) add('parkingUse', L.parkingUse);
    else if (terms.parkingUse === 'other' && !filled(terms.parkingUseNote)) add('parkingUseNote', L.parkingUseNote);
  }
  const ordered = PREMISES_ISSUE_ORDER.filter((key) => has.has(key)).map((key) => labelOf[key] as string);
  // 登記標示多了這裡不認得的項目時，接在最後，不掉掉
  const known = new Set<string>(PREMISES_ISSUE_ORDER);
  const extra = missingPremisesItems(mark).filter((item) => !known.has(item.key)).map((item) => item.label);
  return [...ordered, ...extra];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const CHOICES: Readonly<Record<'scope' | 'partRoomKind' | 'parkingUse' | 'encumbrance' | 'seizure', readonly string[]>> = {
  scope: LEASE_SCOPES,
  partRoomKind: PART_ROOM_KINDS,
  parkingUse: PARKING_USE_TIMES,
  encumbrance: ['yes', 'no'],
  seizure: ['yes', 'no'],
};
const CHOICE_LABELS = { scope: L.scope, partRoomKind: L.partRoom, parkingUse: L.parkingUse, encumbrance: L.encumbrance, seizure: L.seizure } as const;
const TEXT_LIMITS = {
  partFloor: [L.partFloor, PREMISES_TEXT_MAX],
  partUnitNo: [L.partRoom, PREMISES_TEXT_MAX],
  parkingUseNote: [L.parkingUseNote, PARKING_USE_NOTE_MAX],
  encumbranceKind: [L.encumbranceKind, ENCUMBRANCE_KIND_MAX],
  otherNote: [L.otherNote, PREMISES_OTHER_NOTE_MAX],
} as const;

/**
 * 存草稿（PUT /api/contracts/[id]）時 `premisesTerms` 的形狀檢查：不認得的鍵、不認得的選項、負數與非整數、過長的文字都回說明。
 * 只看形狀，選沒選完由送簽前的檢查擋。選項與數字清成 null 是清除。回 null 是沒問題。
 * `anyDecimals`：不限面積的小數位，只給住宅租賃 v6 以下的草稿存檔用（#1492，和 parsePremisesMark 相同）。
 */
export function premisesTermsInputError(value: unknown, { anyDecimals = false }: { anyDecimals?: boolean } = {}): string | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return `${L.premisesTerms}的格式有誤`;
  for (const [key, v] of Object.entries(value)) {
    if (v === null || v === undefined) {
      if (!Object.hasOwn(CHOICES, key) && !Object.hasOwn(TEXT_LIMITS, key) && !['partRooms', 'partArea'].includes(key)) return `${L.premisesTerms}有不認得的欄位`;
      continue;
    }
    if (Object.hasOwn(CHOICES, key)) {
      if (typeof v !== 'string' || !CHOICES[key as keyof typeof CHOICES].includes(v)) return `${CHOICE_LABELS[key as keyof typeof CHOICE_LABELS]}的選項有誤`;
    } else if (Object.hasOwn(TEXT_LIMITS, key)) {
      const [label, max] = TEXT_LIMITS[key as keyof typeof TEXT_LIMITS];
      if (typeof v !== 'string') return `${label}必須是文字`;
      if ([...v].length > max) return `${label}最多 ${max} 字`;
    } else if (key === 'partRooms') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > PART_ROOMS_MAX) return `${L.partRoom}的房間數必須是 1 到 ${PART_ROOMS_MAX} 的整數`;
    } else if (key === 'partArea') {
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > PART_AREA_MAX) return `${L.partArea}必須是大於 0 的平方公尺數`;
      if (!anyDecimals && !hasAtMostTwoDecimals(v)) return `${L.partArea}最多兩位小數`;
    } else {
      return `${L.premisesTerms}有不認得的欄位`;
    }
  }
  return null;
}

/** 存草稿時專有部分建號的形狀檢查：文字，最多 50 字。 */
export function buildingNoInputError(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return `${L.buildingNo}必須是文字`;
  return [...value].length > PREMISES_TEXT_MAX ? `${L.buildingNo}最多 ${PREMISES_TEXT_MAX} 字` : null;
}

/** 整理存檔的 premisesTerms：去掉 null 與空字串、前後空白，保留 0 與選項。格式已先經 premisesTermsInputError 檢查。 */
export function normalizePremisesTerms(value: Record<string, unknown>): LeasePremisesTerms {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string') {
      if (v.trim() !== '') out[key] = v.trim();
    } else out[key] = v;
  }
  return out as LeasePremisesTerms;
}

/** 整理存檔的建號：去掉前後空白，空字串與 null 是沒有。 */
export function normalizeBuildingNo(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}
