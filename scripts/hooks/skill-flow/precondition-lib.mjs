// 派工前置檢查（#574）。規格是 #298。
// 調研、原型與規格的派工，必須掛在流程的前一步底下：
//   research、deep-research、prototype：票必須是地圖或規格，或上層票是地圖或規格。
//   to-spec：票或上層票必須是地圖，或票有「定案」階段標記的留言。
// 「是地圖」「是規格」的判斷用 completion-checks.mjs 的 isMapIssue 與 isSpecIssue，與完成檢查表同一處。
// 沒有票號時不呼叫 GitHub。只有派工單含上列 skill 時才查，其他派工不受影響。
// 查不到（沒有網路、gh 出錯、逾時、輸出不是預期的 JSON）一律放行，由呼叫端留紀錄。
import { spawnSync } from 'node:child_process';
import { classifyComment } from './checkpoint-lib.mjs';
import { DEFAULT_REPO, isMapIssue, isSpecIssue } from './completion-checks.mjs';

/** gh 逾時（毫秒）。必須小於 hook 的 10 秒上限，逾時時才有機會留紀錄。 */
export const PRECONDITION_TIMEOUT_MS = 6000;
export const FOUNDATION_SKILLS = ['research', 'deep-research', 'prototype'];
export const SPEC_STEP_SKILLS = ['to-spec'];
export const PRECONDITION_SKILLS = [...FOUNDATION_SKILLS, ...SPEC_STEP_SKILLS];

const QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){
number body labels(first:50){nodes{name}} comments(last:100){nodes{body}}
parent{number body labels(first:50){nodes{name}} parent{number body labels(first:50){nodes{name}}}}}}}`;

/**
 * 正式用的函式：用一次 gh 查票、上層票與票的最近 100 則留言。
 * 回傳 { number, body, labels, comments, parent: { number, body, labels } | null }，查不到回傳 null。
 * 逾時取環境變數 SKILL_FLOW_PRECONDITION_TIMEOUT_MS，沒設用 PRECONDITION_TIMEOUT_MS。
 */
export function fetchTicketWithGh(repo, number, env = process.env) {
  try {
    const [owner, name] = repo.split('/');
    const timeout = Number(env.SKILL_FLOW_PRECONDITION_TIMEOUT_MS) > 0 ? Number(env.SKILL_FLOW_PRECONDITION_TIMEOUT_MS) : PRECONDITION_TIMEOUT_MS;
    const r = spawnSync(
      'gh',
      ['api', 'graphql', '-H', 'GraphQL-Features: sub_issues', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `n=${number}`],
      { encoding: 'utf8', timeout, killSignal: 'SIGKILL', env },
    );
    if (r.error || r.status !== 0) return null;
    const i = JSON.parse(r.stdout).data.repository.issue;
    if (!i) return null;
    const shape = (x) => ({ number: x.number, body: x.body ?? '', labels: x.labels.nodes.map((l) => l.name) });
    return { ...shape(i), comments: i.comments.nodes.map((c) => c.body ?? ''), parent: i.parent ? { ...shape(i.parent), parent: i.parent.parent ? shape(i.parent.parent) : null } : null };
  } catch {
    return null;
  }
}

const labelsText = (t) => (t.labels.length > 0 ? t.labels.join('、') : '沒有標籤');

function describe(t) {
  const parent = t.parent ? `上層票 #${t.parent.number}（${labelsText(t.parent)}）` : '沒有上層票';
  return `查到：票 #${t.number}（${labelsText(t)}），${parent}。`;
}

const hasDecisionComment = (t, map) =>
  t.comments.some((c) => {
    const k = classifyComment(String(c).trimStart(), map?.checkpoints?.comment);
    return k.kind === 'stage' && k.stage.name === '定案';
  });

/**
 * 判斷一次派工的前置條件。回傳 null（不適用），或：
 *   { status: 'ok' | 'unknown' | 'block', reason, skill, lines? }
 * block 的 lines 是擋下訊息的說明行。fetchTicket 沒給時視為查不到。
 */
export function checkPreconditions(parsed, map, { fetchTicket, repo = DEFAULT_REPO } = {}) {
  if (!parsed || parsed.none) return null;
  const foundation = parsed.skills.find((s) => FOUNDATION_SKILLS.includes(s));
  const specStep = parsed.skills.find((s) => SPEC_STEP_SKILLS.includes(s));
  if (!foundation && !specStep) return null;

  const skill = foundation ?? specStep;
  if (parsed.ticket === null) {
    return {
      status: 'block',
      reason: 'precondition-no-ticket',
      skill,
      lines: [
        `派工被擋下：skill「${skill}」的派工必須有票號，而且票必須掛在地圖或規格底下。`,
        '新的範圍先用 `wayfinder` 立地圖，再把這項工作開成地圖的子票。',
        '已有地圖或規格時，在指令加一行「票號：#<n>」。',
        '使用者能用 `[skip-flow]` 放行這一次。',
      ],
    };
  }

  let ticket = null;
  try {
    ticket = typeof fetchTicket === 'function' ? fetchTicket(repo, parsed.ticket) : null;
  } catch {
    ticket = null;
  }
  if (!ticket) return { status: 'unknown', reason: 'precondition-unknown', skill };

  if (foundation) {
    const chain = [ticket, ticket.parent, ticket.parent?.parent].filter(Boolean);
    const ok = chain.some((t) => isMapIssue(t) || isSpecIssue(t));
    if (!ok) {
      return {
        status: 'block',
        reason: 'precondition-not-under-map-or-spec',
        skill: foundation,
        lines: [
          `派工被擋下：skill「${foundation}」的票 #${ticket.number} 沒有掛在地圖或規格底下。`,
          describe(ticket),
          '缺少的關係：票是地圖或規格，或上層票是地圖或規格。',
          '新的範圍先用 `wayfinder` 立地圖，再把這項工作開成地圖的子票。使用者能用 `[skip-flow]` 放行這一次。',
        ],
      };
    }
  }
  if (specStep) {
    const ok = [ticket, ticket.parent, ticket.parent?.parent].some((t) => t && isMapIssue(t)) || hasDecisionComment(ticket, map);
    if (!ok) {
      return {
        status: 'block',
        reason: 'precondition-spec-not-decided',
        skill: specStep,
        lines: [
          `派工被擋下：skill「${specStep}」的票 #${ticket.number} 還沒有定案。`,
          describe(ticket),
          '缺少的關係：票或上層票是地圖，或票有以「【定案】」開頭的留言。',
          '先用 `grilling` 或 `grill-with-docs` 定案，並把結論寫成「【定案】」留言。使用者能用 `[skip-flow]` 放行這一次。',
        ],
      };
    }
  }
  return { status: 'ok', reason: 'precondition-ok', skill };
}
