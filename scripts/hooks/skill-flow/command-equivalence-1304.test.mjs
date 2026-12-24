// #1304 第 3 輪：共用的 command-ops.mjs（陳述切分、findOperations 的目錄推算）的行為，必須和基準版 2fa5277d4 完全相同。
// 基準版的原檔留在 command-ops-2fa5277d4.fixture.mjs（不改）。用語料對其他呼叫端（推送、留言、圖冊、合併）會用到的輸出逐一比對新舊：
// 每個陳述的 kind、text、heredoc、cwd、變數表、已寫入的檔案、管線來源，差異必須是 0。commit 的資料夾在 commit-ops.mjs 自己算，不經過這裡。
// 新增的欄位（begin、depth、pipeOut、background）只給 commit-ops.mjs 用，不在比對的欄位裡。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findOperations, findOperationsOrWhole, splitStatements } from './command-ops.mjs';
import * as base from './command-ops-2fa5277d4.fixture.mjs';
import { buildCorpus } from './commit-corpus-kit.mjs';

const W = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'equiv-1304-')));

// 其他檢查的操作形狀：各種開頭的陳述都收，這樣每個陳述的 cwd 都會被比較
const ANY = () => 'op';
const FIRST_WORD = (t) => (/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:gh|git|echo|cat|ls|true|bash|sh|touch|cp|mv)\b/.test(t) ? 'op' : null);

// 手寫的 cd 與串接寫法：括號、命令替換、管線、背景、條件、迴圈、函式
const HAND = [
  '(cd /tmp && ls); gh issue comment 1 --body x',
  'X=$(cd /tmp && pwd); gh issue close 2',
  'cd /tmp | cat; gh pr merge 5',
  'cd /tmp & gh issue close 3',
  'cd /tmp && ls & gh pr create',
  '(cd /a); (cd /b); git push origin dev',
  'ls | (cd /a && cat); gh issue comment 4 --body-file f.md',
  'cd /a || exit 1; gh issue close 5',
  'cd $X && gh issue close 6',
  'cd - && gh issue close 7',
  'cd; gh issue close 8',
  'cd -- /a; gh issue close 9',
  'pushd /a >/dev/null; gh issue close 10',
  'popd; gh issue close 11',
  'if true; then cd /a; fi; gh issue close 12',
  'for d in /a /b; do cd $d; gh issue close 13; done',
  'f() { cd /a; }; f; gh issue close 14',
  '{ cd /a; }; gh issue close 15',
  'cd /a/* && gh issue close 16',
  'cd {/a,/b} && gh issue close 17',
  'cd ~nobody && gh issue close 18',
  'cd "$(pwd)/x" && gh issue close 19',
  'cd /a && cd rel && gh issue close 20',
  'W=/w; cd $W && gh issue close 21',
  'then cd /a; gh issue close 22',
  'time cd /a; gh issue close 23',
  'cd /a 2>&1; gh issue close 24',
  'cd /a && \\\n  gh issue close 25',
  'echo a | cd /a; gh issue close 26',
  'cat <<EOF > f.md\nbody\nEOF\ncd /a && gh issue comment 27 --body-file f.md',
  'git push origin dev & cd /a; gh issue close 28',
  'echo "$(cd /a && pwd)"; gh issue close 29',
  '`cd /a`; gh issue close 30',
  'eval "cd /a"; gh issue close 31',
];

const shapeOps = (ops) =>
  ops.map((o) => ({
    kind: o.kind,
    text: o.text,
    heredoc: o.heredoc,
    cwd: o.cwd,
    vars: [...o.vars].map(([k, v]) => [k, v.text, v.unknownAt]),
    written: [...o.written],
    piped: o.piped ? { text: o.piped.text, heredoc: o.piped.heredoc ?? null } : null,
  }));
const shapeStatements = (stmts) => stmts.map((s) => ({ text: s.text, heredoc: s.heredoc, pipedFrom: s.pipedFrom ? s.pipedFrom.text : null, cut: s.cut, end: s.end, inParen: s.inParen }));

const corpus = [...buildCorpus(W).map((c) => c.command), ...HAND];

test('[E1] 語料至少數千個，含手寫的括號、命令替換、管線、背景、條件、迴圈、函式裡的 cd', () => {
  assert.ok(corpus.length >= 3000, `語料有 ${corpus.length}`);
  assert.ok(HAND.length >= 30);
});

test('[E2] splitStatements：每個陳述的 text、heredoc、管線來源、cut、end、inParen 和基準版相同：差異 0', () => {
  const diffs = corpus.filter((c) => JSON.stringify(shapeStatements(splitStatements(c))) !== JSON.stringify(shapeStatements(base.splitStatements(c))));
  assert.deepEqual(diffs, []);
});

test('[E3] findOperations（含 cwd、變數、寫入的檔案、管線來源）：任何一種操作形狀，新舊輸出相同：差異 0', () => {
  for (const [name, classify] of [['每個陳述', ANY], ['常見指令開頭', FIRST_WORD]]) {
    const diffs = corpus.filter((c) => JSON.stringify(shapeOps(findOperations(c, classify, { cwd: W }))) !== JSON.stringify(shapeOps(base.findOperations(c, classify, { cwd: W }))));
    assert.deepEqual(diffs, [], name);
  }
});

test('[E4] findOperationsOrWhole：新舊輸出相同：差異 0', () => {
  const diffs = corpus.filter((c) => JSON.stringify(shapeOps(findOperationsOrWhole(c, ANY, { cwd: W }))) !== JSON.stringify(shapeOps(base.findOperationsOrWhole(c, ANY, { cwd: W }))));
  assert.deepEqual(diffs, []);
});

test('[E5] 語料有鑑別力：括號、管線、背景裡的 cd 在基準版會漏到後面（cwd 變），證明比對看得到 cwd', () => {
  const leaked = HAND.filter((c) => {
    const ops = base.findOperations(c, FIRST_WORD, { cwd: '/base' });
    return ops.some((o) => o.cwd !== '/base');
  });
  assert.ok(leaked.length >= 10, `cwd 有變的手寫指令 ${leaked.length} 個`);
});
