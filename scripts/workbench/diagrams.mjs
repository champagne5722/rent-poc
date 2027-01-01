// 產品視角的圖：一間房子的一生。內容來自商業設計（business.mjs），每一塊只寫它對應哪幾件使用者做得到的事；能不能用由狀態即時決定，圖上不寫死。
// 畫法照 diagram-design（apple-editorial：中性底、系統字、直角連線、4px 格線），顏色改用後台設計系統的代號。
import { MARKS } from './marks.mjs';
import { needsOf } from './business.mjs';
import { combine, ORDER, STAGE } from './status.mjs';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export const DIAGRAM_CSS = `
.dg{font-family:var(--font-sans,'Inter Variable','PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif)}
.dg-name{font-size:14px;font-weight:600;fill:var(--foreground,#0a0a0a)} .dg-sub{font-size:12px;font-weight:400;fill:var(--muted-foreground,#6b6b6b)}
.dg-mark{font-size:12px;font-weight:500} .dg-label{font-size:12px;font-weight:500;fill:var(--muted-foreground,#6b6b6b)} .dg-head{font-size:14px;font-weight:600;fill:var(--foreground,#0a0a0a)}
.dg-paper{fill:var(--background,#ffffff)} .dg-zone{fill:none;stroke:var(--border,#e5e5e5);stroke-width:1}
.dg-line{fill:none;stroke:var(--muted-foreground,#6b6b6b);stroke-width:1.2} .dg-tip{fill:var(--muted-foreground,#6b6b6b)} .dg-rule{stroke:var(--border,#e5e5e5);stroke-width:1}
.dg-box{fill:var(--background,#ffffff);stroke:var(--checkbox-border,#8f8f8f);stroke-width:1} .dg-mark{fill:var(--muted-foreground,#6b6b6b)} .dg-icon{color:var(--checkbox-border,#8f8f8f)}
.dg-can .dg-box{fill:var(--success-subtle,#eef6f0);stroke:var(--success-border,#c5e0cc)} .dg-can .dg-icon,.dg-walk .dg-icon{color:var(--dg-all,#15803d)} .dg-can .dg-mark,.dg-walk .dg-mark{fill:var(--dg-all,#15803d)}
.dg-half .dg-icon{color:var(--foreground,#0a0a0a)} .dg-half .dg-mark{fill:var(--foreground,#0a0a0a)}
.dg-todo .dg-box{fill:var(--muted,#f5f5f5);stroke-dasharray:4 3}
.dg-bar{fill:var(--muted,#f5f5f5);stroke:var(--border,#e5e5e5);stroke-width:1} .dg-bar-empty{fill:var(--background,#ffffff);stroke:var(--checkbox-border,#8f8f8f);stroke-dasharray:4 3} .dg-bar-focal{stroke:var(--foreground,#0a0a0a)}
.dg-bug .dg-icon{color:var(--warning,#a8510a)} .dg-bug .dg-mark{fill:var(--warning,#a8510a)}
.dg-dash{stroke-dasharray:5 4} .dg-strong{stroke:var(--foreground,#0a0a0a);stroke-width:1.6}
.dg-bartext{font-size:12px;font-weight:500;fill:var(--foreground,#0a0a0a)} .dg-guide{stroke:var(--border,#e5e5e5);stroke-width:1;stroke-dasharray:3 3}
.dg-broken .dg-box{stroke:var(--destructive,#b91c1c)} .dg-broken .dg-icon{color:var(--destructive,#b91c1c)} .dg-broken .dg-mark{fill:var(--destructive,#b91c1c)}
`;

/** 和頁面同一套圖示，14px。 */
const icon = (state, x, y) => `<svg class="dg-icon" x="${x}" y="${y}" width="14" height="14" viewBox="0 0 16 16">${MARKS[state]}</svg>`;

