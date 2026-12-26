import type { SingleAction, SingleRow, SingleTemplateProps } from '@/components/reui/templates/SingleTemplate';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { NAV_LABEL } from '@/lib/nav/labels';
import { BRAND_MESSAGE, CHECK_NAME, brandPasses, checkBrand, checkText, deriveBrand, failureLines, parseHex, type BrandSurfaces, type Hex } from './brand';

// 品牌色的設定頁（#1132，/settings/design-system/tokens）：把主題檔的值與品牌色的狀態換成單欄版型（設定變體）的資料。畫面上的字都在這個檔與 brand.ts。
// 品牌色只影響還沒換成官方外觀的後台頁。舊後台頁全部換完時，這一頁和品牌色的設定一起刪（ADR-0121）。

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

/** 這一頁的標題。 */
export const TOKENS_TITLE = '品牌色';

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
    { id: 'hover', label: '滑鼠移過', value: { kind: 'color', hex: follow('--brand-hover', derived.hover) } },
    { id: 'subtle', label: '淺色底', value: { kind: 'color', hex: follow('--brand-subtle', derived.subtle) } },
    { id: 'border', label: '選取時的邊框', value: { kind: 'color', hex: follow('--brand-border', derived.border) } },
    ...draft.checks.map((check): SingleRow => ({ id: check.id, label: CHECK_NAME[check.id], value: { kind: 'check', pass: check.pass, status: check.pass ? '通過' : '未通過', text: checkText(check) } })),
  ];

  const reset: SingleAction = { label: '還原成預設', disabled: state.busy || input.saved === null, onClick: handlers.onReset };
  return {
    title: TOKENS_TITLE,
    crumb: { label: NAV_LABEL.designSystem, href: DESIGN_SYSTEM_HREF },
    variant: 'settings',
    action: { label: '儲存', disabled: state.busy || !draft.valid || !draft.dirty, onClick: handlers.onSave },
    sections: [{ id: 'brand', title: '品牌色', action: reset, rows: brandRows, error, notice: state.notice ? NOTICE_TEXT[state.notice] : '' }],
  };
}
