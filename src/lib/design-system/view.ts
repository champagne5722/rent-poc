import type { SingleAction, SingleRow, SingleSection, SingleTemplateProps, SingleValue, TypeLevel } from '@/components/reui/templates/SingleTemplate';
import type { DsTheme } from '@/components/reui/templates/theme';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { statusPresentation, statusValues, TONE_STATE, type DesignState, type StatusKind, type StatusValues } from '@/lib/status-presentation';
import { NAV_LABEL } from '@/lib/nav/labels';
import { BRAND_MESSAGE, CHECK_NAME, brandPasses, checkBrand, checkText, contrastRatio, deriveBrand, failureLines, formatRatio, isHex, parseHex, type BrandSurfaces, type Hex } from './brand';

// 設計系統的代號頁（#1132，/settings/design-system/tokens）：把主題檔的值與品牌色的狀態換成單欄版型（設定變體）的資料。畫面上的字都在這個檔與 brand.ts。
// 值一律從主題變數（vars，來源是 theme-linear.css）取，這裡只寫名稱與要讀哪一個變數，不寫數值。

export interface DesignSystemViewInput {
  /** 主題檔的變數（名稱帶 --）。 */
  vars: Readonly<Record<string, string>>;
  defaultBrand: Hex;
  /** 已經存的覆寫值。沒有是 null。 */
  saved: Hex | null;
  surfaces: BrandSurfaces;
  /** 尺寸主題。reui 時多顯示五組語意代號的示範（#1132）。 */
  theme?: DsTheme;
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
  ['側欄底色', '--sidebar'],
  ['頁面底色', '--background'],
  ['卡片底色', '--card'],
  ['邊框與分隔線', '--border'],
  ['輸入框邊框', '--input'],
  ['主要文字', '--foreground'],
  ['次要文字', '--muted-foreground'],
  ['第三級文字', '--tertiary-foreground'],
];

