// 品牌色的純函式（#1132，重做 PR 1094 第四輪）：色碼的格式、對比、由品牌色得出的滑過色、淡底與邊線、存檔前的檢查、覆寫用的 CSS。
// 沒有 node 與 next 的相依：頁面（瀏覽器端）與 route（伺服器端）用同一份，兩邊的判定不會不一樣。

/** 色碼只收小寫的 #rrggbb。這個樣式與資料庫 control.platform_theme 的 CHECK 相同。 */
const HEX = /^#[0-9a-f]{6}$/;

export type Hex = `#${string}`;

/** 是不是小寫的 #rrggbb。寫進 <style> 與資料庫之前都用它把關。 */
export function isHex(value: unknown): value is Hex {
  return typeof value === 'string' && HEX.test(value);
}

/**
 * 把使用者輸入的色碼整理成小寫的 #rrggbb：去掉前後空白、轉小寫。格式不符回 null。
 * 不接受三碼縮寫、色名、rgb() 與任何其他寫法：值會被寫進頁面的樣式，只放行一種形狀。
 */
export function parseHex(input: unknown): Hex | null {
  if (typeof input !== 'string') return null;
  const value = input.trim().toLowerCase();
  return isHex(value) ? value : null;
}

type Rgb = readonly [number, number, number];

