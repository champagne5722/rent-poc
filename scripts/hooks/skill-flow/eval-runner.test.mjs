// #316 的單元測試：評估題比對程式。題目都是自編的假題目，檔案一律寫進暫存目錄。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { scoreEval } from './eval-runner.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const runner = path.join(here, 'eval-runner.mjs');

const questions = [
  { id: 'f-01', request: '假題目：把假的清單頁改成表格', required: ['skill-a'] },
  { id: 'f-02', request: '假題目：為假功能寫規格', required: ['skill-b'] },
  { id: 'f-03', request: '假題目：拆假規格成票', required: ['skill-b', 'skill-c'] },
  { id: 'f-04', request: '假題目：整理假術語', required: ['skill-d'] },
];

test('全對：比率 1，沒有錯題', () => {
  const choices = { 'f-01': ['skill-a'], 'f-02': ['skill-b'], 'f-03': ['skill-c', 'skill-b'], 'f-04': 'skill-d' };
  const r = scoreEval(questions, choices);
  assert.equal(r.total, 4);
  assert.equal(r.correct, 4);
  assert.equal(r.rate, 1);
  assert.deepEqual(r.wrong, []);
});

test('部分錯：列出錯題、缺少與多選的 skill', () => {
  const choices = { 'f-01': ['skill-a'], 'f-02': ['skill-x'], 'f-03': ['skill-b'], 'f-04': ['skill-d', 'skill-e'] };
  const r = scoreEval(questions, choices);
  assert.equal(r.correct, 1);
  assert.equal(r.rate, 0.25);
  assert.deepEqual(r.wrong.map((w) => w.id), ['f-02', 'f-03', 'f-04']);
  assert.deepEqual(r.wrong[0], { id: 'f-02', reason: 'wrong', required: ['skill-b'], chosen: ['skill-x'], missing: ['skill-b'], extra: ['skill-x'] });
  assert.deepEqual(r.wrong[1].missing, ['skill-c']);
  assert.deepEqual(r.wrong[2].extra, ['skill-e']);
});

test('紀錄缺題：算錯題，分母仍是題目總數', () => {
  const r = scoreEval(questions, { 'f-01': ['skill-a'], 'f-02': ['skill-b'] });
  assert.equal(r.total, 4);
  assert.equal(r.correct, 2);
  assert.equal(r.rate, 0.5);
  assert.deepEqual(r.wrong.map((w) => [w.id, w.reason]), [['f-03', 'missing-record'], ['f-04', 'missing-record']]);
});

test('紀錄裡有題目沒有的編號：列在 unknownIds，不影響比率', () => {
  const r = scoreEval(questions.slice(0, 1), { 'f-01': ['skill-a'], 'zz-99': ['skill-a'] });
  assert.equal(r.rate, 1);
  assert.deepEqual(r.unknownIds, ['zz-99']);
});

test('題目格式錯誤：丟出錯誤', () => {
  assert.throws(() => scoreEval([{ id: 'a', required: [] }], {}), /required/);
  assert.throws(() => scoreEval([{ id: 'a', required: ['x'] }, { id: 'a', required: ['x'] }], {}), /重複/);
  assert.throws(() => scoreEval([], {}), /沒有題目/);
});

function run(args, env = {}) {
  return spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
}

test('命令列：用參數指定檔案，輸出比率與錯題', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-eval-'));
  const qf = path.join(dir, 'q.json');
  const cf = path.join(dir, 'c.json');
  fs.writeFileSync(qf, JSON.stringify({ questions }));
  fs.writeFileSync(cf, JSON.stringify({ 'f-01': ['skill-a'], 'f-02': ['skill-x'] }));
  const r = run(['--questions', qf, '--choices', cf]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /選對 1 \/ 4/);
  assert.match(r.stdout, /25\.0%/);
  assert.match(r.stdout, /f-02/);
  assert.match(r.stdout, /缺紀錄/);
  const j = run(['--questions', qf, '--choices', cf, '--json']);
  assert.equal(JSON.parse(j.stdout).correct, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('命令列：用環境變數指定檔案；沒指定或檔案不存在時結束碼 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-eval-'));
  const qf = path.join(dir, 'q.json');
  const cf = path.join(dir, 'c.json');
  fs.writeFileSync(qf, JSON.stringify({ questions: questions.slice(0, 1) }));
  fs.writeFileSync(cf, JSON.stringify({ 'f-01': ['skill-a'] }));
  const ok = run([], { SKILL_FLOW_EVAL_QUESTIONS: qf, SKILL_FLOW_EVAL_CHOICES: cf });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /100\.0%/);
  assert.equal(run([]).status, 2);
  assert.equal(run(['--questions', path.join(dir, 'none.json'), '--choices', cf]).status, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('格式說明寫明欄位、手動執行時機、不進 CI、扮主控的子代理只輸出 skill 名稱', () => {
  const doc = fs.readFileSync(path.join(here, 'eval-format.md'), 'utf8');
  for (const s of ['`id`', '`request`', '`required`', '對照表', '外掛升版', '不接進 CI', '扮主控', '只輸出它選的 skill 名稱']) assert.ok(doc.includes(s), s);
  assert.ok(!doc.includes('不得'));
  assert.ok(!/\p{Extended_Pictographic}/u.test(doc));
});

test('repo 內沒有題目檔，程式也沒有寫死 repo 外的絕對路徑', () => {
  for (const f of fs.readdirSync(here)) assert.ok(!/question/i.test(f), f);
  const src = fs.readFileSync(runner, 'utf8');
  assert.ok(!src.includes('/Users/'));
  assert.ok(!src.includes('side-session-notes'));
  assert.ok(!src.includes('rent-poc-notes'));
});
