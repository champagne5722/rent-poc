// PreToolUse hook（matcher: Bash）：commit 前比對受保護檔案與 skill 載入紀錄（#310）。
// 掛在 .claude/settings.json，跟著 repo 走，不需要每個人手動安裝，也不改 git 設定。
// 只處理 git commit 指令。其他 Bash 指令直接放行。
// 每個 commit 查它真正提交的資料夾（#1304）：指令裡先 cd 到工作樹，或用 git 的 -C 旗標指定路徑，都算進去；
// 載入紀錄算發出指令的那個主對話或子代理；trailer 寫進各自的那個 commit。路徑認不出來時擋下，要求寫完整路徑。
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
  isEnforced,
  loadMapChecked,
  logError,
  readStdinJson,
} from './lib.mjs';
import { readLoads } from './artifact-gate-lib.mjs';
import { parseCommitCommand, spliceTrailers } from './commit-ops.mjs';
import { consumeSkipFlow } from './skip-flow.mjs';
import { blockMessage, buildTrailers, decideCommit, SPLIT_MESSAGE } from './protected-files.mjs';

const GIT_TIMEOUT_MS = 5000;

function gitFiles(cwd, args) {
  const out = execFileSync('git', args, { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
  return out.split('\0').filter(Boolean);
}

/** 這個資料夾是不是在 git 工作樹裡。 */
function isGitRepo(dir) {
  try {
    return gitFiles(dir, ['rev-parse', '--is-inside-work-tree'])[0]?.trim() === 'true';
  } catch {
    return false;
  }
}

/** 合併中的被合併分支：MERGE_HEAD 每一行一個 commit。不在合併中時回傳空陣列。 */
function mergeHeads(cwd) {
  const file = execFileSync('git', ['rev-parse', '--git-path', 'MERGE_HEAD'], { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const abs = path.resolve(cwd, file);
  if (!fs.existsSync(abs)) return [];
  return fs.readFileSync(abs, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
}

/**
 * 這次 commit 會包含的檔案：已暫存的，加上 -a（第二個參數是 true）時未暫存的已追蹤檔案。cwd 是這個 commit 真正提交的資料夾。
 * 合併中只算和每一個 MERGE_HEAD 都不同的檔案（#738）：和某個被合併分支相同的檔案，是對方已經有的改動。
 * 帶 -a 時，暫存區或工作目錄任一個和該被合併分支不同，就算不同。
 */
export function changedFiles(cwd, includeUnstaged) {
  const all = includeUnstaged === true;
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

const COPY = ['可以照抄的寫法（單獨一個指令，不接在括號、迴圈、條件、背景、`bash -c` 裡）：', '  git -C <完整路徑> commit …', '或在同一個指令裡（子代理的每個指令都從主資料夾開始，不能分成兩個指令）：', '  cd <完整路徑> && git commit …', '確實不能改時，由使用者在指令中寫 [skip-flow]（CI 仍會查受保護檔案）。'];
const WHY = {
  cd: '前面的 `cd`、`pushd`、`popd` 寫在括號、命令替換、管線、背景、條件、迴圈裡，或用 `||` 串接，或目標算不出來（變數、命令替換、`cd -`、引號外的萬用字元 `*`、`?`、`[`、`{`、`~名稱`）；程式不去算它會不會影響，所以不認',
  'dash-c': '`git -C` 的路徑不是完整路徑，或算不出來（變數、命令替換、引號外的萬用字元 `*`、`?`、`[`、`{`、`~名稱`）。`-C` 的路徑必須是完整路徑，或同一個指令前面用字面值指定過的變數（`$W`、`${W}`）',
  option: '指令用了 `--git-dir`、`--work-tree`、`GIT_DIR` 或 `GIT_WORK_TREE`。請改用 `git -C <完整路徑> commit`，一律擋下',
  notrepo: '算出來的資料夾和事件的目錄不同，而且不是 git repo（也不在 repo 裡），無法查要提交的檔案。請確認路徑是 repo 或工作樹的完整路徑。要在新資料夾提交時，先用一個指令建立 repo（`git init`），下一個指令再提交',
  missing: '算出來的資料夾不存在，或不是資料夾（同一個指令才建立的資料夾也算）。請先建好資料夾，再用另一個指令提交',
  nested: 'commit 寫在括號、命令替換、反引號、迴圈、條件、函式、大括號群組或背景執行裡，程式不去算那裡的資料夾',
};
/** 路徑認不出來的擋下訊息。 */
const pathUnknownMessage = (why) => ['commit 被擋下：程式認不出這個 git commit 在哪個資料夾執行，無法確認要提交的檔案有沒有受保護檔案。', `原因：${WHY[why] ?? WHY.option}。`, ...COPY].join('\n');
/** 擋下訊息的第一句，拿掉「commit 被擋下：」，警告用。 */
const firstLine = (e) => e.message.split('\n')[0].replace(/^commit 被擋下：/, '');
const WRAPPED_MESSAGE = ['commit 被擋下：`git … commit` 寫在 `bash -c`、`sh -c`、`eval`、`xargs`、命令替換、餵給 shell 的 heredoc 或 here-string 等包裝裡，程式看不出它在哪個資料夾提交，也無法把紀錄寫進這個 commit。', '如果只是搜尋文字（例如 `xargs grep "git commit"`），拿掉 `xargs` 或 `timeout` 這類包裝，直接執行 `grep`。', ...COPY].join('\n');
const UNPARSABLE_MESSAGE = ['commit 被擋下：指令裡有沒配對的引號，程式看不懂這個指令，也無法排除裡面有受保護檔案的 commit。', '請修正引號，或把指令拆成單純的 git commit。', ...COPY.slice(1)].join('\n');
const UNRECOGNIZED_MESSAGE = ['commit 被擋下：指令裡有一段 `git commit`，但程式認不出它的寫法，無法確認資料夾與受保護檔案。', ...COPY].join('\n');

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
    if (event.tool_name !== 'Bash' || typeof command !== 'string') return 0;
    const cwd = event.cwd || process.cwd();
    const parsed = parseCommitCommand(command, { cwd });
    const commits = parsed.ops.filter((o) => o.kind === 'commit');
    if (commits.length === 0 && !parsed.wrapped && !parsed.unparsable && !parsed.unrecognized) return 0;
    const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
    if (!map) {
      logError(env, 'protected-gate', event, error);
      return 0;
    }
    const logDir = defaultLogDir(env);
    const level = isEnforced(map) ? 'block' : 'warn';
    const emitOut = (fields) => out.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } })}\n`);
    // 同一個指令有 git add 與 git commit：擋下，要求分成兩個指令（#732）。enforce 不是 true 時只記錄。
    if (commits.length > 0 && parsed.ops.some((o) => o.kind === 'add')) {
      appendRecord(decisionLogPath(logDir, event.session_id), { ...baseRecord('commit-gate', event), action: level, reason: 'add-and-commit-in-one-command', files: [] });
      const skipped = consumeSkipFlow(logDir, event, 'protected-gate', { reason: 'add-and-commit-in-one-command' });
      if (level === 'block' && !skipped) {
        emitOut({ permissionDecision: 'deny', permissionDecisionReason: SPLIT_MESSAGE });
        return 0;
      }
    }
    // 載入算發出指令的那一個：子代理只算自己的，不借主對話的，主對話也不算子代理的（#1304）。
    // 紀錄可能寫在主目錄或別的 worktree（#732），readLoads 讀共用的每個紀錄夾，只取同一個 session_id 與 agent_id 的紀錄。
    const loadedNames = new Set(readLoads(logDir, event).records.map((r) => r.skill));
    const loadedSkills = map.skills.map((s) => s.name).filter((n) => loadedNames.has(n));
    const loaded = new Set(loadedSkills);
    // 每個 commit 各查自己提交的資料夾。看不懂的指令、包裝類、路徑認不出來的 commit 沒有檔案可查，直接記成問題。
    const entries = [];
    if (parsed.unparsable) entries.push({ problem: 'commit-unparsable', message: UNPARSABLE_MESSAGE });
    if (parsed.wrapped) entries.push({ problem: 'commit-wrapped', message: WRAPPED_MESSAGE });
    if (parsed.unrecognized) entries.push({ problem: 'commit-unrecognized', message: UNRECOGNIZED_MESSAGE });
    for (const op of commits) {
      if (op.problem) {
        entries.push({ op, problem: op.problem === 'nested' ? 'commit-nested' : 'commit-path-unknown', message: pathUnknownMessage(op.problem) });
        continue;
      }
      // 算出來的資料夾和事件的目錄不同，而且不是 git repo：擋下，不走「讀不到就放行」。事件的目錄本身不是 repo 時維持原本的行為
      if (path.resolve(op.dir) !== path.resolve(cwd) && !isGitRepo(op.dir)) {
        entries.push({ op, problem: 'commit-path-unknown', message: pathUnknownMessage('notrepo') });
        continue;
      }
      let files;
      try {
        files = changedFiles(op.dir, op.all);
      } catch (e) {
        // 這個 commit 的資料夾讀不到 git 資料（不是 repo、逾時）：放行、不改寫這個 commit，留錯誤紀錄。其他 commit 照常判斷
        logError(env, 'protected-gate', event, e);
        entries.push({ op, errored: true });
        continue;
      }
      const result = decideCommit({ files, map, loaded, enforce: level === 'block' });
      entries.push({ op, result, where: op.dir !== cwd ? op.dir : null });
    }
    const flagged = entries.filter((e) => !e.errored && (e.problem || e.result.action !== 'allow'));
    for (const e of flagged) {
      appendRecord(decisionLogPath(logDir, event.session_id), {
        ...baseRecord('commit-gate', event),
        action: e.problem ? level : e.result.action,
        ...(e.problem ? { reason: e.problem } : {}),
        files: e.problem ? [] : e.result.missing.map((m) => ({ file: m.file, class: m.name, owner: m.owner })),
      });
    }
    // 使用者寫了 [skip-flow]：放行這一次指令，Skill-Flow-Pass 的原因寫 skip-flow（#312）。一個指令算一次操作。
    const blocking = flagged.filter((e) => (e.problem ? level === 'block' : e.result.action === 'block'));
    const skipped = flagged.length > 0 && consumeSkipFlow(logDir, event, 'protected-gate', { files: flagged.flatMap((e) => (e.problem ? [] : e.result.missing.map((m) => m.file))) });
    if (blocking.length > 0 && !skipped) {
      const missing = blocking.filter((e) => !e.problem).flatMap((e) => e.result.missing.map((m) => ({ ...m, where: e.where })));
      const problems = [...new Set(blocking.filter((e) => e.problem).map((e) => e.message))];
      emitOut({ permissionDecision: 'deny', permissionDecisionReason: [missing.length > 0 ? blockMessage(missing) : null, ...problems].filter(Boolean).join('\n\n') });
      return 0;
    }
    // 看不懂的指令與包裝類沒有 commit 可以插入 trailer：只有警告或已放行時，原樣放行
    if (commits.length === 0) {
      if (flagged.length > 0 && !skipped) emitOut({ additionalContext: `警告：${flagged.map(firstLine).join('；')}總開關 enforce 是 false，只記錄，不擋下。` });
      return 0;
    }
    const injections = entries
      .filter((e) => e.op && !e.errored)
      .map((e) => {
        const passed = e.problem || e.result.action === 'allow' ? [] : e.result.missing.map((m) => ({ ...m, reason: skipped ? 'skip-flow' : 'enforce-off' }));
        return { insertAt: e.op.insertAt, trailers: buildTrailers({ loadedSkills, passed }) };
      });
    if (injections.length === 0) return 0;
    const update = { updatedInput: { ...event.tool_input, command: spliceTrailers(parsed.source, injections) } };
    const warnings = flagged.filter(() => !skipped);
    if (warnings.length > 0) {
      update.additionalContext = warnings
        .map((e) => (e.problem ? `警告：${firstLine(e)}總開關 enforce 是 false，只記錄，不擋下。` : `警告：受保護檔案有變動，但負責的 skill 沒載入（${e.result.missing.map((m) => `${m.file} 需要 ${m.owner}`).join('；')}）。總開關 enforce 是 false，只記錄，不擋下。`))
        .join('\n');
    }
    emitOut(update);
  } catch (e) {
    logError(env, 'protected-gate', event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
