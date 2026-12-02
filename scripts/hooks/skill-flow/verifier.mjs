// 驗收者（#309）：規格（to-spec）與拆票（to-tickets）完成後，由全新的子代理檢查產出物。
// 規格是 #298。這個檔案不啟動子代理，只做三件事：
// 1. buildVerifierInput：組出驗收者的輸入，內容只有 SKILL.md 與產出物。
//    輸入混入工人的自我報告時，整份拒絕（多餘欄位）或剔除（產出物文字中的回報章節）。
// 2. parseVerdict：把驗收者的輸出解析成「通過」或「缺少的項目清單」。
// 3. formatComment：把結果寫成票上的留言。留言只列缺項，驗收者不得修改產出物。
//
// 驗收者的輸出格式：
//   結果：通過
// 或
//   結果：缺少
//   - 缺項一
//   - 缺項二
//
// 總開關 enforce 只有 skill-map.json 一個來源。false 時驗收只留言與記錄，結束碼一律 0。
// true 時有缺項的結束碼是 3，讓呼叫端知道這個產出物不能算完成。
// 讀不到 issue、gh 失敗等是工具錯誤，不是缺項：寫一筆 error 紀錄，印出原因，結束碼 1。
// 輸入被拒絕的結束碼是 2。這個工具不是 hook，錯誤時不假裝通過。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkCompletion, DEFAULT_REPO, fetchIssueWithGh } from './completion-checks.mjs';
import { appendRecord, baseRecord, defaultLogDir, DEFAULT_MAP_PATH, isEnforced, loadMapChecked, logError, resolveSkillMd } from './lib.mjs';

/** 驗收者只用在這兩個 skill。 */
export const VERIFIED_SKILLS = ['to-spec', 'to-tickets'];

/** 輸入只准有這些欄位。其他欄位（含 report、selfReport）一律拒絕。 */
const ALLOWED_INPUT_KEYS = ['skill', 'skillMdText', 'artifacts', 'source'];

/** 標題含這些詞的章節，視為工人的自我報告。 */
const SELF_REPORT_HEADING = /(自我報告|工人回報|完成回報|回報給主控|self[- ]?report|worker report)/i;

export class RejectedInput extends Error {
  constructor(message) {
    super(message);
    this.name = 'RejectedInput';
  }
}

/**
 * 剔除文字中的自我報告章節（從該標題到下一個同級或更高級標題之前）。
 * @returns {{ text: string, stripped: string[] }} stripped 是被剔除的標題。
 */
export function stripSelfReport(text) {
  const out = [];
  const stripped = [];
  let skipLevel = null;
  for (const line of String(text ?? '').split('\n')) {
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (m) {
      const level = m[1].length;
      if (skipLevel !== null && level <= skipLevel) skipLevel = null;
      if (skipLevel === null && SELF_REPORT_HEADING.test(m[2])) {
        skipLevel = level;
        stripped.push(m[2]);
        continue;
      }
    }
    if (skipLevel === null) out.push(line);
  }
  return { text: out.join('\n'), stripped };
}

function renderArtifact(a) {
  const { text, stripped } = stripSelfReport(a.body);
  const list = (arr) => (arr?.length ? arr.map((n) => `#${n}`).join('、') : '無');
  const rel = [
    `父 issue：${a.parent == null ? '無' : `#${a.parent}`}`,
    `被這些 issue 阻擋（blocked-by）：${list(a.blockedBy)}`,
    `阻擋這些 issue（blocking）：${list(a.blocking)}`,
    `標籤：${a.labels?.length ? a.labels.join('、') : '無'}`,
  ].join('\n');
  return { rendered: `### 產出物 #${a.number}\n${rel}\n\n${text}`, stripped: stripped.map((h) => `#${a.number}：${h}`) };
}

const RULES = {
  'to-spec':
    '檢查規格是否有 SKILL.md 規定的七個固定章節（Problem Statement、Solution、User Stories、Implementation Decisions、Testing Decisions、Out of Scope、Further Notes），章節內容是否符合 SKILL.md 的要求，並帶 ready-for-agent 標籤。',
  'to-tickets':
    '檢查每張票是否是來源 issue 的子 issue，是否帶原生阻擋關係（blocked-by 或 blocking），每張票是否符合 SKILL.md 對票的要求（可獨立實作、有驗收條件）。',
};

/**
 * 組出驗收者的輸入。輸入只有 SKILL.md 與產出物。
 * @param {{ skill: string, skillMdText: string, artifacts: object[], source?: number|null }} input
 * @returns {{ prompt: string, stripped: string[] }} stripped 是被剔除的自我報告章節。
 * 輸入有不認得的欄位、skill 不在清單、缺 SKILL.md 或缺產出物時丟出 RejectedInput。
 */