/** 狀態色的列：只當圖示色、圓點、文字色與提示底。 */
const STATUS_ROWS: readonly (readonly [label: string, variable: string])[] = [
  ['成功', '--success'],
  ['警示', '--warning'],
  ['錯誤與危險', '--destructive'],
  ['成功提示的底色', '--success-subtle'],
  ['警示提示的底色', '--warning-subtle'],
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

/** 代號頁的標題。 */
export const TOKENS_TITLE = '設計變數';

/** 字級的七級：名稱、版型的字級代號、尺寸與行高的主題變數、字重。 */
// 字重寫數字，或寫 'medium'：版型的樣本用 Tailwind 的 font-medium，值是主題的 --font-weight-medium（Linear 500、ReUI 400），
// 所以表上的數字讀主題變數，不寫死（#1132）。
const TYPE_ROWS: readonly (readonly [label: string, level: TypeLevel, size: string, weight: number | 'medium'])[] = [
  ['大標題', 'title-1', '--text-2xl', 600],
  ['章節標題', 'title-2', '--text-xl', 600],
  ['區段標題', 'heading', '--text-base', 600],
  ['長段落', 'body-lg', '--text-base', 400],
  ['介面文字', 'ui', '--text-sm', 'medium'],
  ['次要欄位', 'ui-regular', '--text-sm', 400],
  ['標籤與時間', 'caption', '--text-xs', 'medium'],
];

/** 尺寸的列：名稱與主題變數。 */
type Shape = 'width' | 'height' | 'radius';
const SIZE_ROWS: readonly (readonly [label: string, variable: string, shape?: Shape])[] = [
  ['按鈕與輸入框的高度', '--control-height', 'height'],
  ['頁首列高度', '--shell-header-height', 'height'],
  ['列表的列高', '--row-height', 'height'],
  ['按鈕與輸入框圓角', '--radius-control', 'radius'],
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

/** 文字對底色的最低對比（WCAG 2.2 AA，一般文字）。 */
export const TEXT_MIN_RATIO = 4.5;

const STATE_NAME: Record<DesignState, string> = { success: '成功', warning: '警告', danger: '危險', info: '資訊' };
const STATE_VARS: readonly DesignState[] = ['success', 'warning', 'danger', 'info'];

/** 業務狀態的示範：合約、款項與案件。名稱與色調讀狀態呈現表，每個值一列。 */
// 說明裡的數量由資料算出來（count 是畫面上的列數，名稱與色調相同的狀態合成一列），不寫死
const BUSINESS_STATUS: readonly (readonly [id: string, title: string, kind: StatusKind, note: (count: number) => string])[] = [
  ['contract', '業務狀態：合約', 'contract', (n) => `合約的 ${n} 種狀態。每種狀態的標籤顏色只設定一次，改了之後整個系統跟著變。`],
  ['receivable', '業務狀態：款項', 'receivablePeriod', () => '每一期應收款項的入帳狀態。逾期用危險色，部分入帳用警告色。'],
  ['case', '業務狀態：案件', 'case', () => '租賃與委託管理案件的狀態。'],
];

function statusSection(id: string, title: string, kind: StatusKind, note: (count: number) => string): SingleSection {
  const values = statusValues(kind) as StatusValues[StatusKind][];
  // 畫面上同名同色的標籤只列一次（例如合約的三種待簽署狀態都叫「簽署中」）
  const seen = new Set<string>();
  const rows: SingleRow[] = [];
  for (const value of values) {
    const view = statusPresentation(kind, value as never);
    const key = `${view.label}／${view.tone}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const state = TONE_STATE[view.tone];
    rows.push({ id: `${kind}-${String(value)}`, label: view.label, value: { kind: 'status', label: view.label, tone: view.tone, maps: state ? `使用「${STATE_NAME[state]}」的顏色` : '中性，不屬於四種狀態' } });
  }
  return { id: `status-${id}`, title, note: note(rows.length), rows };
}

/** 主題檔的色碼變數；不是 #rrggbb 時丟錯。 */
function hexVar(vars: Readonly<Record<string, string>>, name: string): Hex {
  const value = themeValue(vars, name).toLowerCase();
  if (!isHex(value)) throw new Error(`主題檔的 ${name} 不是 #rrggbb：${value}`);
  return value;
}

const contrastRow = (id: string, label: string, vars: Readonly<Record<string, string>>, fg: string, bg: string, bgName: string, description?: string): SingleRow => {
  const ratio = contrastRatio(hexVar(vars, fg), hexVar(vars, bg));
  const pass = ratio >= TEXT_MIN_RATIO;
  return { id, label, description, value: { kind: 'contrast', hex: hexVar(vars, fg), text: `在${bgName}（${hexVar(vars, bg)}）上 ${formatRatio(ratio)}:1`, pass, status: pass ? '通過' : '未通過' } };
};

const typeText = (vars: Readonly<Record<string, string>>, name: string) => `${themeValue(vars, `--type-${name}-size`)}／${themeValue(vars, `--type-${name}-line`)}／${themeValue(vars, `--type-${name}-weight`)}`;

/** ReUI 主題的五組語意代號：層次、文字、狀態、業務狀態、密度，加按鈕與輸入框的尺寸、黑白灰的對比。 */
function tokenSections(vars: Readonly<Record<string, string>>): SingleSection[] {
  const measure = (id: string, label: string, name: string, shape: Shape = 'height'): SingleRow => ({ id, label, value: sizeValue(vars, name, shape) });
  return [
    {
      id: 'layers',
      title: '層次',
      note: '頁面底色最深，卡片是白色的面，右欄與卡片同色，用邊框分開。',
      demo: 'layers',
      rows: [
        ['頁面底色', '--layer-page'],
        ['卡片', '--layer-card'],
        ['右欄', '--layer-aside'],
        ['邊框', '--layer-border'],
      ].map(([label, name]) => ({ id: name, label, value: { kind: 'color', hex: themeValue(vars, name) } })),
    },
    {
      id: 'text',
      title: '文字',
      note: '三級文字：標題、內文、輔助說明。每一級的字級與顏色各一組。',
      demo: 'text',
      rows: [
        { id: 'title', label: '標題', value: { kind: 'text', text: `${typeText(vars, 'title')}，顏色 ${themeValue(vars, '--ink-title')}` } },
        { id: 'body', label: '內文', value: { kind: 'text', text: `${typeText(vars, 'body')}，顏色 ${themeValue(vars, '--ink-body')}` } },
        { id: 'hint', label: '輔助說明', value: { kind: 'text', text: `${typeText(vars, 'hint')}，顏色 ${themeValue(vars, '--ink-hint')}` } },
      ],
    },
    {
      id: 'state',
      title: '狀態',
      note: '成功、警告、危險、資訊四種。每一種有文字色、底色與邊框色，文字對底色至少 4.5:1。',
      demo: 'state',
      rows: STATE_VARS.map((state) => contrastRow(`state-${state}`, STATE_NAME[state], vars, `--state-${state}-fg`, `--state-${state}-bg`, '底色')),
    },
    ...BUSINESS_STATUS.map(([id, title, kind, note]) => statusSection(id, title, kind, note)),
    {
      id: 'controls',
      title: '按鈕與輸入框',
      note: '預設按鈕、輸入框與下拉選單同高。一個畫面最重要的那顆按鈕放在頁首，比其他的高一階。',
      demo: 'controls',
      rows: [measure('control-height', '按鈕與輸入框的高度', '--control-height'), measure('control-height-lg', '最重要的按鈕的高度', '--control-height-lg')],
    },
    {
      id: 'density',
      title: '密度',
      note: '同一張表格可以切換寬鬆與緊密。寬鬆是預設，清單的列也用同樣的兩種高度。',
      demo: 'density',
      rows: [
        measure('density-head', '表頭高度（兩種相同）', '--density-head-height'),
        measure('density-row', '寬鬆：資料列高', '--density-row-height'),
        measure('density-row-compact', '緊密：資料列高', '--density-row-height--compact'),
        measure('density-control', '寬鬆：表格內按鈕高度', '--density-control-height'),
        measure('density-control-compact', '緊密：表格內按鈕高度', '--density-control-height--compact'),
        measure('density-gap', '寬鬆：工具列間距', '--density-gap', 'width'),
        measure('density-gap-compact', '緊密：工具列間距', '--density-gap--compact', 'width'),
      ],
    },
    {
      id: 'contrast',
      title: '黑白灰的對比',
      note: '文字主色是接近黑的深灰，卡片底色是白色，頁面底色是淺灰。每一組文字對底色至少 4.5:1。',
      rows: [
        contrastRow('contrast-title', '標題在卡片上', vars, '--ink-title', '--layer-card', '卡片'),
        contrastRow('contrast-title-page', '標題在頁面底色上', vars, '--ink-title', '--layer-page', '頁面底色'),
        contrastRow('contrast-body', '內文在卡片上', vars, '--ink-body', '--layer-card', '卡片'),
        contrastRow('contrast-hint', '輔助說明在卡片上', vars, '--ink-hint', '--layer-card', '卡片'),
        contrastRow('contrast-hint-page', '輔助說明在頁面底色上', vars, '--ink-hint', '--layer-page', '頁面底色'),
        contrastRow('contrast-tertiary', '編號與日期在卡片上', vars, '--tertiary-foreground', '--layer-card', '卡片'),
        contrastRow('contrast-tertiary-page', '編號與日期在頁面底色上', vars, '--tertiary-foreground', '--layer-page', '頁面底色'),
        contrastRow('contrast-body-info', '內文在資訊提示的底色上', vars, '--ink-body', '--state-info-bg', '資訊提示的底色'),
      ],
    },
  ];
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
  const reuiTokens = input.theme === 'reui';
  const sections: SingleSection[] = [
    { id: 'brand', title: '品牌色', action: reset, rows: brandRows, error, notice: state.notice ? NOTICE_TEXT[state.notice] : '' },
    ...(reuiTokens ? tokenSections(vars) : []),
    {
      id: 'color',
      title: '顏色',
      rows: COLOR_ROWS.map(([label, variable]) => ({ id: variable, label, value: { kind: 'color', hex: themeValue(vars, variable) } })),
    },
    ...(reuiTokens
      ? []
      : [
          {
            id: 'status',
            title: '狀態色',
            rows: STATUS_ROWS.map(([label, variable]) => ({ id: variable, label, value: { kind: 'color', hex: themeValue(vars, variable) } as SingleValue })),
          },
        ]),
    {
      id: 'type',
      title: '字級',
      rows: TYPE_ROWS.map(([label, level, size, weight]) => ({
        id: level,
        label,
        value: { kind: 'type', level, sample: NAV_LABEL.designSystem, text: `${themeValue(vars, size)}／${themeValue(vars, `${size}--line-height`)}／${weight === 'medium' ? themeValue(vars, '--font-weight-medium') : weight}` },
      })),
    },
    {
      id: 'size',
      title: '尺寸',
      rows: SIZE_ROWS.map(([label, variable, shape]) => ({ id: variable, label, value: sizeValue(vars, variable, shape) })),
    },
    {
      id: 'layout',
      title: '版面寬度與間距',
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
