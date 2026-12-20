import type { SingleAction, SingleRow, SingleSection, SingleTemplateProps, SingleValue, TypeLevel } from '@/components/reui/templates/SingleTemplate';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { NAV_LABEL } from '@/lib/nav/labels';
import { guardSource } from './catalog';
import { BRAND_MESSAGE, CHECK_NAME, brandPasses, checkBrand, checkText, deriveBrand, failureLines, parseHex, type BrandSurfaces, type Hex } from './brand';

// 設計系統的代號頁（#1132，/settings/design-system/tokens）：把主題檔的值與品牌色的狀態換成單欄版型（設定變體）的資料。畫面上的字都在這個檔與 brand.ts。
// 值一律從主題變數（vars，來源是 theme-linear.css）取，這裡只寫名稱與要讀哪一個變數，不寫數值。

export interface DesignSystemViewInput {
  /** 主題檔的變數（名稱帶 --）。 */
  vars: Readonly<Record<string, string>>;
  defaultBrand: Hex;
  /** 已經存的覆寫值。沒有是 null。 */
  saved: Hex | null;
  surfaces: BrandSurfaces;
}

export interface DesignSystemViewState {
  /** 色碼輸入框裡的字。 */
  input: string;
  /** 最近一個合法的色碼，選色器顯示它。 */
  lastValid: Hex;
  /** 請求送出中：按鈕先停用。 */
  busy: boolean;
  /** 伺服器回的錯誤（存檔被拒）。 */
  serverError?: string;
  notice?: 'saved' | 'reset';
}

export interface DesignSystemViewHandlers {
  onInput: (value: string) => void;
  onSave: () => void;
  onReset: () => void;
}

export const NOTICE_TEXT = { saved: '已儲存', reset: '已還原成預設' } as const;

/** 不是平台營運者時顯示的原因。 */
export const FORBIDDEN_NOTICE = `只有平台營運者身分能開啟${NAV_LABEL.designSystem}。請從左上角切換身分。`;

/** 顏色的列：名稱與主題變數。 */
const COLOR_ROWS: readonly (readonly [label: string, variable: string])[] = [
  ['視窗與側欄', '--sidebar'],
  ['工作區卡片', '--background'],
  ['浮起的白', '--card'],
  ['卡片與分隔線', '--border'],
  ['白底控制項', '--input'],
  ['主要文字', '--foreground'],
  ['次要文字', '--muted-foreground'],
  ['第三級文字', '--tertiary-foreground'],
];

/** 狀態色的列：只當圖示色、圓點、文字色與提示底。 */
const STATUS_ROWS: readonly (readonly [label: string, variable: string])[] = [
  ['成功', '--success'],
  ['警示', '--warning'],
  ['錯誤與危險', '--destructive'],
  ['成功的提示底', '--success-subtle'],
  ['警示的提示底', '--warning-subtle'],
];

/** 版面寬度與間距的列。 */
const LAYOUT_ROWS: readonly (readonly [label: string, variable: string, shape?: Shape])[] = [
  ['單欄與列表的內容欄最寬', '--content-max-width'],
  ['資訊頁的內容欄最寬', '--guided-content-max-width'],
  ['資訊頁的右欄寬度', '--aside-width'],
  ['左側選單寬度', '--shell-sidebar-width'],
  ['內容欄上方的間距', '--content-padding-top', 'width'],
  ['表單欄位之間的間距', '--field-gap', 'width'],
];

/** 每個區段的出處：主題檔，與守住它的檢查（規格 #1128 的 G 編號）。 */
const THEME_FILE = 'src/components/reui/theme-linear.css';
const COLOR_SOURCE = guardSource(THEME_FILE, ['G1', 'G2', 'G13']);
const SIZE_SOURCE = guardSource(THEME_FILE, ['G1', 'G2', 'G9']);

/** 代號頁的標題。 */
export const TOKENS_TITLE = '代號';

/** 字級的七級：名稱、版型的字級代號、尺寸與行高的主題變數、字重。 */
const TYPE_ROWS: readonly (readonly [label: string, level: TypeLevel, size: string, weight: number])[] = [
  ['大標題', 'title-1', '--text-2xl', 600],
  ['章節標題', 'title-2', '--text-xl', 600],
  ['區段標題', 'heading', '--text-base', 600],
  ['長段落', 'body-lg', '--text-base', 400],
  ['介面文字', 'ui', '--text-sm', 500],
  ['次要欄位', 'ui-regular', '--text-sm', 400],
  ['標籤與時間', 'caption', '--text-xs', 500],
];

/** 尺寸的列：名稱與主題變數。 */
type Shape = 'width' | 'height' | 'radius';
const SIZE_ROWS: readonly (readonly [label: string, variable: string, shape?: Shape])[] = [
  ['按鈕與輸入框的高度', '--control-height', 'height'],
  ['頁首列高度', '--shell-header-height', 'height'],
  ['列表的列高', '--row-height', 'height'],
  ['控制項圓角', '--radius-control', 'radius'],
  ['卡片與面板圓角', '--radius-surface', 'radius'],
  ['區段之間的間距', '--section-gap', 'width'],
  ['內容欄左右的間距', '--content-padding-x', 'width'],
];