export function buildVerifierInput(input) {
  if (!input || typeof input !== 'object') throw new RejectedInput('輸入必須是物件');
  const extra = Object.keys(input).filter((k) => !ALLOWED_INPUT_KEYS.includes(k));
  if (extra.length > 0) {
    throw new RejectedInput(`輸入含有不准的欄位：${extra.join('、')}。驗收者只能收到 SKILL.md 與產出物，不能收到工人的自我報告。`);
  }
  if (!VERIFIED_SKILLS.includes(input.skill)) {
    throw new RejectedInput(`驗收者只用在 ${VERIFIED_SKILLS.join('、')}，收到：${input.skill}`);
  }
  if (typeof input.skillMdText !== 'string' || input.skillMdText.trim() === '') throw new RejectedInput('缺少 SKILL.md 全文');
  if (!Array.isArray(input.artifacts) || input.artifacts.length === 0) throw new RejectedInput('缺少產出物');

  const rendered = input.artifacts.map(renderArtifact);
  const prompt = [
    '你是驗收者。你是全新的子代理，沒有做過這份工作，也沒有看過工人的自我報告。',
    `任務：${RULES[input.skill]}`,
    input.source != null ? `來源 issue：#${input.source}` : null,
    '',
    '規則：',
    '- 只依下面的 SKILL.md 與產出物判斷。不要找工人的回報。',
    '- 只讀，不修改任何產出物，不建立、不關閉、不編輯 issue。發現缺項時只列出，不修。',
    '- 輸出的第一行必須是「結果：通過」或「結果：缺少」。',
    '- 結果是缺少時，接著每行寫一個缺項，以「- 」開頭，並寫明是哪一個 issue 與缺什麼。',
    '',
    `## SKILL.md（${input.skill}）`,
    '',
    input.skillMdText,
    '',
    '## 產出物',
    '',
    ...rendered.map((r) => r.rendered),
  ]
    .filter((l) => l !== null)
    .join('\n');
  return { prompt, stripped: rendered.flatMap((r) => r.stripped) };
}

/**
 * 解析驗收者的輸出。
 * @returns {{ ok: boolean, missing: string[] }}
 * 格式不合、說通過卻列缺項、說缺少卻沒列缺項時丟出 Error，不把看不懂的輸出當成通過。
 */
export function parseVerdict(text) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const first = lines.find((l) => /^結果\s*[:：]/.test(l));
  if (!first) throw new Error('驗收者的輸出沒有「結果：」那一行');
  const verdict = first.replace(/^結果\s*[:：]\s*/, '').trim();
  const missing = lines.filter((l) => /^[-*]\s+/.test(l)).map((l) => l.replace(/^[-*]\s+/, ''));
  if (verdict === '通過') {
    if (missing.length > 0) throw new Error('驗收者說通過，卻列出缺項');
    return { ok: true, missing: [] };
  }
  if (verdict === '缺少') {
    if (missing.length === 0) throw new Error('驗收者說缺少，卻沒列出缺項');
    return { ok: false, missing };
  }
  throw new Error(`看不懂的結果：${verdict}`);
}

/** 票上留言的文字。只列結果與缺項。 */
export function formatComment({ skill, ok, missing }) {
  const head = `驗收結果（${skill}，由全新的驗收者檢查 SKILL.md 與產出物）：${ok ? '通過' : '缺少'}`;
  if (ok) return head;
  return [head, '', '缺少的項目：', ...missing.map((m) => `- ${m}`), '', '驗收者不修改產出物。請原工人或主控補齊後重新驗收。'].join('\n');
}

/** 結束碼：缺項且 enforce 是 true 時 3，其他 0。enforce 只有 skill-map.json 一個來源。 */
export function exitCodeFor({ ok }, map) {
  return !ok && isEnforced(map) ? 3 : 0;
}

/**
 * 依對照表（skill-map.json，SKILL.md 位置的唯一來源）找 SKILL.md 全文。
 * 對照表讀不到、查不到該 skill、或找不到檔案時丟出 Error。
 */
export function readSkillMd(skill, { mapPath = DEFAULT_MAP_PATH, home = os.homedir() } = {}) {
  const { map, error } = loadMapChecked(mapPath);
  if (!map) throw new Error(error);
  const entry = map.skills.find((e) => e.name === skill);
  if (!entry) throw new Error(`對照表沒有 ${skill}`);
  const found = resolveSkillMd(entry.skillMd, home);
  if (found.length === 0) throw new Error(`找不到 ${skill} 的 SKILL.md（樣式 ${entry.skillMd}）`);
  return fs.readFileSync(found[found.length - 1], 'utf8');
}

