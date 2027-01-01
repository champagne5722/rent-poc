import type { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { PROTOTYPES_HREF, prototypeHref } from '../prototype-cases';
import type { LawKey } from './laws';
import { R, type State, type Store, type Values } from './store';

// 規則檔與畫面之間的約定：能做的一件事、對話框要問什麼、各頁的網址。只有型別與純函式，不碰畫面。

export type Status = React.ComponentProps<typeof StatusTag>['status'];

export const ASSET_HOME_HREF = `${PROTOTYPES_HREF}/asset-home`;
export const ASSET_SALE_HREF = `${PROTOTYPES_HREF}/asset-sale`;
export const ASSET_MONEY_HREF = `${PROTOTYPES_HREF}/asset-money`;
export const ASSET_ENTRY_HREF = `${PROTOTYPES_HREF}/asset-entry`;
export const ASSET_DOCS_HREF = `${PROTOTYPES_HREF}/asset-docs`;
export const ASSET_MATTERS_HREF = `${PROTOTYPES_HREF}/asset-matters`;
/** 這幾頁以外的頁還沒做原型，由 prototypes/[...path] 顯示「尚未製作」。 */
const HOUSE = prototypeHref('/properties/house');

export const PATH = { house: ASSET_HOME_HREF, sale: ASSET_SALE_HREF, who: `${HOUSE}/who`, entry: ASSET_ENTRY_HREF, title: `${HOUSE}/title` };
export const rentPath = (id: string) => `${HOUSE}/rent/${id}`;
export const mandatePath = (id: string) => `${HOUSE}/mandate/${id}`;
export const casePath = (c: { type: string; id: string }) => (c.type === 'lease' ? rentPath(c.id) : c.type === 'mandate' ? mandatePath(c.id) : PATH.sale);
export const termsPath = (c: { type: string; id: string }) => `${casePath(c)}/terms`;
export const leaseTextPath = (id: string) => `${HOUSE}/rent/${id}/text`;
export const existingPath = (unit: string) => `${HOUSE}/existing/${unit}`;

export const VIEWS = { units: '單位', matters: '正在辦的事', money: '現金帳', docs: '文件' } as const;
export const viewPath = (view: 'matters' | 'money' | 'docs') => ({ matters: ASSET_MATTERS_HREF, money: ASSET_MONEY_HREF, docs: ASSET_DOCS_HREF })[view];
/** 修正現金帳的一筆：和記一筆同一張表單，先帶入原本的內容。 */
export const fixPath = (id: string) => `${ASSET_ENTRY_HREF}?fix=${id}`;
export const yuan = (n: number) => `${n < 0 ? '− ' : ''}${R.money(Math.abs(n))}\u00a0元`;

/** 能做的一件事。 */
export interface Act {
  label: string;
  /** 給報讀器的全名：同一頁有好幾顆同名按鈕時，寫清楚是哪一個。 */
  name?: string;
  /** 三選一：打開對話框、去另一頁、直接做。 */
  ask?: () => Ask;
  href?: string;
  run?: () => void;
  /** 現在做不到的原因。有寫就不能按，原因寫在旁邊。 */
  off?: string;
}
export interface Ui {
  store: Store;
  s: State;
  set: (change: (now: Store) => Store) => void;
  /** 做幾個動作。成功時寫一行結果，path 有給就換頁；被擋下時回原因，什麼都不變。 */
  act: (actions: object[], notice: string, path?: string) => string;
  /** 同上，但不換頁：結果寫在 path 那一頁，由表單自己換過去。 */
  save: (actions: object[], notice: string, path: string) => string;
  move: (path: string) => void;
  open: (ask: Ask) => void;
}

export interface Option {
  value: string;
  label: string;
  note?: string;
  /** 不能選的原因。 */
  off?: string;
}
export interface FieldDef {
  id: string;
  label: string;
  kind: 'text' | 'email' | 'date' | 'money' | 'number' | 'select' | 'radio' | 'checks' | 'file';
  options?: readonly Option[];
  hint?: string | ((v: Values) => string | undefined);
  placeholder?: string;
  /** 可以不填。 */
  optional?: boolean;
  /** 金額可以是 0。 */
  zero?: boolean;
  /** 沒填時寫什麼。 */
  missing?: string;
  /** 和前後的欄位並排。 */
  half?: boolean;
  show?: (v: Values) => boolean;
}
export type Errors = Record<string, string>;
export type Check = (v: Values) => Errors;

/** 開始或記下一件事的對話框。沒有欄位時是確認框。 */
export interface Ask {
  title: string;
  text: string;
  lines?: readonly string[];
  /** 依據哪些法律，收起來放在最下面。 */
  law?: readonly LawKey[];
  fields?: readonly FieldDef[];
  init?: Values;
  check?: Check;
  /** 改了一欄，跟著帶入別欄。 */
  fill?: (v: Values, changed: string) => Values;
  /** 送出那顆寫什麼。選項不同、做的事也不同時，跟著選項換。 */
  ok: string | ((v: Values) => string);
  cancel?: string;
  /** 只是看內容，沒有要做什麼。 */
  view?: boolean;
  /** 看內容時，左邊那顆按鈕要做的事。 */
  onCancel?: () => void;
  /** 回一句話表示擋下的原因。 */
  go: (v: Values) => string | void;
}