function canvas(slug, title, desc, w, h, stateOf) {
  const zones = []; const lines = []; const labels = []; const nodes = []; const list = [];
  const used = new Set();
  const api = {
    zone: (x, y, width, height, label) => zones.push(`<rect class="dg-zone" x="${x}" y="${y}" width="${width}" height="${height}" rx="10"/>${label ? `<text class="dg-head" x="${x + 16}" y="${y + 24}">${esc(label)}</text>` : ''}`),
    text: (x, y, s, cls = 'dg-head', anchor = 'start') => zones.push(`<text class="${cls}" x="${x}" y="${y}" text-anchor="${anchor}">${esc(s)}</text>`),
    rule: (x1, x2, y) => zones.push(`<line class="dg-rule" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"/>`),
    line: (x1, y1, x2, y2, cls = '') => lines.push(`<line class="dg-line ${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#${slug}-arrow)"/>`),
    path: (d, cls = '') => lines.push(`<path class="dg-line ${cls}" d="${d}" marker-end="url(#${slug}-arrow)"/>`),
    label: (x, y, s, anchor = 'middle') => labels.push(`<text class="dg-label" x="${x}" y="${y}" text-anchor="${anchor}">${esc(s)}</text>`),
    node: (x, y, width, height, name, sub, refs) => {
      const { state, count, ids } = stateOf(refs);
      used.add(state);
      list.push({ name, sub, state, abilities: ids });
      nodes.push(`<g class="dg-node dg-${state}" data-node="${list.length}" data-name="${esc(name)}：${STAGE[state]}"><rect class="dg-box" x="${x}" y="${y}" width="${width}" height="${height}" rx="8"/><text class="dg-name" x="${x + 16}" y="${y + 28}">${esc(name)}</text>${
        sub ? `<text class="dg-sub" x="${x + 16}" y="${y + 48}">${esc(sub)}</text>` : ''}${icon(state, x + 16, y + height - 25)}<text class="dg-mark" x="${x + 36}" y="${y + height - 14}">${STAGE[state]}${state === 'half' ? `　${count}` : ''}</text></g>`);
    },
    // 事件：比一般的塊窄，第二行寫幾件做得到，放得下七個並排
    event: (x, y, width, height, name, refs) => {
      const { state, count, ids, bug } = stateOf(refs);
      // 這一塊裡有一件有已知的錯，就先說這個：和清單同一個規則，已知的錯優先於通過的檢查
      const kind = bug && state !== 'broken' ? 'bug' : state;
      used.add(kind);
      list.push({ name: name.replace(/^\d+　/, ''), sub: '', state, abilities: ids });
      nodes.push(`<g class="dg-node dg-${kind}" data-node="${list.length}" data-name="${esc(name.replace(/^\d+　/, ''))}：${kind === 'bug' ? '有已知的錯' : STAGE[state]}"><rect class="dg-box" x="${x}" y="${y}" width="${width}" height="${height}" rx="8"/><text class="dg-name" x="${x + 12}" y="${y + 28}">${esc(name)}</text>${icon(kind === 'bug' ? 'flawed' : state, x + 12, y + height - 26)}<text class="dg-mark" x="${x + 32}" y="${y + height - 15}">${count} 做得到</text></g>`);
    },
    bar: (x, y, width, height, label, kind = 'plain') => zones.push(`<rect class="dg-bar dg-bar-${kind}" x="${x}" y="${y}" width="${width}" height="${height}" rx="6"/><text class="dg-bartext" x="${x + 10}" y="${y + height / 2 + 4}">${esc(label)}</text>`),
    // 純說明用的一塊：不對到任何一件事，不能點
    box: (x, y, width, height, name, sub) => zones.push(`<rect class="dg-box" x="${x}" y="${y}" width="${width}" height="${height}" rx="8"/><text class="dg-name" x="${x + 12}" y="${y + 22}">${esc(name)}</text><text class="dg-sub" x="${x + 12}" y="${y + 40}">${esc(sub)}</text>`),
    guide: (x, y1, y2) => zones.push(`<line class="dg-guide" x1="${x}" y1="${y1}" x2="${x}" y2="${y2}"/>`),
    done: () => {
      // 沒有會變狀態的塊（純說明的圖）就不放狀態的圖例。「有已知的錯」排在做一部分後面，和功能頁同一組六種。
      const kinds = [...ORDER.filter((k) => k !== 'broken' || used.has(k)).filter((k) => k !== 'todo'), 'bug', 'todo'];
      const legend = !list.length ? '' : kinds.map((k, i) => `<g class="dg-${k}">${icon(k === 'bug' ? 'flawed' : k, i * 148, h - 23)}<text class="dg-mark" x="${20 + i * 148}" y="${h - 12}">${k === 'bug' ? '有已知的錯' : STAGE[k]}</text></g>`).join('');
      return { slug, title, desc, width: w + 8, nodes: list, svg: `<svg class="dg" viewBox="-4 -4 ${w + 8} ${h + 8}" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="${slug}-title ${slug}-desc"><title id="${slug}-title">${esc(title)}</title><desc id="${slug}-desc">${esc(desc)}</desc><defs><marker id="${slug}-arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon class="dg-tip" points="0 0, 8 3, 0 6"/></marker></defs><rect class="dg-paper" x="-4" y="-4" width="${w + 8}" height="${h + 8}"/>${zones.join('')}${lines.join('')}${labels.join('')}${nodes.join('')}${legend}</svg>` };
    },
  };
  return api;
}

/** 一間房子的一生：上面一排是事件（可以點，看對應的需求），下面四條線是誰持有、誰在用、誰在管、有什麼限制，各自在某個事件換人。 */
function life(stateOf, at, spec) {
  const n = spec.events.length; const [x0, gap, top, eventH, laneH] = [72, 4, 0, 76, 52];
  const w = Math.floor((952 - x0 - gap * (n - 1)) / n); const left = (i) => x0 + (i - 1) * (w + gap);
  const lanesTop = top + eventH + 20; const bottom = lanesTop + spec.lanes.length * laneH;
  const c = canvas('product-life', spec.title, spec.desc, 952, bottom + 16 + spec.notes.length * 20 + 36, stateOf);
  spec.events.forEach((e, i) => { c.guide(left(i + 1), top + eventH, bottom); c.event(left(i + 1), top, w, eventH, `${i + 1}　${e.name}`, needsOf(e.needs, at)); });
  spec.lanes.forEach((lane, i) => {
    const y = lanesTop + i * laneH;
    c.rule(0, 952, y); c.text(0, y + 23, lane.name, 'dg-name'); c.text(0, y + 41, lane.sub, 'dg-sub');
    for (const b of lane.bars) c.bar(left(b.from) + 2, y + 12, (b.to > n ? 952 : left(b.to)) - left(b.from) - 4, 28, b.label, b.kind);
  });
  c.rule(0, 952, bottom);
  spec.notes.forEach((t, i) => c.text(0, bottom + 28 + i * 20, t, 'dg-sub'));
  return c.done();
}