/** 正式用的留言函式，透過 gh CLI。 */
export function postCommentWithGh(repo, number, body) {
  const r = spawnSync('gh', ['issue', 'comment', String(number), '-R', repo, '--body-file', '-'], { input: body, encoding: 'utf8', timeout: 20000 });
  if (r.error || r.status !== 0) throw new Error(`留言失敗：${r.error?.message ?? r.stderr}`);
}

/**
 * 準備驗收：讀 SKILL.md 與產出物，組出輸入，並附上機械檢查結果。
 * 機械檢查沿用完成檢查表（completion-checks.mjs），它的輸入只有產出物編號，不含工人的報告。
 */
export async function prepareVerification({ skill, issues, source = null, repo = DEFAULT_REPO, fetchIssue = fetchIssueWithGh, skillMdText, mapPath = DEFAULT_MAP_PATH }) {
  const text = skillMdText ?? readSkillMd(skill, { mapPath });
  const artifacts = [];
  for (const n of issues) {
    const issue = await fetchIssue(repo, n);
    if (!issue) throw new Error(`讀不到 issue #${n}`);
    artifacts.push(issue);
  }
  const built = buildVerifierInput({ skill, skillMdText: text, artifacts, source });
  const mechanical = await checkCompletion({ skill, report: `產出物：${issues.map((n) => `#${n}`).join(' ')}`, source, repo, fetchIssue });
  return { ...built, mechanical: mechanical.missing };
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) continue;
    const key = rest[i].slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) opts[key] = true;
    else {
      opts[key] = next;
      i++;
    }
  }
  return { cmd, opts };
}

const numList = (s) => String(s).split(',').map((x) => Number(x.trim().replace(/^#/, ''))).filter(Number.isInteger);

/**
 * 命令列入口。
 * prompt：verifier.mjs prompt --skill to-spec|to-tickets --issues 1,2 [--source N]，把驗收者的提示印到標準輸出。
 * comment：verifier.mjs comment --skill X --issue N [--verdict-file 檔案]，把驗收者的輸出寫成票上的留言。沒給檔案時讀標準輸入。
 */
export async function main(argv, env = process.env, deps = {}) {
  const { cmd, opts } = parseArgs(argv);
  const mapPath = env.SKILL_FLOW_MAP || DEFAULT_MAP_PATH;
  const fetchIssue = deps.fetchIssue ?? fetchIssueWithGh;
  const repo = opts.repo || env.SKILL_FLOW_REPO || DEFAULT_REPO;
  const skill = opts.skill;
  const source = opts.source ? Number(opts.source) : null;
  try {
    if (cmd === 'prompt') {
      const r = await prepareVerification({ skill, issues: numList(opts.issues ?? ''), source, repo, fetchIssue, mapPath });
      const note = r.mechanical.length > 0 ? `\n\n## 機械檢查（由程式從產出物算出，供參考）\n${r.mechanical.map((m) => `- ${m}`).join('\n')}` : '';
      process.stdout.write(`${r.prompt}${note}\n`);
      if (r.stripped.length > 0) process.stderr.write(`已剔除自我報告章節：${r.stripped.join('、')}\n`);
      return 0;
    }
    if (cmd === 'comment') {
      if (!VERIFIED_SKILLS.includes(skill)) throw new RejectedInput(`驗收者只用在 ${VERIFIED_SKILLS.join('、')}，收到：${skill}`);
      const text = opts['verdict-file'] ? fs.readFileSync(opts['verdict-file'], 'utf8') : fs.readFileSync(0, 'utf8');
      const verdict = parseVerdict(text);
      const body = formatComment({ skill, ...verdict });
      if (opts['dry-run']) process.stdout.write(`${body}\n`);
      else (deps.postComment ?? postCommentWithGh)(repo, Number(opts.issue), body);
      const map = loadMapChecked(mapPath).map;
      appendRecord(path.join(defaultLogDir(env), 'verifier.jsonl'), {
        ...baseRecord('verdict', null),
        skill,
        issue: Number(opts.issue),
        ok: verdict.ok,
        missing: verdict.missing,
        enforce: isEnforced(map),
      });
      return exitCodeFor(verdict, map);
    }
    process.stderr.write('用法：verifier.mjs prompt|comment ...\n');
    return 1;
  } catch (err) {
    logError(env, 'verifier', null, err);
    process.stderr.write(`驗收工具錯誤：${err?.message ?? err}\n`);
    return err instanceof RejectedInput ? 2 : 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
