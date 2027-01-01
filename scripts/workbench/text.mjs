// 給使用者看的文字：拿掉票號與程式字、檢查還有沒有工程字、遮掉不該出現的個資。

/** 票與對照表上的文字拿掉票號、連結與路徑，留下讀得懂的句子。 */
export function humanize(text) {
  return String(text ?? '')
    .replace(/@"[^"]*?([^"/]*)"/g, '（附件：$1）')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s*(?:PR\s*)?#\d+(?:\s*、\s*#\d+)*\s*/g, '')
    .replace(/（[^（）]*(?:src|docs|scripts)\/[^（）]*）/g, '')
    .replace(/`?(?:src|docs|scripts)\/[\w./[\]-]+`?\s*的?/g, '')
    .replace(/（[、，\s]*）/g, '')
    .replace(/[`*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 給使用者的頁面不准出現的字：票號、標籤、PR、決策紀錄代號、流程與工程用語。
export const ENGINEERING = /#\d+|\bPRs?\b|\bADR\b|\bspecs?\b|\bissues?\b|\bcommit|\bbug\b|\bAPI\b|\bCI\b|\bUI\/UX\b|\brepo\b|\bschema\b|\bmigration|GitHub|\bbackend\b|\bfrontend\b|\bPhase\b|ready-for|needs-(?:info|triage)|wayfinder|(?:src|docs|scripts)\/|\.(?:tsx?|mjs|json|md)\b|後端|前端|盲審|驗屍|四關|議題|標籤|分支|子票|票號|拆票|這張票|開票|規格|卡住 \d|可以開工|派工|主控|dev\b|\bS\d\d\b/i;

export const isPlain = (text) => !ENGINEERING.test(text);

const SECRETS = [
  ['電子郵件', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ['本機路徑', /(?:\/Users\/|\/home\/|\/private\/|\/tmp\/|C:\\Users\\)[^\s"'<>、，。）)]*/g],
  ['金鑰', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['手機號碼', /(?<![\d.])09\d{2}-?\d{3}-?\d{3}(?![\d.])/g],
  ['身分證字號', /(?<![A-Za-z0-9])[A-Z][12]\d{8}(?![A-Za-z0-9])/g],
  ['工作階段連結', /https:\/\/claude\.ai\/code\/[\w/-]+/g],
];

/** 只對資料用，不對程式碼用。回傳遮過的文字與各種有幾處。 */
export function redact(text) {
  const found = {};
  let out = text;
  for (const [name, re] of SECRETS) out = out.replace(re, () => { found[name] = (found[name] || 0) + 1; return '（已遮住）'; });
  return { text: out, found };
}

/** 整份資料裡的每一段文字都遮過，再轉成 JSON。先轉再遮會把引號前的符號吃掉，變成讀不懂的檔。 */
export function redactJson(data, space) {
  const found = {};
  const text = JSON.stringify(data, (_, v) => {
    if (typeof v !== 'string') return v;
    const r = redact(v);
    for (const [k, n] of Object.entries(r.found)) found[k] = (found[k] || 0) + n;
    return r.text;
  }, space);
  return { text, found };
}
