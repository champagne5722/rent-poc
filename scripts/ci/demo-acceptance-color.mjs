// 顏色比對（#1330）。同一個顏色有好幾種寫法：主題檔寫 oklch(0.145 0 0)，瀏覽器回報 lab(2.75381 0 0)。
// 比字串會把同色判成不同，所以兩邊都換算成同一種表示法（CIE XYZ，D65 白點）再比，容許很小的誤差。
// 認得的寫法：#rgb、#rrggbb、rgb()、oklch()、oklab()、lab()（不透明）。其他寫法一律回「認不得」，比對結果是不相同，不當成通過。
// 本檔是獨立的 Node 模組，不 import 應用程式碼。

/** 容許的色差：CIE Lab 的 ΔE76 在 1 以內（約一個可察覺差異；8 位元的色碼四捨五入最多差約 0.5）。 */
export const COLOR_TOLERANCE = 1;

const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const FUNCTION = /^([a-z]+)\(\s*([^()]*?)\s*\)$/;

/** 逗號或空白分隔的參數。有 "/" 的透明度只接受 1（不透明）。回傳字串陣列，格式不對回 null。 */
function args(inner, count) {
  const [body, alpha, ...rest] = inner.split('/').map((x) => x.trim());
  if (rest.length > 0 || body === undefined) return null;
  if (alpha !== undefined && !(Number(alpha) === 1 || alpha === '100%')) return null;
  const parts = body.includes(',') ? body.split(',').map((x) => x.trim()) : body.split(/\s+/);
  if (body.includes(',') && alpha !== undefined) return null;
  return parts.length === count && parts.every((p) => p !== '') ? parts : null;
}

const num = (token) => (new RegExp(`^${NUMBER}$`, 'i').test(token) ? Number(token) : null);
/** 數字或百分比。percentOf 是 100% 對應的值。 */
function numOrPercent(token, percentOf) {
  if (token.endsWith('%')) {
    const n = num(token.slice(0, -1));
    return n === null ? null : (n / 100) * percentOf;
  }
  return num(token);
}
const hue = (token) => {
  if (token === 'none') return 0;
  const m = new RegExp(`^(${NUMBER})(deg)?$`, 'i').exec(token);
  return m ? Number(m[1]) : null;
};

const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const mul = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const SRGB_TO_XYZ = [[0.4123907993, 0.357584339, 0.1804807884], [0.2126390059, 0.715168678, 0.0721923154], [0.0193308187, 0.1191947798, 0.9505321522]];
const OKLAB_LMS = [[1, 0.3963377774, 0.2158037573], [1, -0.1055613458, -0.0638541728], [1, -0.0894841775, -1.291485548]];
const LMS_XYZ = [[1.2268798733, -0.5578149965, 0.2813910456], [-0.0405757452, 1.112286803, -0.0717110580], [-0.0763729366, -0.4214933324, 1.5869240198]];
const D50_TO_D65 = [[0.9554734527, -0.0230985368, 0.0632593086], [-0.0283697069, 1.0099954580, 0.0210413989], [0.0123140016, -0.0205076964, 1.3303659366]];
const D50 = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];

function fromSrgb(r, g, b) {
  return mul(SRGB_TO_XYZ, [r, g, b].map((c) => srgbToLinear(c / 255)));
}

function fromOklab(L, a, b) {
  const lms = mul(OKLAB_LMS, [L, a, b]).map((v) => v ** 3);
  return mul(LMS_XYZ, lms);
}

function fromLab(L, a, b) {
  const eps = 216 / 24389;
  const kappa = 24389 / 27;
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const xyzD50 = [fx ** 3 > eps ? fx ** 3 : (116 * fx - 16) / kappa, L > kappa * eps ? fy ** 3 : L / kappa, fz ** 3 > eps ? fz ** 3 : (116 * fz - 16) / kappa].map((v, i) => v * D50[i]);
  return mul(D50_TO_D65, xyzD50);
}

/** 顏色字串換成 XYZ（D65）。認不得的寫法回 null。 */
export function toXyz(input) {
  if (typeof input !== 'string') return null;
  const text = input.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return fromSrgb(...[0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)));
  }
  const fn = FUNCTION.exec(text);
  if (!fn) return null;
  const [, name, inner] = fn;
  if (name === 'rgb' || name === 'rgba') {
    const p = args(inner, 3);
    const v = p?.map((t) => numOrPercent(t, 255));
    if (!v || v.some((x) => x === null || x < 0 || x > 255)) return null;
    // rgba(r, g, b, a) 的逗號寫法在 args 已因項數不符回 null；有透明度的顏色不比對
    return fromSrgb(...v);
  }
  if (name === 'oklch') {
    const p = args(inner, 3);
    if (!p) return null;
    const L = numOrPercent(p[0], 1);
    const C = numOrPercent(p[1], 0.4);
    const H = hue(p[2]);
    if (L === null || C === null || H === null || C < 0) return null;
    const rad = (H * Math.PI) / 180;
    return fromOklab(L, C * Math.cos(rad), C * Math.sin(rad));
  }
  if (name === 'oklab') {
    const p = args(inner, 3);
    const v = p && [numOrPercent(p[0], 1), numOrPercent(p[1], 0.4), numOrPercent(p[2], 0.4)];
    return v && v.every((x) => x !== null) ? fromOklab(...v) : null;
  }
  if (name === 'lab') {
    const p = args(inner, 3);
    const v = p && [numOrPercent(p[0], 100), numOrPercent(p[1], 125), numOrPercent(p[2], 125)];
    return v && v.every((x) => x !== null) ? fromLab(...v) : null;
  }
  return null;
}

/** XYZ（D65）換成 CIE Lab（D65 白點），用來量色差。 */
function labOf(xyz) {
  const white = [0.95047, 1, 1.08883];
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const [fx, fy, fz] = xyz.map((v, i) => f(v / white[i]));
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** 兩個顏色字串是不是同一個顏色（色差在容許範圍內）。任何一邊認不得時回 false。 */
export function sameColor(a, b) {
  const xa = toXyz(a);
  const xb = toXyz(b);
  if (!xa || !xb) return false;
  const [la, lb] = [labOf(xa), labOf(xb)];
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]) <= COLOR_TOLERANCE;
}

/** 這個字串是不是認得的顏色寫法（給呼叫端區分「不同色」與「認不得」）。 */
export const isKnownColor = (value) => toXyz(value) !== null;
