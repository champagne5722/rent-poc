import { PLATFORM_ORG_ID } from '../auth/config';
import { requestContext } from '../current-request-context';
import { withTx } from '../pg/database';
import type { Tx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';
import { brandOverrideCss, type BrandSurfaces, type Hex } from './brand';
import { readBrandOverride } from './store';
import { brandSurfacesOf, defaultBrandOf, loadThemeVars, type ThemeVars } from './theme-source';

// 設計系統設定頁與根版型的資料載入。只給伺服器端用。
// 設定頁只有平台營運者身分能開；根版型讀覆寫值時不看身分（每個後台頁面都要套用同一個品牌色）。

/** 平台營運者在這一頁開交易用的工單號（withTx 的 operator 脈絡必須帶）。 */
export const DESIGN_SYSTEM_TICKET = 'settings:design-system';

export type OperatorContext = Extract<RequestContext, { kind: 'operator' }>;

/** 在平台組織開營運者交易。稽核事件（含 withTx 自動寫的 operator.access）都在平台組織的鏈。 */
export function inPlatformTx<T>(rc: OperatorContext, fn: (tx: Tx<'operator'>) => Promise<T>): Promise<T> {
  return withTx({ kind: 'operator', operatorId: rc.userId, orgId: PLATFORM_ORG_ID, ticketId: DESIGN_SYSTEM_TICKET }, fn);
}

export interface DesignSystemData {
  /** 主題檔的變數（名稱帶 --）。 */
  vars: ThemeVars;
  /** 品牌色的預設值：主題檔的 --brand。 */
  defaultBrand: Hex;
  /** 平台營運者存的覆寫值。沒有是 null。 */
  override: Hex | null;
  surfaces: BrandSurfaces;
}

export type DesignSystemLoad = ({ kind: 'ok' } & DesignSystemData) | { kind: 'forbidden' };

/**
 * 設計系統展示站（總覽、元件頁、版型示範頁）能不能開：只有平台營運者身分。
 * 沒登入時丟 Unauthenticated，由頁面導向登入。示範頁的資料是固定的，不讀資料庫。
 */
export async function designSystemAccess(): Promise<'ok' | 'forbidden'> {
  const rc = await requestContext();
  return rc.kind === 'operator' ? 'ok' : 'forbidden';
}

/** 設定頁的資料。沒登入時丟 Unauthenticated，由頁面導向登入；不是平台營運者身分回 forbidden。 */
export async function loadDesignSystem(theme: 'linear' | 'reui' = 'linear'): Promise<DesignSystemLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'operator') return { kind: 'forbidden' };
  const vars = loadThemeVars(theme);
  // 只讀不開營運者交易：營運者交易會自動寫 operator.access，只看設定不該在稽核鏈留下事件
  const override = await readBrandOverrideAnyContext();
  return { kind: 'ok', vars, defaultBrand: defaultBrandOf(vars), override, surfaces: brandSurfacesOf(vars) };
}

/** 讀目前的覆寫值。表對 app_rw 只開讀取，內容只有一個色碼，所以用沒有身分的 control 脈絡讀。 */
export function readBrandOverrideAnyContext(): Promise<Hex | null> {
  return withTx({ kind: 'control' }, readBrandOverride);
}

/**
 * 根版型用：覆寫品牌色的 CSS。沒有覆寫時是空字串，頁面的輸出與沒有這個功能時相同。
 * 讀不到（例如資料庫暫時連不上）時也回空字串並記錯：品牌色退回預設，不讓整個後台因為一個顏色開不了。
 */
export async function loadBrandOverrideCss(): Promise<string> {
  try {
    return brandOverrideCss(await readBrandOverrideAnyContext());
  } catch (error) {
    console.error('讀不到品牌色的設定，改用預設值', error);
    return '';
  }
}
