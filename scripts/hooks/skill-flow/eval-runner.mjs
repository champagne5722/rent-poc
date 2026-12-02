#!/usr/bin/env node
// #316：評估題的比對程式。只做一件事：比對標註的答案與選擇紀錄，算出選對的比率。
// 題目檔與選擇紀錄的位置由參數或環境變數指定。格式見 eval-format.md。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const asList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []);
const uniqSorted = (v) => [...new Set(asList(v))].sort();

export function scoreEval(questions, choices) {
  if (!Array.isArray(questions) || questions.length === 0) throw new Error('沒有題目');
  const seen = new Set();
  for (const q of questions) {
    if (!q || typeof q.id !== 'string' || !q.id) throw new Error('題目缺少 id');
    if (seen.has(q.id)) throw new Error(`題目 id 重複：${q.id}`);
    seen.add(q.id);
    if (uniqSorted(q.required).length === 0) throw new Error(`題目 ${q.id} 的 required 必須是非空的 skill 名稱清單`);
  }
  const record = choices && typeof choices === 'object' ? choices : {};
  const wrong = [];
  let correct = 0;
  for (const q of questions) {
    const required = uniqSorted(q.required);
    if (!Object.hasOwn(record, q.id)) {
      wrong.push({ id: q.id, reason: 'missing-record', required, chosen: [], missing: required, extra: [] });
      continue;
    }
    const chosen = uniqSorted(record[q.id]);
    const missing = required.filter((s) => !chosen.includes(s));
    const extra = chosen.filter((s) => !required.includes(s));
    if (missing.length === 0 && extra.length === 0) correct += 1;
    else wrong.push({ id: q.id, reason: 'wrong', required, chosen, missing, extra });
  }
  const unknownIds = Object.keys(record).filter((id) => !seen.has(id)).sort();
  return { total: questions.length, correct, rate: correct / questions.length, wrong, unknownIds };
}

export function formatReport(r) {
  const lines = [`選對 ${r.correct} / ${r.total}，比率 ${(r.rate * 100).toFixed(1)}%`];
  if (r.wrong.length > 0) {
    lines.push('選錯的題目：');
    for (const w of r.wrong) {
      if (w.reason === 'missing-record') lines.push(`- ${w.id}：缺紀錄。必須用：${w.required.join('、')}`);
      else lines.push(`- ${w.id}：必須用 ${w.required.join('、')}；選了 ${w.chosen.join('、') || '（空）'}${w.missing.length ? `；缺少 ${w.missing.join('、')}` : ''}${w.extra.length ? `；多選 ${w.extra.join('、')}` : ''}`);
    }
  }
  if (r.unknownIds.length > 0) lines.push(`紀錄裡有題目檔沒有的編號：${r.unknownIds.join('、')}`);
  return lines.join('\n');
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`讀不到${label}（${file}）：${e.message}`);
  }
}

function parseArgs(argv, env) {
  const out = { questions: env.SKILL_FLOW_EVAL_QUESTIONS, choices: env.SKILL_FLOW_EVAL_CHOICES, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--questions') out.questions = argv[(i += 1)];
    else if (argv[i] === '--choices') out.choices = argv[(i += 1)];
    else if (argv[i] === '--json') out.json = true;
    else throw new Error(`不認得的參數：${argv[i]}`);
  }
  if (!out.questions) throw new Error('必須用 --questions 或環境變數 SKILL_FLOW_EVAL_QUESTIONS 指定題目檔');
  if (!out.choices) throw new Error('必須用 --choices 或環境變數 SKILL_FLOW_EVAL_CHOICES 指定選擇紀錄');
  return out;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  try {
    const a = parseArgs(argv, env);
    const qDoc = readJson(a.questions, '題目檔');
    const questions = Array.isArray(qDoc) ? qDoc : qDoc.questions;
    const result = scoreEval(questions, readJson(a.choices, '選擇紀錄'));
    process.stdout.write(`${a.json ? JSON.stringify(result, null, 2) : formatReport(result)}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`評估程式出錯：${e.message}\n`);
    return 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main());
