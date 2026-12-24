// #1304 第 2 輪：語料比對（做法同 #1364 的 [G1]）。
// 基準版 2fa5277d4 的偵測正規式凍結在這裡，用程式產生數百個指令（前綴、換行、串接、子殼層、引號、heredoc、commit 的寫法，
// 以及只是文字的寫法），每一個都標明是不是真的 commit。兩個數字必須是 0：
//   1. 基準版偵測得到的真 commit，現在漏掉。
//   2. 不是 commit 的指令，現在卻處理（偵測成 commit、包裝類或看不懂）。
// 另外要求現在漏掉的真 commit 本身也是 0（比基準版更嚴）。基準版的誤判與漏判數字另外記下，證明語料有鑑別力。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildCorpus } from './commit-corpus-kit.mjs';
import { parseCommitCommand } from './commit-ops.mjs';

// 凍結：2fa5277d4 的 protected-files.mjs 的 COMMIT_SOURCE。不引用現在的程式，也不為別的目的修改。
const BASELINE = /(^|[;&|(\n]\s*)git\s+commit\b/;

const W = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'corpus-1304-')));

const corpus = buildCorpus(W);
const detectsNow = (command) => {
  const p = parseCommitCommand(command, { cwd: W });
  return p.ops.some((o) => o.kind === 'commit') || p.wrapped || p.unparsable || p.unrecognized;
};

test('[G1] 語料至少數百個，真 commit 與只是文字的各有一批', () => {
  assert.ok(corpus.length >= 500, `語料有 ${corpus.length} 個`);
  assert.ok(corpus.filter((c) => c.truth).length >= 300);
  assert.ok(corpus.filter((c) => !c.truth).length >= 200);
});

test('[G2] 基準版偵測得到的真 commit，現在漏掉：0；現在漏掉的真 commit：0', () => {
  const lostFromBaseline = corpus.filter((c) => c.truth && BASELINE.test(c.command) && !detectsNow(c.command));
  assert.deepEqual(lostFromBaseline.map((c) => c.command), []);
  const lost = corpus.filter((c) => c.truth && !detectsNow(c.command));
  assert.deepEqual(lost.map((c) => c.command), []);
});

test('[G3] 不是 commit 的指令，現在處理（偵測成 commit、包裝類或看不懂）：0', () => {
  const handled = corpus.filter((c) => !c.truth && detectsNow(c.command));
  assert.deepEqual(handled.map((c) => c.command), []);
});

test('[G5] 標成包裝類（wrapped）的真 commit，必須判成包裝類，不能只靠別的原因擋下', () => {
  const wrapped = corpus.filter((c) => c.truth && c.wrapped);
  assert.ok(wrapped.length >= 200, `包裝類語料有 ${wrapped.length}`);
  const notWrapped = wrapped.filter((c) => {
    const p = parseCommitCommand(c.command, { cwd: W });
    return !p.wrapped;
  });
  assert.deepEqual(notWrapped.map((c) => c.command), []);
});

test('[G4] 語料有鑑別力：基準版漏掉不少真 commit，也誤判不少只是文字的指令', () => {
  const baselineMissed = corpus.filter((c) => c.truth && !BASELINE.test(c.command)).length;
  const baselineFalse = corpus.filter((c) => !c.truth && BASELINE.test(c.command)).length;
  assert.ok(baselineMissed >= 100, `基準版漏掉 ${baselineMissed}`);
  assert.ok(baselineFalse >= 20, `基準版誤判 ${baselineFalse}`);
});
