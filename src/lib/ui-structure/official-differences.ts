// 風格檔（src/components/reui/theme-official.css）和官方原版（official/fixtures/preset-b27GcrRo.css，官方工具用設定 b27GcrRo 產生）的每一處差異（#1709）。
// 只給 official-differences.guard.test.ts 用，不被頁面匯入。差異多一項、少一項或值不同，測試都會失敗。
// 要改風格檔的值時：先有使用者或主控的決定，把依據寫進 reason，再改兩邊。不得為了讓測試通過而加一項沒有依據的差異。

export interface Difference {
  /** changed：值不同；added：官方沒有；omitted：官方有、這裡沒帶進來 */
  kind: 'changed' | 'added' | 'omitted';
  /** 代號名稱，或規則的選擇器 */
  name: string;
  official?: string;
  ours?: string;
  reason: string;
}

const TAILWIND = 'Tailwind 的預設值，官方沒有改。後台其他頁改過同名的代號（reui.css、theme-reui.css），這裡寫回官方的樣子';
const CHART = '目前沒有圖表。用到官方圖表元件時再照官方的值帶進來';
const MEASURE = '部署後驗收（scripts/ci/demo-acceptance-design-system.mjs）讀的代號，值等於官方元件檔的類別';

/** :root 的代號。 */
export const TOKEN_DIFFERENCES: readonly Difference[] = [
  { kind: 'changed', name: '--muted-foreground', official: 'oklch(0.556 0 0)', ours: 'oklch(0.53 0 0)', reason: '次要文字在選取列的底色上，官方只有 4.34:1，加深到 4.84:1，達到可用性基準的 4.5:1（ADR-0119 決議 4）' },
  { kind: 'changed', name: '--destructive', official: 'oklch(0.577 0.245 27.325)', ours: 'oklch(0.52 0.22 27.325)', reason: '紅字疊在淺紅的標籤底上，官方只有 4.05:1，加深到至少 4.5:1（ADR-0119 決議 4）' },
  { kind: 'added', name: '--checkbox-border', ours: 'oklch(0.64 0 0)', reason: '沒有勾選的核取方塊，官方對白底只有 1.23:1，看不出可以勾。加邊框到 3:1，只給核取方塊用，不動 --input（#1635，ADR-0119 決議 4）' },
  { kind: 'added', name: '--state-info-fg', ours: 'var(--foreground)', reason: '「進行中」的字色。官方沒有資訊色，用官方外框標籤的樣子（ADR-0119 決議 10）' },
  { kind: 'added', name: '--state-info-bg', ours: 'var(--background)', reason: '「進行中」的底色，同上（ADR-0119 決議 10）' },
  { kind: 'added', name: '--state-info-border', ours: 'var(--border)', reason: '「進行中」的邊線，同上（ADR-0119 決議 10）' },
  { kind: 'added', name: '--official-root-size', ours: '100%', reason: '根字級回到瀏覽器預設的 16px。後台其他頁是 14px' },
  { kind: 'added', name: '--official-font', ours: "'Inter Variable', 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', sans-serif", reason: '英文與數字是官方設定的 Inter。官方沒有中文字型，後面接系統的中文字型' },
  { kind: 'added', name: '--spacing', ours: '0.25rem', reason: TAILWIND },
  { kind: 'added', name: '--radius-control', ours: 'var(--radius)', reason: '後台自己的代號，指回官方的圓角' },
  { kind: 'added', name: '--radius-xl', ours: 'calc(var(--radius) * 1.4)', reason: '算法和官方相同。官方寫在 @theme inline，元件要直接讀變數，所以在這裡也寫一次' },
  { kind: 'added', name: '--radius-4xl', ours: 'calc(var(--radius) * 2.6)', reason: '同 --radius-xl' },
  { kind: 'added', name: '--radius-surface', ours: 'initial', reason: '取消後台固定的卡片圓角，回到官方的算法' },
  { kind: 'added', name: '--text-xs', ours: '0.75rem', reason: TAILWIND },
  { kind: 'added', name: '--text-xs--line-height', ours: 'calc(1 / 0.75)', reason: TAILWIND },
  { kind: 'added', name: '--text-sm', ours: '0.875rem', reason: TAILWIND },
  { kind: 'added', name: '--text-sm--line-height', ours: 'calc(1.25 / 0.875)', reason: TAILWIND },
  { kind: 'added', name: '--text-base', ours: '1rem', reason: TAILWIND },
  { kind: 'added', name: '--text-base--line-height', ours: 'calc(1.5 / 1)', reason: TAILWIND },
  { kind: 'added', name: '--text-lg', ours: '1.125rem', reason: TAILWIND },
  { kind: 'added', name: '--text-lg--line-height', ours: 'calc(1.75 / 1.125)', reason: TAILWIND },
  { kind: 'added', name: '--text-2xl', ours: '1.5rem', reason: TAILWIND },
  { kind: 'added', name: '--text-2xl--line-height', ours: 'calc(2 / 1.5)', reason: TAILWIND },
  { kind: 'added', name: '--font-weight-medium', ours: '500', reason: TAILWIND },
  { kind: 'added', name: '--ui-font-size', ours: '1rem', reason: TAILWIND },
  { kind: 'added', name: '--ui-line-height', ours: '1.5', reason: TAILWIND },
  { kind: 'added', name: '--ui-font-weight', ours: '400', reason: TAILWIND },
  { kind: 'added', name: '--shell-header-height', ours: '4rem', reason: MEASURE },
  { kind: 'added', name: '--control-height', ours: '2rem', reason: MEASURE },
  { kind: 'added', name: '--type-page-size', ours: 'var(--text-2xl)', reason: MEASURE },
  { kind: 'added', name: '--type-page-weight', ours: '600', reason: MEASURE },
  { kind: 'omitted', name: '--chart-1', official: 'oklch(0.87 0 0)', reason: CHART },
  { kind: 'omitted', name: '--chart-2', official: 'oklch(0.556 0 0)', reason: CHART },
  { kind: 'omitted', name: '--chart-3', official: 'oklch(0.439 0 0)', reason: CHART },
  { kind: 'omitted', name: '--chart-4', official: 'oklch(0.371 0 0)', reason: CHART },
  { kind: 'omitted', name: '--chart-5', official: 'oklch(0.269 0 0)', reason: CHART },
];

