// 證明頁：這一次更新憑什麼換上去。每次更新重寫一份，內容全部來自這次的檢查結果。純函式。
import { COUNTS } from './check.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const clock = (iso) => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hourCycle: 'h23', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)).replace(/\s/g, ' ');
const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td${String(c).length <= 4 ? ' style="white-space:nowrap"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

/** runs 是最近幾次更新的紀錄，新的在前。designProof 是設計那幾輪的證明的檔名，有才連過去。 */
export function renderProof({ summary, previous, checks, runs = [], designProof = null }) {
  return `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>看板這一次更新的證明</title>
<style>body{font:16px/1.7 system-ui,"PingFang TC",sans-serif;color:#1f2328;background:#fff;max-width:860px;margin:0 auto;padding:40px 24px}h1{font-size:26px;line-height:1.35;margin:0 0 8px}h2{font-size:18px;margin:36px 0 8px}p{margin:0 0 12px}table{width:100%;border-collapse:collapse;font-size:15px}th,td{text-align:left;vertical-align:top;padding:8px 12px 8px 0;border-bottom:1px solid #d8dee4}th{font-weight:600;white-space:nowrap}td{font-variant-numeric:tabular-nums;overflow-wrap:anywhere}li{margin:4px 0}</style></head>
<body><h1>這一次更新憑什麼換上去</h1>
<p>看板上的資料是 ${esc(clock(summary.takenAt))} 的。${checks.length} 項檢查全過才換上去；有一項不過，就留著舊的那份。</p>
<h2>檢查了什麼</h2>${table(['檢查', '結果', '量到的'], checks.map((c) => [c.name, c.ok ? '通過' : '不過', c.detail]))}
<h2>件數和上一次比</h2>${table(['項目', '這一次', '上一次'], Object.entries(COUNTS).map(([k, name]) => [name, summary.counts[k], previous?.counts?.[k] ?? '沒有']))}
<h2>資料從哪裡來</h2>${table(['來源', '讀到的時間'], summary.sources.map((s) => [s.name, clock(s.at)]))}
${runs.length ? `<h2>最近幾次更新</h2>${table(['時間', '結果', '花了幾秒'], runs.map((r) => [clock(r.at), r.ok ? '換上去了' : `沒有換：${r.reason}`, r.seconds]))}` : ''}
<h2>這一頁不能證明什麼</h2><ul><li>這些檢查看的是資料讀得完整、頁面打得開、前後說法一致。讀的人懂不懂、狀態的算法對不對，不在這裡。</li><li>件數只擋一次少掉三成以上；少一點點不會擋。</li>${designProof ? `<li>看板的設計與審查結果在<a href="${encodeURI(designProof)}">之前那一份證明</a>。</li>` : ''}</ul></body></html>
`;
}
