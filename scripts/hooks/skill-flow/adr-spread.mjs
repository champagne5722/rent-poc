// 列出引用某份決策紀錄（ADR）的規格與票，並輸出擴散清單的範本（#682，S2-06）。
// 用法：
//   node scripts/hooks/skill-flow/adr-spread.mjs --pr <PR 編號>      看這個 PR 改到的每份 ADR
//   node scripts/hooks/skill-flow/adr-spread.mjs --adr 0009,0101    直接指定 ADR 編號
// 可加 -R <owner/repo>。輸出是可以貼進 PR 本文的「擴散清單」。處理結果先寫「待填」，逐項改成「已改」或「不受影響：理由」。
// 引用的依據：票的標題與本文裡的 ADR 編號（含 S2-05 的「依據的決定」那一行）。開著的票全列，已關的只列規格。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spreadTemplate } from './adr-spread-lib.mjs';
import { ghFetchIssues, ghFetchPr, spreadRows } from './adr-spread-checks.mjs';
import { DEFAULT_REPO } from './completion-checks.mjs';

function parseArgs(argv) {
  const out = { repo: DEFAULT_REPO, pr: null, adrs: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--pr') out.pr = argv[(i += 1)];
    else if (argv[i] === '--adr') out.adrs = String(argv[(i += 1)] ?? '').split(',').filter(Boolean).map((s) => s.trim().replace(/^ADR-?/i, '').padStart(4, '0'));
    else if (argv[i] === '-R' || argv[i] === '--repo') out.repo = argv[(i += 1)];
  }
  return out;
}

export async function main(argv = process.argv.slice(2), { fetchPr = ghFetchPr, fetchIssues = ghFetchIssues, write = (s) => process.stdout.write(s) } = {}) {
  const args = parseArgs(argv);
  if (!args.pr && args.adrs.length === 0) {
    process.stderr.write('用法：adr-spread.mjs --pr <編號> 或 --adr <ADR 編號,...>\n');
    return 1;
  }
  const opts = { repo: args.repo };
  const pr = args.pr ? await fetchPr({ ...opts, selector: args.pr }) : { files: args.adrs.map((id) => ({ path: `docs/adr/${id}-x.md`, status: 'modified' })) };
  const { adrs, rows } = await spreadRows(pr, fetchIssues, opts);
  if (adrs.length === 0) {
    write('這個 PR 沒有改到決策紀錄（docs/adr），不需要擴散清單。\n');
    return 0;
  }
  write(`${spreadTemplate(rows)}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
