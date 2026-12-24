// 登記標示的型別（#1480，規格 #1478 第 4 點）。
// 登記標示是物件在建物登記簿標示部上的事實，加上車位（GLOSSARY「登記標示」「車位」，ADR-0120）。
// 物件的讀寫介面與租賃類契約草稿的 `premises` 鍵用同一個型別，所以放在這個獨立的模組，不放在 src/lib/types.ts。
// 欄位的編號對到 #1337 的欄位清單（留言 8038469250）。全部選填：登錄申請時得不填，之後分幾次補齊。

/** 停車位在地上或地下。 */
export type ParkingLevel = 'above' | 'below';

/** 汽車停車位是平面式或機械式。 */
export type CarParkingKind = 'flat' | 'mechanical';

/** 主建物的一層：層次與面積（平方公尺）。 */
export interface PremisesMainFloor {
  floor: string;
  area: number;
}

/** 一筆附屬建物：用途與面積（平方公尺），例如陽台、雨遮。 */
export interface PremisesAccessoryBuilding {
  use: string;
  area: number;
}

/** 一筆共有部分：建號、權利範圍（照謄本寫，例如 10000 分之 123）與這一戶依權利範圍分到的共有部分面積（平方公尺）。 */
export interface PremisesCommonPart {
  buildingNo: string;
  rightsScope: string;
  area: number;
}

/**
 * 汽車停車位的位置（2.5）。每一項都得先不填，填沒填齊由 missingPremisesItems 判斷。
 * 規格 #1478 第 4 點把四項寫成必有；這裡改成選填，才能只填一部分就存檔（#1480 驗收條件第 1 條）。
 */
export interface PremisesCarParking {
  level?: ParkingLevel;
  floor?: string;
  kind?: CarParkingKind;
  spaceNo?: string;
}

/** 機車停車位的位置（2.6）。每一項都得先不填。 */
export interface PremisesMotorcycleParking {
  level?: ParkingLevel;
  floor?: string;
  spaceNo?: string;
}

export interface PremisesMark {
  /** 1.2 這間房子沒有門牌 */
  noDoorplate?: boolean;
  /** 1.2 房屋稅籍編號，無門牌時填 */
  houseTaxNo?: string;
  /** 1.3 基地坐落：段 */
  landSection?: string;
  /** 1.3 小段，沒有小段就不填 */
  landSubSection?: string;
  /** 1.3 地號，多筆寫在同一格 */
  landLotNos?: string;
  /** 1.6 專有部分面積共計，平方公尺 */
  exclusiveArea?: number;
  /** 1.7 主建物逐層，平方公尺。共計由各層加總，不存 */
  mainFloors?: PremisesMainFloor[];
  /** 1.7 主建物用途 */
  mainUse?: string;
  /** 1.8 附屬建物 */
  accessoryBuildings?: PremisesAccessoryBuilding[];
  /** 1.9 共有部分 */
  commonParts?: PremisesCommonPart[];
  /** 2.1 有沒有附車位 */
  hasParking?: boolean;
  /** 2.1 汽車停車位個數 */
  carSpaces?: number;
  /** 2.1 機車停車位個數 */
  motorcycleSpaces?: number;
  /** 2.5 汽車停車位的位置 */
  carParking?: PremisesCarParking;
  /** 2.6 機車停車位的位置 */
  motorcycleParking?: PremisesMotorcycleParking;
}

/** 資料庫裡登記標示文件的版本。之後改結構（例如車位改成清單）時加一。 */
export const PREMISES_MARK_VERSION = 1;

/** 契約需要、但登記標示還沒填的項目。順序照 #1337 欄位清單。 */
export type PremisesMarkItem =
  | 'houseTaxNo'
  | 'landSection'
  | 'landLotNos'
  | 'exclusiveArea'
  | 'mainFloors'
  | 'mainUse'
  | 'hasParking'
  | 'parkingSpaces'
  | 'carParking'
  | 'motorcycleParking';

export interface MissingPremisesItem {
  key: PremisesMarkItem;
  label: string;
}

/** 物件的登記標示讀取介面回傳的內容。 */
export interface PropertyPremisesMark {
  /** 物件的登記標示。還沒有人填過時是 null。 */
  mark: PremisesMark | null;
  /** 契約需要的項目還差哪幾項 */
  missing: MissingPremisesItem[];
  /** 呼叫者能不能改 */
  can_edit: boolean;
  /** 最後修改時間（ISO 8601）。還沒有人填過時是 null */
  updated_at: string | null;
}
