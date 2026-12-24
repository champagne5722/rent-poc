// 官方外觀的主題值（#1372、ADR-0119）：由官方工具產生的樣式檔轉出，不手抄。
// 只有純函式，不讀寫檔案。換外觀的指令（scripts/ui/apply-preset.mjs）與守門測試（src/lib/ui-structure/official-theme.guard.test.ts）共用。

/**
 * 官方設定的樣式檔裡 :root 的代號（不含 .dark 與 @theme），依出現的順序。
 * @param {string} css
 * @returns {Record<string, string>}
 */
export function presetTokens(css) {
  const root = /(?:^|\n):root\s*\{([^}]*)\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''));
  if (!root) throw new Error('官方樣式檔沒有 :root 區塊');
  /** @type {Record<string, string>} */
  const out = {};
  for (const part of root[1].split(';')) {
    const colon = part.indexOf(':');
    if (colon < 0) continue;
    out[part.slice(0, colon).trim()] = part.slice(colon + 1).trim();
  }
  return out;
}

const parseOklch = (value) => {
  const m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  if (!m) throw new Error(`認不得的顏色寫法：${value}（只認得不透明的 oklch(L C H)）`);
  return { l: Number(m[1]), c: Number(m[2]), h: Number(m[3]), raw: [m[1], m[2], m[3]] };
};