function rgbOf(hex: Hex): Rgb {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function hexOf(rgb: Rgb): Hex {
  return `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

/** 兩個顏色依比例混合。amount 是 0 到 1，代表混進多少 other。 */
export function mix(color: Hex, other: Hex, amount: number): Hex {
  const a = rgbOf(color);
  const b = rgbOf(other);
  return hexOf([0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * amount) as unknown as Rgb);
}

/** WCAG 2 的相對亮度。 */
function luminance(hex: Hex): number {
  const [r, g, b] = rgbOf(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 的對比（1 到 21）。axe 用同一個演算法。 */
export function contrastRatio(a: Hex, b: Hex): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** 對比值在畫面上與錯誤訊息裡的寫法：無條件捨去到小數兩位，4.499 不會被寫成 4.50。 */
export function formatRatio(ratio: number): string {
  return (Math.floor(ratio * 100) / 100).toFixed(2);
}

/** 滑過色：品牌色混進 14% 的黑。 */
const HOVER_BLACK = 0.14;
/** 淡底：品牌色混進 88.5% 的白。 */
const SUBTLE_WHITE = 0.885;
/** 選中與聚焦的邊線：品牌色混進 21% 的白。 */
const BORDER_WHITE = 0.21;

export interface BrandColors {
  brand: Hex;
  /** 主要按鈕滑過時的底色，比品牌色深。 */
  hover: Hex;
  /** 品牌色的淡底。 */
  subtle: Hex;
  /** 選中與聚焦的邊線，比品牌色淡。 */
  border: Hex;
}

/**
 * 由品牌色得出滑過色、淡底與邊線。可調的只有品牌色，另外三個跟著它。
 * 規則是固定的混色比例；用在預設的 #5e6ad2 上得到的值和主題檔手調的 --brand-hover、--brand-subtle、--brand-border 相近但不相同，
 * 所以沒有覆寫時不輸出任何樣式，畫面用主題檔的原值。
 */
export function deriveBrand(brand: Hex): BrandColors {
  return { brand, hover: mix(brand, '#000000', HOVER_BLACK), subtle: mix(brand, '#ffffff', SUBTLE_WHITE), border: mix(brand, '#ffffff', BORDER_WHITE) };
}

/** 白字放在品牌色上的對比下限（WCAG 1.4.3，一般文字）。 */
export const TEXT_ON_BRAND_MIN = 4.5;
/** 品牌色當圖示、焦點框放在底色上的對比下限（WCAG 1.4.11，非文字）。 */
export const BRAND_ON_SURFACE_MIN = 3;

/** 品牌色會放上去的三層底色，與品牌色上的文字色。值從主題檔讀（theme-source.ts），這裡不寫。 */
export interface BrandSurfaces {
  /** 品牌色上的文字與圖示。 */
  onBrand: Hex;
  /** 視窗與側欄。 */
  window: Hex;
  /** 工作區卡片。 */
  workspace: Hex;
  /** 浮起的白。 */
  raised: Hex;
}

export type BrandCheckId = 'text-on-brand' | 'brand-on-window' | 'brand-on-workspace' | 'brand-on-raised';

export interface BrandCheck {
  id: BrandCheckId;
  ratio: number;
  min: number;
  pass: boolean;
}

/**
 * 存檔前的對比檢查，前端與 route 都跑。全部通過才能存。
 * 文字放在品牌色上至少 4.5:1；品牌色放在三層底色上至少 3:1。
 * 滑過色比品牌色深，品牌色上的文字是白色時，它的對比一定比品牌色高，不另外檢查（brand.test.ts 有驗證）。
 */
export function checkBrand(brand: Hex, surfaces: BrandSurfaces): BrandCheck[] {
  const check = (id: BrandCheckId, a: Hex, b: Hex, min: number): BrandCheck => {
    const ratio = contrastRatio(a, b);
    return { id, ratio, min, pass: ratio >= min };
  };
  return [
    check('text-on-brand', surfaces.onBrand, brand, TEXT_ON_BRAND_MIN),
    check('brand-on-window', brand, surfaces.window, BRAND_ON_SURFACE_MIN),
    check('brand-on-workspace', brand, surfaces.workspace, BRAND_ON_SURFACE_MIN),
    check('brand-on-raised', brand, surfaces.raised, BRAND_ON_SURFACE_MIN),
  ];
}

export const brandPasses = (checks: readonly BrandCheck[]) => checks.every((c) => c.pass);

/**
 * 覆寫品牌色的 CSS。選擇器的範圍與主題檔相同（有 data-ds="linear" 的頁面），前面多一個 html 讓它的優先序高於主題檔。
 * 值不是小寫的 #rrggbb 時回空字串：這段文字會原樣放進 <style>，除了這一種形狀以外什麼都不輸出。
 */
export function brandOverrideCss(brand: unknown): string {
  if (!isHex(brand)) return '';
  const { hover, subtle, border } = deriveBrand(brand);
  return `html:root:has([data-ds='linear']){--brand:${brand};--brand-hover:${hover};--brand-subtle:${subtle};--brand-border:${border}}`;
}

// ---------------------------------------------------------------------------
// 畫面與 API 共用的文字。對比檢查的名稱與存不了的原因只寫在這裡，頁面與 route 用同一份。

/** 每一項對比檢查的名稱：什麼放在什麼上面。 */
export const CHECK_NAME: Record<BrandCheckId, string> = {
  'text-on-brand': '品牌色上的白色文字',
  'brand-on-window': '視窗與側欄上的品牌色',
  'brand-on-workspace': '工作區卡片上的品牌色',
  'brand-on-raised': '白底上的品牌色',
};

/** 一項檢查的實際對比與門檻，例如「4.69:1，至少要 4.5:1」。 */
export const checkText = (check: BrandCheck) => `${formatRatio(check.ratio)}:1，至少要 ${check.min}:1`;

export const BRAND_MESSAGE = {
  /** 色碼的格式不對。 */
  invalidColor: '色碼必須是 # 加六位十六進位，例如 #5e6ad2',
  /** 對比不合格時的標題，下面一行一項沒通過的檢查。 */
  lowContrast: '對比不足，不能儲存',
  /** 請求沒有送到，或伺服器沒有回原因。 */
  requestFailed: '沒有存成功，請再試一次',
} as const;

/** 沒通過的檢查，一項一行，例如「品牌色上的白色文字 3.96:1，至少要 4.5:1」。 */
export const failureLines = (checks: readonly BrandCheck[]) => checks.filter((c) => !c.pass).map((c) => `${CHECK_NAME[c.id]} ${checkText(c)}`);