const ROOT = ':root:has([data-official])';

/** :root 以外的規則。值是整段宣告。 */
export const RULE_DIFFERENCES: readonly Difference[] = [
  { kind: 'omitted', name: "@import 'tailwindcss'", reason: '後台的總入口 reui.css 只載入 Tailwind 的 theme 與 utilities，不載入 preflight，還沒換的舊頁才不受影響' },
  { kind: 'omitted', name: "@import 'tw-animate-css'", reason: '由 reui.css 載入同一個套件' },
  { kind: 'omitted', name: "@import 'shadcn/tailwind.css'", reason: '由 reui.css 載入同一份的副本 shadcn-tailwind.css（內容和套件相同，測試比對）' },
  { kind: 'omitted', name: '@custom-variant dark (&:is(.dark *))', reason: '由 reui.css 寫同一行' },
  { kind: 'omitted', name: '@theme inline', reason: '由 reui.css 寫同一組對照（測試逐項比對）' },
  { kind: 'omitted', name: '.dark', reason: '沒有深色模式' },
  { kind: 'omitted', name: '@layer base', reason: '後台不載入 preflight。邊線色與焦點色由 reui.css 給同樣的預設值，底色、字色與字型由根容器與下面的規則給' },
  { kind: 'added', name: "@font-face 'Inter Variable'", ours: "font-family: 'Inter Variable'; font-style: normal; font-display: swap; font-weight: 100 900; src: url('./official/fonts/inter-latin-wght-normal.woff2') format('woff2'); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD", reason: '官方設定的字型是 Inter。官方範例由 next/font 載入，這裡把字型檔放在專案裡' },
  { kind: 'added', name: `${ROOT}, ${ROOT} body`, ours: 'font-size: var(--official-root-size); line-height: var(--ui-line-height); font-family: var(--official-font)', reason: '後台全站的 html 與 body 是 14px 與系統字型，官方頁寫回官方的樣子' },
  { kind: 'added', name: `${ROOT} [data-official]`, ours: 'font-family: var(--official-font)', reason: 'antd 的外層容器自己寫了字型，要再寫一次才蓋得過' },
  { kind: 'added', name: `${ROOT} :is([data-official], [data-slot$='-content']) a`, ours: 'color: inherit', reason: 'antd 的全站樣式把連結染色。官方的連結字色由元件決定' },
  { kind: 'added', name: `${ROOT} [data-official] a[data-slot='button'][data-variant='default']`, ours: 'color: var(--primary-foreground)', reason: '上一條會蓋掉黑底按鈕的白字，寫回官方按鈕的字色' },
  { kind: 'added', name: `${ROOT} [data-official] a[data-slot='breadcrumb-link']:hover`, ours: 'color: var(--foreground)', reason: '同上，寫回官方麵包屑停留時的字色' },
  { kind: 'added', name: `${ROOT} [hidden]:where(:not([hidden='until-found']))`, ours: 'display: none !important', reason: '等同 Tailwind preflight 的規則。沒有它，沒選中的頁籤內容仍佔一格間距' },
  { kind: 'added', name: `${ROOT} [data-slot='checkbox']:is([data-state='unchecked'], [data-state='indeterminate']):not([aria-invalid='true']):not(:focus-visible):not(:disabled)`, ours: 'border-color: var(--checkbox-border)', reason: '沒有勾選的核取方塊的邊框（#1635，ADR-0119 決議 4）' },
];