/** oklch 換成 sRGB（0 到 1，超出色域的裁切）。 */
function toSrgb(value) {
  const { l, c, h } = parseOklch(value);
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
  return linear.map((v) => Math.min(1, Math.max(0, v))).map((v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
}

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (x, y) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);

/** 兩個 oklch 顏色的對比（WCAG）。 */
export const contrastRatio = (a, b) => ratio(luminance(toSrgb(a)), luminance(toSrgb(b)));

/** 前景色疊 alpha 在底色上（瀏覽器在 sRGB 混色）。 */
const over = (fg, alpha, bg) => toSrgb(fg).map((v, i) => v * alpha + toSrgb(bg)[i] * (1 - alpha));

/**
 * 專案加深的顏色（ADR-0119 決議 4）：官方的值在這些底色上不到 4.5:1，可用性基準不放寬。
 * 規則：明度不超過 lightness，彩度不超過 chroma（有寫時），色相照官方。官方的值已經比較深時照官方。
 * on 是要量的底色：代號名稱，或「這個顏色本身的 alpha 疊在某個底色上」（標籤底是同一個顏色疊出來的）。
 */
export const DARKER = [
  { name: '--muted-foreground', lightness: 0.53, label: '次要文字', on: { token: '--muted', label: '選取列的底色' } },
  { name: '--destructive', lightness: 0.52, chroma: 0.22, label: '紅字', on: { alpha: 0.1, base: '--background', label: '淺紅的標籤底（紅色 10% 疊在底色上）' } },
];
export const MIN_CONTRAST = 4.5;
/**
 * 色域外的顏色（例如紅字）在這裡用裁切換成 sRGB，瀏覽器的換算不同，量到的對比差約 0.06
 * （b27GcrRo 官方的紅字：這裡 3.99:1，瀏覽器 4.05:1）。合格門檻加上這個餘量（取 0.1），
 * 讓指令判合格時瀏覽器量到的也一定到 4.5:1。
 */
export const GAMUT_MARGIN = 0.1;
/** 指令判合格的門檻：可用性基準加上換算的餘量。 */
export const PASS_CONTRAST = MIN_CONTRAST + GAMUT_MARGIN;

const fmt = (n) => String(Number(n.toFixed(4)));

function darken(value, rule) {
  const { l, c, raw } = parseOklch(value);
  const L = l <= rule.lightness ? raw[0] : fmt(rule.lightness);
  const C = rule.chroma === undefined || c <= rule.chroma ? raw[1] : fmt(rule.chroma);
  return `oklch(${L} ${C} ${raw[2]})`;
}

function measure(fg, on, tokens) {
  if (on.token) return { bg: `${on.token}（${tokens[on.token]}）`, ratio: contrastRatio(fg, tokens[on.token]) };
  // 標籤底是同一個顏色疊出來的：加深後底色也跟著變
  return { bg: `${on.alpha * 100}% 的同色疊在 ${on.base}（${tokens[on.base]}）`, ratio: ratio(luminance(toSrgb(fg)), luminance(over(fg, on.alpha, tokens[on.base]))) };
}

/**
 * 由官方樣式檔得到官方外觀的主題值：:root 的代號（不收圖表色），加深登記的兩個顏色，並量對比。
 * 回傳 tokens（依官方的順序）、checks（每個加深的顏色：加深後與官方的對比）、problems（不到 4.5:1 的，寫出顏色與量到的對比）。
 */
export function deriveOfficialTheme(presetCss) {
  const preset = presetTokens(presetCss);
  const tokens = Object.fromEntries(Object.entries(preset).filter(([name]) => !name.startsWith('--chart-')));
  for (const rule of DARKER) {
    if (!(rule.name in tokens)) throw new Error(`官方樣式檔沒有 ${rule.name}`);
    tokens[rule.name] = darken(preset[rule.name], rule);
  }
  const checks = DARKER.map((rule) => {
    const mine = measure(tokens[rule.name], rule.on, tokens);
    const official = measure(preset[rule.name], rule.on, tokens);
    return { name: rule.name, label: rule.label, on: rule.on.label, value: tokens[rule.name], officialValue: preset[rule.name], bg: mine.bg, ratio: mine.ratio, officialRatio: official.ratio };
  });
  const problems = checks
    .filter((c) => c.ratio < PASS_CONTRAST)
    .map(
      (c) =>
        `${c.name}（${c.value}）在 ${c.bg}上量到 ${c.ratio.toFixed(2)}:1，不到門檻 ${PASS_CONTRAST.toFixed(2)}:1（可用性基準 ${MIN_CONTRAST}:1 加上色域換算的誤差 ${GAMUT_MARGIN}；${c.label}，${c.on}）`,
    );
  return { tokens, checks, problems };
}

// 主題檔（src/components/reui/theme-official.css）裡由指令產生的區段。區段外是專案自己寫的規則，指令不動。
export const BLOCK_BEGIN = '/* ==== 官方設定的值（開始）：由 npm run ui:preset 產生，不得手改。換外觀的做法見 docs/agents/ui.md「換官方外觀的指令」 ==== */';
export const BLOCK_END = '/* ==== 官方設定的值（結束） ==== */';
export const OFFICIAL_ROOT = ':root:has([data-official])';
const CJK_FALLBACK = "'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei'";
const GENERIC = { serif: 'serif', monospace: 'monospace' };

/** 字型的 CSS 名稱：fontsource 的可變字型叫「<字族> Variable」。 */
export const fontStack = (font) => `'${font.family} Variable', ${CJK_FALLBACK}, ${GENERIC[font.category] ?? 'sans-serif'}`;

/**
 * 主題檔裡由指令產生的區段：字型與官方設定的代號（含加深的兩個顏色）。
 * manifest 是 official/fixtures/preset.json：官方設定的代碼、工具版本、樣式與字型。
 */
export function renderThemeBlock(presetCss, manifest) {
  const { tokens, checks } = deriveOfficialTheme(presetCss);
  const { font } = manifest;
  const why = Object.fromEntries(
    checks.map((c) => [c.name, `  /* ${c.label}：官方 ${c.officialValue} 在${c.on}上 ${c.officialRatio.toFixed(2)}:1，加深後 ${c.ratio.toFixed(2)}:1（可用性基準 ${MIN_CONTRAST}:1，ADR-0119 決議 4） */`]),
  );
  const lines = Object.entries(tokens).flatMap(([name, value]) => [...(why[name] ? [why[name]] : []), `  ${name}: ${value};`]);
  return [
    BLOCK_BEGIN,
    `/* 官方設定 ${manifest.code}（shadcn ${manifest.shadcn}，樣式 ${manifest.style}）。字型 ${font.family}（${font.package} ${font.version}），授權在 official/fonts/LICENSE。只有拉丁字母與數字，中文用系統字型 */`,
    '@font-face {',
    `  font-family: '${font.family} Variable';`,
    '  font-style: normal;',
    '  font-display: swap;',
    `  font-weight: ${font.weight};`,
    `  src: url('./official/fonts/${font.file}') format('woff2');`,
    `  unicode-range: ${font.unicodeRange};`,
    '}',
    '',
    `${OFFICIAL_ROOT} {`,
    ...lines,
    `  --official-font: ${fontStack(font)};`,
    '}',
    BLOCK_END,
  ].join('\n');
}

/** 主題檔裡由指令產生的區段（含開始與結束的標記）。找不到標記時拋出例外。 */
export function readThemeBlock(themeCss) {
  const begin = themeCss.indexOf(BLOCK_BEGIN);
  const end = themeCss.indexOf(BLOCK_END);
  if (begin < 0 || end < begin) throw new Error('主題檔沒有「官方設定的值」的開始與結束標記');
  return themeCss.slice(begin, end + BLOCK_END.length);
}

/** 換掉主題檔裡由指令產生的區段，區段外不動。 */
export const replaceThemeBlock = (themeCss, block) => themeCss.replace(readThemeBlock(themeCss), () => block);
