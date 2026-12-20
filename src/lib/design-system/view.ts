import { PAGE_TYPES } from '@/components/reui/templates/page-types';
import type { SettingRow, SettingsSectionData, SettingsTemplateProps, TypeLevel } from '@/components/reui/templates/SettingsTemplate';
import { NAV_LABEL } from '@/lib/nav/labels';
import { BRAND_MESSAGE, CHECK_NAME, brandPasses, checkBrand, checkText, deriveBrand, failureLines, parseHex, type BrandSurfaces, type Hex } from './brand';

// 設計系統設定頁：把主題變數與品牌色的狀態換成「設定」範本的資料。畫面上的字都在這個檔與 brand.ts。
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

/** 字級的七級：名稱、範本的字級代號、尺寸與行高的主題變數、字重。 */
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
const SIZE_ROWS: readonly (readonly [label: string, variable: string])[] = [
  ['控制項高度', '--control-height'],
  ['頁首列高度', '--shell-header-height'],
  ['列表的列高', '--row-height'],
  ['控制項圓角', '--radius-control'],
  ['卡片與面板圓角', '--radius-surface'],
  ['區段之間的間距', '--section-gap'],
  ['內容欄左右的間距', '--content-padding-x'],
];

function themeValue(vars: Readonly<Record<string, string>>, name: string): string {
  const value = vars[name];
  if (value === undefined) throw new Error(`主題檔沒有 ${name}`);
  return value;
}

/** 目前輸入的品牌色能不能存：格式合法、對比合格、而且和已生效的值不同。 */
export function brandDraft(input: DesignSystemViewInput, text: string) {
  const brand = parseHex(text);
  const effective = input.saved ?? input.defaultBrand;
  const checks = brand ? checkBrand(brand, input.surfaces) : [];
  return { brand, checks, valid: brand !== null && brandPasses(checks), dirty: brand !== null && brand !== effective };
}

export function designSystemView(input: DesignSystemViewInput, state: DesignSystemViewState, handlers: DesignSystemViewHandlers): SettingsTemplateProps {
  const { vars } = input;
  const draft = brandDraft(input, state.input);
  // 畫面上的滑過色與淡底：沒有覆寫、輸入的也是預設值時，顯示主題檔的原值；其他情況是由輸入的品牌色得出的值
  const untouched = input.saved === null && draft.brand === input.defaultBrand;
  const derived = deriveBrand(draft.brand ?? state.lastValid);
  const hover = untouched ? themeValue(vars, '--brand-hover') : derived.hover;
  const subtle = untouched ? themeValue(vars, '--brand-subtle') : derived.subtle;

  const error = !draft.brand
    ? { title: BRAND_MESSAGE.invalidColor, lines: [] }
    : !brandPasses(draft.checks)
      ? { title: BRAND_MESSAGE.lowContrast, lines: failureLines(draft.checks) }
      : state.serverError
        ? { title: state.serverError, lines: [] }
        : undefined;

  const brandRows: SettingRow[] = [
    {
      id: 'brand',
      label: '品牌色',
      value: { kind: 'colorInput', value: state.input, swatch: draft.brand ?? state.lastValid, invalid: !draft.valid, inputLabel: '品牌色的色碼', pickerLabel: '選擇品牌色', onChange: handlers.onInput },
    },
    { id: 'hover', label: '滑過', value: { kind: 'color', hex: hover } },
    { id: 'subtle', label: '淡底', value: { kind: 'color', hex: subtle } },
    ...draft.checks.map((check): SettingRow => ({ id: check.id, label: CHECK_NAME[check.id], value: { kind: 'check', pass: check.pass, status: check.pass ? '通過' : '未通過', text: checkText(check) } })),
  ];

  const sections: SettingsSectionData[] = [
    {
      id: 'brand',
      title: '品牌色',
      rows: brandRows,
      error,
      notice: state.notice ? NOTICE_TEXT[state.notice] : undefined,
      actions: [
        { id: 'save', label: '儲存', variant: 'primary', disabled: state.busy || !draft.valid || !draft.dirty, onClick: handlers.onSave },
        { id: 'reset', label: '還原成預設', variant: 'default', disabled: state.busy || input.saved === null, onClick: handlers.onReset },
      ],
    },
    {
      id: 'color',
      title: '顏色',
      rows: COLOR_ROWS.map(([label, variable]) => ({ id: variable, label, value: { kind: 'color', hex: themeValue(vars, variable) } })),
    },
    {
      id: 'type',
      title: '字級',
      rows: TYPE_ROWS.map(([label, level, size, weight]) => ({
        id: level,
        label,
        value: { kind: 'type', level, sample: NAV_LABEL.designSystem, text: `${themeValue(vars, size)}／${themeValue(vars, `${size}--line-height`)}／${weight}` },
      })),
    },
    {
      id: 'size',
      title: '尺寸與元件',
      rows: [
        ...SIZE_ROWS.map(([label, variable]): SettingRow => ({ id: variable, label, value: { kind: 'text', text: themeValue(vars, variable) } })),
        { id: 'buttons', label: '按鈕', value: { kind: 'buttons', labels: { primary: '主要', outline: '次要', ghost: '文字', destructive: '危險' } } },
        { id: 'button-sizes', label: '按鈕高度', value: { kind: 'buttonSizes', labels: { sm: '小', default: '預設', lg: '大' } } },
        { id: 'badges', label: '標籤', value: { kind: 'badges', items: [{ label: '出租中', dot: 'success' }, { label: '修繕中', dot: 'warning' }, { label: '空置', dot: 'destructive' }, { label: '不動產' }] } },
      ],
    },
    {
      id: 'page-types',
      title: '頁面類型',
      rows: PAGE_TYPES.map((type) => ({ id: type.id, label: type.name, value: { kind: 'text', text: type.purpose } })),
    },
  ];

  return { title: NAV_LABEL.designSystem, sections };
}