const REUI = ":root:has([data-theme='reui'])";
const TONES = ":is([data-tone='success'], [data-tone='warning'], [data-tone='danger'], [data-tone='info'])";
const STATE = '官方沒有成功、警示、進行中的狀態色，沿用專案的三組（DESIGN.md「Colors」）';
const NOT_USED = '只作用在專案自己的標記，官方元件沒有這個標記';
const TARGET = '點擊範圍至少 24px（可用性基準），字級與顏色沒有動';
const SAME = '值和官方相同';

/** theme-reui.css 裡也會作用在官方頁的規則。其他規則的選擇器必須排除 data-official。 */
export const SHARED_RULES: readonly { selector: string; declarations: string; reason: string }[] = [
  { selector: `${REUI} [data-theme='reui']`, declarations: 'background-color: var(--layer-page)', reason: `頁面底色，${SAME}` },
  { selector: `${REUI} [data-slot='card'], ${REUI} [data-slot='dialog-content'], ${REUI} [data-slot='alert-dialog-content']`, declarations: 'background-color: var(--layer-card)', reason: `卡片與對話框底色，${SAME}` },
  { selector: `${REUI} [data-layer='page']`, declarations: 'background-color: var(--layer-page); border-color: var(--layer-border)', reason: NOT_USED },
  { selector: `${REUI} [data-layer='card']`, declarations: 'background-color: var(--layer-card); border-color: var(--layer-border)', reason: NOT_USED },
  { selector: `${REUI} [data-layer='aside']`, declarations: 'background-color: var(--layer-aside); border-color: var(--layer-border)', reason: NOT_USED },
  { selector: `${REUI} [data-slot='table-row']`, declarations: 'border-color: var(--layer-border)', reason: `表格列的分隔線，${SAME}` },
  { selector: `${REUI} [data-type='page-title']`, declarations: 'color: var(--ink-title); font-size: var(--type-page-size); line-height: var(--type-page-line); font-weight: var(--type-page-weight)', reason: NOT_USED },
  { selector: `${REUI} [data-type='body'], ${REUI} [data-type='body-strong']`, declarations: 'color: var(--ink-body); font-size: var(--type-body-size); line-height: var(--type-body-line); font-weight: var(--type-body-weight)', reason: NOT_USED },
  { selector: `${REUI} [data-slot='alert']${TONES}, ${REUI} .cn-alert-variant-destructive`, declarations: 'background-color: var(--tone-bg, var(--state-danger-bg)); border-color: var(--tone-border, var(--state-danger-border)); color: var(--tone-fg, var(--state-danger-fg))', reason: STATE },
  { selector: `${REUI} [data-slot='alert']${TONES} [data-slot='alert-description'], ${REUI} .cn-alert-variant-destructive [data-slot='alert-description']`, declarations: 'color: var(--ink-body)', reason: STATE },
  { selector: `${REUI} [data-slot='badge']:is([data-tone='success'], [data-tone='warning'], [data-tone='error'], [data-tone='progress']), ${REUI} .cn-badge-variant-destructive`, declarations: 'background-color: var(--tone-bg, var(--state-danger-bg)); border-color: var(--tone-border, var(--state-danger-border)); color: var(--tone-fg, var(--state-danger-fg))', reason: STATE },
  { selector: `${REUI} [data-slot='alert-dialog-content']${TONES} [data-slot='alert-dialog-media']`, declarations: 'background-color: var(--tone-bg); color: var(--tone-fg)', reason: STATE },
  { selector: `${REUI} [data-slot='breadcrumb-link']`, declarations: 'display: inline-flex; align-items: center; min-height: var(--target-size-min)', reason: TARGET },
  { selector: `${REUI} [data-current='true'] > :is(a, div)`, declarations: 'background-color: var(--state-info-bg); color: var(--state-info-fg)', reason: NOT_USED },
  { selector: `${REUI} [data-slot='field-label']`, declarations: 'min-height: var(--target-size-min); align-items: center', reason: TARGET },
  { selector: `${REUI} [data-slot='setting-link']`, declarations: 'display: inline-flex; align-items: center; min-height: var(--target-size-min)', reason: NOT_USED },
  { selector: `${REUI} header:has(> [data-slot='sidebar-trigger'])`, declarations: 'height: var(--shell-header-height)', reason: '官方外框的側欄開關多包一層，對不到這條，頁首高度由官方的 h-16 決定' },
  { selector: `${REUI} [data-type='body-strong']`, declarations: 'font-weight: var(--weight-strong)', reason: NOT_USED },
  { selector: `${REUI} [data-slot='table']`, declarations: 'border-collapse: collapse', reason: 'Tailwind preflight 本來就有的規則，後台不載入 preflight' },
  { selector: `${REUI} [data-density] .cn-button-size-default`, declarations: 'height: var(--density-control-height)', reason: NOT_USED },
  { selector: `${REUI} [data-slot='density-toolbar']`, declarations: 'gap: var(--density-gap)', reason: NOT_USED },
];
