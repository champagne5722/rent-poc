// 「依據的決定」的解析（#681，規格 #658 S2-05）。完成檢查表與建 issue 的檢查共用，不依賴其他檔。
const LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?依據的決定(?:\*\*)?\s*[:：]\s*(?:\*\*)?(.*)$/m;

const HEADING = /^\s*#{1,6}\s*(?:\*\*)?依據的決定(?:\*\*)?\s*$/m;

/**
 * 本文裡「依據的決定」的內容。沒有時回傳 null。兩種寫法：
 * 一行「依據的決定：…」；或標題「### 依據的決定」，內容是標題之後到下一個標題之前（#681 試跑加入，規格 #658 用這種寫法）。
 */
export function basisLine(body) {
  const text = String(body);
  const m = text.match(LINE);
  if (m) return m[1].trim();
  const h = text.match(HEADING);
  if (!h) return null;
  const rest = text.slice(h.index + h[0].length).split('\n');
  const out = [];
  for (const line of rest) {
    if (/^\s*#{1,6}\s/.test(line)) break;
    out.push(line);
  }
  return out.join('\n').trim();
}

/** 那一行列出的東西：{ issues: [票號], adrs: [四位數編號字串], none: boolean }。 */
export function parseBasis(text) {
  const issues = [...new Set([...text.matchAll(/(?:^|[^A-Za-z0-9])#(\d+)\b/g)].map((m) => Number(m[1])))];
  const adrs = [...new Set([...text.matchAll(/\bADR[-\s]?(\d{1,4})\b/gi)].map((m) => m[1].padStart(4, '0')))];
  return { issues, adrs, none: /沒有/.test(text) };
}

