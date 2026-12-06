// 寫工作對話標記（#303）。三種用法，永遠結束碼 0：
//   一、SubagentStart hook：從標準輸入的事件取 agent_id，寫 agent 標記。
//   二、node mark-worker.mjs --session <session_id>：主控替一個獨立對話寫標記。
//   三、node mark-worker.mjs --root <工作目錄>：主控替一個 worktree 內的所有對話寫標記。
// 標記放在 <根目錄>/.claude/skill-flow-loads/roles/，不納入版本控制。--root 不給路徑時用 SKILL_FLOW_ROOT 或目前目錄。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { markWorker } from './artifact-gate-lib.mjs';
import { bindAssignment, findAssignment } from './dispatch-rules.mjs';
import { appendRecord, baseRecord, defaultLogDir, loadMapChecked, logError, readStdinJson } from './lib.mjs';
import { buildDelivery, recordDelivery } from './skill-deliver.mjs';

const HOOK = 'mark-worker';

/**
 * 把指派的 SKILL.md 全文注入工人（#319）。不受 enforce 控制，因為不擋下任何操作。
 * 出錯一律只記錄，不輸出任何內容，工人照派工指令自己讀。
 */
function deliverSkills(env, event, out) {
  try {
    const logDir = defaultLogDir(env);
    const a = findAssignment(logDir, { agentId: event.agent_id });
    if (!a || !a.skills || a.skills.length === 0) return;
    const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
    if (!map) {
      logError(env, 'skill-deliver', event, error);
      return;
    }
    const { context, results } = buildDelivery({ skills: a.skills, map, home: env.SKILL_FLOW_HOME || undefined, root: env.SKILL_FLOW_ROOT || undefined });
    recordDelivery(logDir, event, results);
    if (context) out.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: context } })}\n`);
  } catch (e) {
    logError(env, 'skill-deliver', event, e);
  }
}

export async function main(env = process.env, argv = process.argv.slice(2), out = process.stdout) {
  let event = null;
  try {
    const flag = (name) => {
      const i = argv.indexOf(name);
      return i === -1 ? undefined : argv[i + 1] || '';
    };
    const session = flag('--session');
    const root = flag('--root');
    if (argv.includes('--root')) {
      const base = path.resolve(root || env.SKILL_FLOW_ROOT || process.cwd());
      const file = markWorker(path.join(base, '.claude', 'skill-flow-loads'), { source: 'root' });
      process.stdout.write(`${file}\n`);
      return 0;
    }
    if (session) {
      process.stdout.write(`${markWorker(defaultLogDir(env), { sessionId: session, source: 'session' })}\n`);
      return 0;
    }
    const input = await readStdinJson();
    event = input.event;
    if (!event || !event.agent_id) {
      logError(env, HOOK, event, input.error ?? '事件沒有 agent_id，未寫標記');
      return 0;
    }
    markWorker(defaultLogDir(env), {
      agentId: event.agent_id,
      sessionId: event.session_id,
      agentType: event.agent_type,
      source: 'subagent-start',
    });
    // 把這個工人綁到派工時寫下的指派（#305）。綁不到不是錯誤。
    bindAssignment(defaultLogDir(env), { agentId: event.agent_id, sessionId: event.session_id, agentType: event.agent_type });
    // 記 SubagentStart 事件有哪些欄位（只記欄位名稱，不記內容），用來判斷能不能依欄位比對派工（#330）。
    appendRecord(path.join(defaultLogDir(env), 'subagent-starts.jsonl'), baseRecord('subagent-start', event));
    deliverSkills(env, event, out);
  } catch (e) {
    logError(env, HOOK, event, e);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