function themeValue(vars: Readonly<Record<string, string>>, name: string): string {
  const value = vars[name];
  if (value === undefined) throw new Error(`主題檔沒有 ${name}`);
  return value;
}

/** 尺寸的值：有形狀的畫出實際的樣子（間距是橫條、高度是直條、圓角是方塊），寬度太大的只寫數值。 */
function sizeValue(vars: Readonly<Record<string, string>>, variable: string, shape?: Shape): SingleValue {
  const text = themeValue(vars, variable);
  const px = Number.parseFloat(text);
  return shape && Number.isFinite(px) ? { kind: 'measure', shape, px, text } : { kind: 'text', text };
}

/** 目前輸入的品牌色能不能存：格式合法、對比合格、而且和已生效的值不同。 */
export function brandDraft(input: DesignSystemViewInput, text: string) {
  const brand = parseHex(text);
  const effective = input.saved ?? input.defaultBrand;
  const checks = brand ? checkBrand(brand, input.surfaces) : [];
  return { brand, checks, valid: brand !== null && brandPasses(checks), dirty: brand !== null && brand !== effective };
}

export function designSystemView(input: DesignSystemViewInput, state: DesignSystemViewState, handlers: DesignSystemViewHandlers): SingleTemplateProps {
  const { vars } = input;
  const draft = brandDraft(input, state.input);
  // 跟著品牌色的三個值：沒有覆寫、輸入的也是預設值時，顯示主題檔手調的原值；其他情況是由輸入的品牌色得出的值
  const untouched = input.saved === null && draft.brand === input.defaultBrand;
  const derived = deriveBrand(draft.brand ?? state.lastValid);
  const follow = (variable: string, value: Hex) => (untouched ? themeValue(vars, variable) : value);

  const error = !draft.brand
    ? { title: BRAND_MESSAGE.invalidColor, lines: [] }
    : !brandPasses(draft.checks)
      ? { title: BRAND_MESSAGE.lowContrast, lines: failureLines(draft.checks) }
      : state.serverError
        ? { title: state.serverError, lines: [] }
        : undefined;

  const brandRows: SingleRow[] = [
    {
      id: 'brand',
      label: '品牌色',
      value: { kind: 'colorInput', value: state.input, swatch: draft.brand ?? state.lastValid, invalid: !draft.valid, inputLabel: '品牌色的色碼', pickerLabel: '選擇品牌色', onChange: handlers.onInput },
    },
    { id: 'hover', label: '滑過', value: { kind: 'color', hex: follow('--brand-hover', derived.hover) } },
    { id: 'subtle', label: '淡底', value: { kind: 'color', hex: follow('--brand-subtle', derived.subtle) } },
    { id: 'border', label: '選中的邊線', value: { kind: 'color', hex: follow('--brand-border', derived.border) } },
    ...draft.checks.map((check): SingleRow => ({ id: check.id, label: CHECK_NAME[check.id], value: { kind: 'check', pass: check.pass, status: check.pass ? '通過' : '未通過', text: checkText(check) } })),
  ];

  const reset: SingleAction = { label: '還原成預設', disabled: state.busy || input.saved === null, onClick: handlers.onReset };
  const sections: SingleSection[] = [
    { id: 'brand', title: '品牌色', source: COLOR_SOURCE, action: reset, rows: brandRows, error, notice: state.notice ? NOTICE_TEXT[state.notice] : '' },
    {
      id: 'color',
      title: '顏色',
      source: COLOR_SOURCE,
      rows: COLOR_ROWS.map(([label, variable]) => ({ id: variable, label, value: { kind: 'color', hex: themeValue(vars, variable) } })),
    },
    {
      id: 'status',
      title: '狀態色',
      source: COLOR_SOURCE,
      rows: STATUS_ROWS.map(([label, variable]) => ({ id: variable, label, value: { kind: 'color', hex: themeValue(vars, variable) } })),
    },
    {
      id: 'type',
      title: '字級',
      source: SIZE_SOURCE,
      rows: TYPE_ROWS.map(([label, level, size, weight]) => ({
        id: level,
        label,
        value: { kind: 'type', level, sample: NAV_LABEL.designSystem, text: `${themeValue(vars, size)}／${themeValue(vars, `${size}--line-height`)}／${weight}` },
      })),
    },
    {
      id: 'size',
      title: '尺寸',
      source: SIZE_SOURCE,
      rows: SIZE_ROWS.map(([label, variable, shape]) => ({ id: variable, label, value: sizeValue(vars, variable, shape) })),
    },
    {
      id: 'layout',
      title: '版面寬度與間距',
      source: SIZE_SOURCE,
      rows: LAYOUT_ROWS.map(([label, variable, shape]) => ({ id: variable, label, value: sizeValue(vars, variable, shape) })),
    },
  ];

  return {
    title: TOKENS_TITLE,
    crumb: { label: NAV_LABEL.designSystem, href: DESIGN_SYSTEM_HREF },
    variant: 'settings',
    action: { label: '儲存', disabled: state.busy || !draft.valid || !draft.dirty, onClick: handlers.onSave },
    sections,
  };
}
