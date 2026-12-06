// PreToolUse hook（matcher: Bash）：commit 前比對受保護檔案與 skill 載入紀錄（#310）。
// 掛在 .claude/settings.json，跟著 repo 走，不需要每個人手動安裝，也不改 git 設定。
// 只處理 `git commit` 指令。其他 Bash 指令直接放行。
// 輸出：JSON 到標準輸出，結束碼一律 0。
//   - 要擋：permissionDecision 是 deny。
//   - 放行：updatedInput 把 trailer 寫進 commit，不帶 permissionDecision，一般權限流程照舊。
// 出錯、逾時、讀不到資料時一律放行並在 errors.jsonl 留一筆紀錄，不改寫指令。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendRecord,
  baseRecord,
  decisionLogPath,
  defaultLogDir,
  hasLoaded,
  isEnforced,
  loadMapChecked,
  logError,
  readStdinJson,
} from './lib.mjs';
import { sharedLogDirs } from './dispatch-rules.mjs';
import { consumeSkipFlow } from './skip-flow.mjs';
import { blockMessage, buildTrailers, commitsAll, decideCommit, hasAddAndCommit, injectTrailers, isGitCommit, SPLIT_MESSAGE } from './protected-files.mjs';

const GIT_TIMEOUT_MS = 5000;

function gitFiles(cwd, args) {
  const out = execFileSync('git', args, { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
  return out.split('\0').filter(Boolean);
}

/** 合併中的被合併分支：MERGE_HEAD 每一行一個 commit。不在合併中時回傳空陣列。 */
function mergeHeads(cwd) {
  const file = execFileSync('git', ['rev-parse', '--git-path', 'MERGE_HEAD'], { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const abs = path.resolve(cwd, file);
  if (!fs.existsSync(abs)) return [];
  return fs.readFileSync(abs, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
}

/**
 * 這次 commit 會包含的檔案：已暫存的，加上 -a 時未暫存的已追蹤檔案。
 * 合併中只算和每一個 MERGE_HEAD 都不同的檔案（#738）：和某個被合併分支相同的檔案，是對方已經有的改動。
 * 帶 -a 時，暫存區或工作目錄任一個和該被合併分支不同，就算不同。
 */
export function changedFiles(cwd, command) {
  const all = commitsAll(command);
  const files = new Set(gitFiles(cwd, ['diff', '--cached', '--name-only', '-z']));
  if (all) for (const f of gitFiles(cwd, ['diff', '--name-only', '-z'])) files.add(f);
  const heads = mergeHeads(cwd);
  if (heads.length === 0) return [...files];
  // 每個被合併分支只跑一次 git diff，避免暫存區檔案多時逾時
  let result = [...files];
  for (const h of heads) {
    const differs = new Set(gitFiles(cwd, ['diff', '--cached', '--name-only', '-z', h]));
    if (all) for (const f of gitFiles(cwd, ['diff', '--name-only', '-z', h])) differs.add(f);
    result = result.filter((f) => differs.has(f));
  }
  return result;
}

export async function main(env = process.env, out = process.stdout) {
  let event = null;
  try {
    const input = await readStdinJson();
    event = input.event;
    if (!event) {
      logError(env, 'protected-gate', null, input.error);
      return 0;
    }
    const command = event.tool_input?.command;
    if (event.tool_name !== 'Bash' || !isGitCommit(command)) return 0;
    const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
    if (!map) {
      logError(env, 'protected-gate', event, error);
      return 0;
    }
    const cwd = event.cwd || process.cwd();
    const logDir = defaultLogDir(env);
    const emitOut = (fields) => out.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } })}\n`);
    // 同一個指令有 git add 與 git commit：擋下，要求分成兩個指令（#732）。enforce 不是 true 時只記錄。
    if (hasAddAndCommit(command)) {
      const level = isEnforced(map) ? 'block' : 'warn';
      appendRecord(decisionLogPath(logDir, event.session_id), { ...baseRecord('commit-gate', event), action: level, reason: 'add-and-commit-in-one-command', files: [] });
      const skipped = consumeSkipFlow(logDir, event, 'protected-gate', { reason: 'add-and-commit-in-one-command' });
      if (level === 'block' && !skipped) {
        emitOut({ permissionDecision: 'deny', permissionDecisionReason: SPLIT_MESSAGE });
        return 0;
      }
    }
    const files = changedFiles(cwd, command);
    // 載入紀錄可能寫在主目錄或別的 worktree（#732），讀共用的每個紀錄夾，只取同一個 session_id 的紀錄。
    const dirs = sharedLogDirs(logDir);
    const loadedSkills = map.skills.map((s) => s.name).filter((n) => dirs.some((d) => hasLoaded(d, event.session_id, n)));
    const result = decideCommit({ files, map, loaded: new Set(loadedSkills), enforce: isEnforced(map) });

    if (result.action !== 'allow') {
      appendRecord(decisionLogPath(logDir, event.session_id), {
        ...baseRecord('commit-gate', event),
        action: result.action,
        files: result.missing.map((m) => ({ file: m.file, class: m.name, owner: m.owner })),
      });
    }
    // 使用者寫了 [skip-flow]：放行這一次 commit，Skill-Flow-Pass 的原因寫 skip-flow（#312）
    const skipped = result.action !== 'allow' && consumeSkipFlow(logDir, event, 'protected-gate', { files: result.missing.map((m) => m.file) });
    const emit = (fields) => out.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } })}\n`);
    if (result.action === 'block' && !skipped) {
      emit({ permissionDecision: 'deny', permissionDecisionReason: blockMessage(result.missing) });
      return 0;
    }
    const trailers = buildTrailers({ loadedSkills, passed: result.action === 'allow' ? [] : result.missing.map((m) => ({ ...m, reason: skipped ? 'skip-flow' : 'enforce-off' })) });
    const update = { updatedInput: { ...event.tool_input, command: injectTrailers(command, trailers) } };
    if (result.action === 'warn' && !skipped) {
      update.additionalContext = `警告：受保護檔案有變動，但負責的 skill 沒載入（${result.missing.map((m) => `${m.file} 需要 ${m.owner}`).join('；')}）。總開關 enforce 是 false，只記錄，不擋下。`;
    }
    emit(update);
  } catch (e) {
    logError(env, 'protected-gate', event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
