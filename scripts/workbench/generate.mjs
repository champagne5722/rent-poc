// 從同一批資料產生兩份東西：給使用者看的看板（一個 HTML 檔）與給主控看的漏接檢查（JSON 加短文字）。
//   node scripts/workbench/generate.mjs --out <看板.html> [--needs <需求清單.json>] [--note <現在的狀況.json>] [--history <歷史.json>] [--leaks <漏接.md>] [--summary <摘要.json>] [--save-snapshot <檔>] [--snapshot <檔>]
// 平常不直接叫這一支，叫 update.sh：它把這裡的輸出放在旁邊，檢查過才換上去。
// --needs 是屋主主線的需求清單（使用者做得到的事與例子），直接讀那個檔，不抄進別處。
// --note 是主控寫的「現在的狀況」，格式見 note.example.json；檔案不存在時頁面寫還沒有人寫。
// --history 是產生器自己存的前幾次結果，用來判斷「壞了」與「今天多了幾件」；檔案不存在就用前幾天示範站實際的結果回頭算。
// 漏接檢查的 JSON 放在 --leaks 的旁邊，副檔名換成 .json。
// --summary 是給更新程式核對用的：資料時間、各來源有沒有讀到、件數。
// 結束碼：0 全部讀到；2 有來源沒讀到（照樣產生，畫面寫明缺什麼）；1 沒有產生。
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildBoard } from './board.mjs';
import { gateOf } from './explain.mjs';
import { buildFacts, seedHistory } from './facts.mjs';
import { writeHistory } from './history.mjs';
import { findLeaks, leaksMarkdown } from './leaks.mjs';
import { renderBoard, warmUp } from './page.mjs';
import { takeSnapshot } from './sources.mjs';
import { ORDER, STAGE } from './status.mjs';
import { redact, redactJson } from './text.mjs';
import { writeSafely as save } from './store.mjs';

const { values: opt } = parseArgs({
  options: { out: { type: 'string' }, needs: { type: 'string' }, history: { type: 'string' }, note: { type: 'string' }, leaks: { type: 'string' }, snapshot: { type: 'string' }, 'save-snapshot': { type: 'string' }, summary: { type: 'string' } },
});
const here = path.dirname(fileURLToPath(import.meta.url));
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** 這次讀到多少東西。更新程式拿它和上一次比，少太多就不換。 */
function countsOf({ sources: s }, board) {
  const all = board.features.flatMap((f) => f.abilities);
  return {
    tickets: s.issues.ok ? s.issues.data.issues.length + s.issues.data.pulls.length : 0,
    needs: all.length, examples: all.flatMap((a) => a.examples).length, decisions: board.decisions.length, designs: Object.keys(board.designs).length,
    adrs: s.adrs.ok ? s.adrs.data.length : 0, checks: s.evidence.ok ? Object.values(s.evidence.data.tests).filter((t) => t === 'found').length : 0, walked: s.acceptance.ok ? s.acceptance.data.items.length : 0,
  };
}

async function main() {
  if (!opt.out) throw new Error('要用 --out 指定輸出的檔案');
  warmUp();
  const prdDraft = json(path.join(here, 'prd-draft.json'));
  const stored = opt.history && existsSync(opt.history) ? json(opt.history) : null;
  const snapshot = opt.snapshot ? json(opt.snapshot) : await takeSnapshot(new Date(), { past: !stored, needs: opt.needs });
  if (opt['save-snapshot']) save(opt['save-snapshot'], JSON.stringify(snapshot));
  snapshot.history = stored ?? seedHistory(snapshot);
  snapshot.note = opt.note && existsSync(opt.note) ? json(opt.note) : null;
  const board = buildBoard(snapshot, { drafts: json(path.join(here, 'plain-draft.json')), prdDraft, businessDraft: json(path.join(here, 'business-draft.json')), titles: json(path.join(here, 'example-titles.json')).titles });
  const { html, found } = await renderBoard(board);
  save(opt.out, html);
  const leaks = findLeaks(snapshot, prdDraft);
  if (opt.leaks) {
    save(opt.leaks, redact(leaksMarkdown(leaks)).text);
    save(opt.leaks.replace(/\.md$/, '.json'), `${redactJson({ takenAt: leaks.takenAt, unread: leaks.unread, counts: leaks.counts, leaks: leaks.leaks, capabilities: leaks.capabilities }, 1).text}\n`);
  }
  // 功能清單讀不到的那次不記：記了，下一次會把每一件都當成新加的。
  if (opt.history && snapshot.sources.plan.ok) save(opt.history, `${redactJson(writeHistory(snapshot.history, snapshot.takenAt, [...buildFacts(snapshot).capabilities.values()], leaks.counts, (c) => gateOf(c).blocks[0]?.text ?? null), 1).text}\n`);
  for (const s of Object.values(board.scopes)) console.log(s.total ? `${s.name}：${s.total} 件，${ORDER.filter((k) => s[k]).map((k) => `${STAGE[k]} ${s[k]}`).join('、')}` : `${s.name}：沒有讀到任何一件`);
  for (const w of board.note?.warnings ?? []) console.log(`現在的狀況：${w}`);
  for (const p of board.problems) console.log(`注意：${p}`);
  console.log(`漏接：${Object.entries(leaks.counts).map(([k, n]) => `${k} ${n}`).join('、')}`);
  if (Object.keys(found).length) console.log(`已遮住：${Object.entries(found).map(([k, n]) => `${k} ${n} 處`).join('、')}`);
  if (board.broken.length) console.log(`沒讀到：${board.broken.map((b) => `${b.name}：${b.error}`).join('；')}`);
  if (opt.summary) save(opt.summary, JSON.stringify({ takenAt: board.takenAt, broken: board.broken, sources: board.sources, counts: countsOf(snapshot, board) }));
  return board.broken.length ? 2 : 0;
}

process.exitCode = 1;
try {
  process.exitCode = await main();
} catch (error) {
  console.error(`沒有產生：${error.message.split('\n')[0]}`);
}