/** 三種把房子交出去的方式，各一條責任鏈：誰和誰簽了什麼。中間的人被跳過時（租約直接是屋主和承租人的），他畫在下面一排。 */
function chain(spec) {
  const [W, H, col, pad] = [136, 52, [232, 516, 800], 22];
  const tall = (c) => c.parties.length > 2 && c.links.some((l) => Math.abs(c.parties.findIndex((p) => p.name === l.from) - c.parties.findIndex((p) => p.name === l.to)) > 1);
  const heights = spec.map((c) => (tall(c) ? 176 : 96));
  const total = heights.reduce((a, h) => a + h + 12, 0);
  const c = canvas('product-chain', '三種把房子交出去的方式，責任鏈不一樣', spec.map((x) => `${x.way}：${x.contract}。`).join(''), 952, total + 28, () => ({}));
  let y = 0;
  spec.forEach((way, n) => {
    const h = heights[n]; const three = way.parties.length > 2; const low = tall(way);
    c.zone(0, y, 952, h, way.way);
    way.note.split('。').filter(Boolean).forEach((t, i) => c.text(16, y + 46 + i * 18, t, 'dg-sub'));
    const at = way.parties.map((_, i) => ({ x: col[three ? i : i * 2], y: y + pad + (low && i === 1 ? H + 28 : 0) }));
    for (const l of way.links) {
      const [a, b] = [way.parties.findIndex((p) => p.name === l.from), way.parties.findIndex((p) => p.name === l.to)];
      const cls = l.kind === 'focal' ? 'dg-strong' : l.kind === 'dashed' ? 'dg-dash' : '';
      const [from, to] = [at[a], at[b]]; const mid = (from.x + W + to.x) / 2;
      if (from.y === to.y) { c.line(from.x + W, from.y + H / 2, to.x, to.y + H / 2, cls); c.label(mid, from.y + H / 2 - 8, l.label); }
      // 往下再往右，或往右再往上：直角連線，字放在橫的那一段下面
      else if (to.y > from.y) { c.path(`M${from.x + W / 2} ${from.y + H}V${to.y + H / 2}H${to.x}`, cls); c.label((from.x + W / 2 + to.x) / 2, to.y + H / 2 + 18, l.label); }
      else { c.path(`M${from.x + W} ${from.y + H / 2}H${to.x + W / 2}V${to.y + H}`, cls); c.label((from.x + W + to.x + W / 2) / 2, from.y + H / 2 + 18, l.label); }
    }
    way.parties.forEach((p, i) => c.box(at[i].x, at[i].y, W, H, p.name, p.role));
    y += h + 12;
  });
  c.line(0, y + 10, 36, y + 10); c.label(44, y + 14, '合約：誰對誰負責', 'start');
  c.line(216, y + 10, 252, y + 10, 'dg-dash'); c.label(260, y + 14, '代為處理，沒有另一份合約', 'start');
  c.line(480, y + 10, 516, y + 10, 'dg-strong'); c.label(524, y + 14, '這張圖的重點', 'start');
  return c.done();
}

export function buildDiagrams(facts, business) {
  const missing = new Set();
  const stateOf = (refs) => {
    const real = refs.map((id) => facts.capabilities.get(id)).filter(Boolean);
    if (facts.features.length) for (const id of refs) if (!facts.capabilities.has(id)) missing.add(id);
    return { bug: real.some((c) => c.bugs?.length > 0), state: combine(real.map((c) => c.stage)), count: `${real.filter((c) => c.stage === 'can').length} / ${real.length}`, ids: real.map((c) => c.id) };
  };
  const at = (step) => facts.path.find((p) => p.step === step)?.capabilities ?? [];
  const out = business?.life ? [{ ...life(stateOf, at, business.life), scope: '只算屋主第一版' }] : [];
  if (business?.chains?.every((c) => c.parties && c.links)) out.push({ ...chain(business.chains), scope: '' });
  return Object.assign(out, { missing: [...missing] });
}

/** 單獨一張圖的網頁，給 diagram-design 的自檢與幾何檢查用。 */
export const standalone = (d) => `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${esc(d.title)}</title>
<style>body{margin:32px;background:#fff}.wrap{overflow-x:auto}svg{width:100%;min-width:${d.width}px;display:block}${DIAGRAM_CSS}</style></head>
<body><div class="wrap">${d.svg}</div></body></html>
`;
