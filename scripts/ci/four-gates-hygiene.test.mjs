// 四關接入、CI 腳本測試接線、指定 18 份現役檔殘留掃描與交件證據一致性測試（#1701）：
// 守住必讀知識檔存在、核心目錄受大改動保護、行程金鑰防護鏈路不斷線、gates.yml 自動執行 test:scripts、
// 下方 ACTIVE_FILES 清單之 18 份現役檔與 docs/agents/error-log.md 檔頭（前 35 行，排除下方歷史表格列）
// 無已退役流程殘留與失效攔截宣稱（plan.test.mjs 第 392 行斷言保留的 plan.mjs/ci-deploy.yml 舊文字為已知例外），
// 並攔截三類常見送審證據不實（執行中 CI 誤標已驗證、宣稱零殘留但 ACTIVE_FILES 仍有殘留、抽查紀錄借用不在範圍內的他案）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

const RETIRED_RE = /scripts\/hooks\/skill-flow|CLAUDE_CODE_REMOTE|pm-gate\.yml|pm-handoff-gate|skills:check|skills:approve|skill-flow-tests|S2-11|檢查點閘門擋下|合併閘門另外查|合併閘門擋下|合併閘門要求|閘門擋下一般合併|程式記下報告的摘要值|少一列，留言被擋下|程式看到.{0,4}就放行|load-recorder\.mjs|skill-flow 的 README|完成檢查（skill-flow）|pm-agent-playbook\/blob\/main\/AGENTS\.md|\[skip-flow\]|再執行第 6 步|no-new-error-declared|merge-env-gh-missing|merge-env-cwd-missing|merge-form-unparsable|merge-form-selector|github-unavailable|review-stale-uncomparable|閘門只解析一次|只略過 verify 那個陳述|完成檢查不記成通過|成功的事件不記|記成失敗|檢查在 S2-10|審查檢查（S2-10）仍要求|命中就擋下|只有連線失敗、逾時與時間總額用完才放行/;
// 現役設定、腳本與操作文件清單（docs/agents/error-log.md 下方歷史表格列為明確例外，僅留作歷史追溯）
const ACTIVE_FILES = [
  'package.json',
  '.claude/settings.json',
  '.claude/agents/decision-auditor.md',
  '.claude/skill-approvals.json',
  '.github/workflows/gates.yml',
  'AGENTS.md',
  'scripts/hooks/guard-heavy.mjs',
  'scripts/hooks/guard-process-list.mjs',
  'scripts/hooks/process-list-1646.test.mjs',
  'docs/agents/ui.md',
  'docs/agents/implementing.md',
  'docs/agents/practices.md',
  'docs/agents/pr-review.md',
  'docs/agents/pm-dashboard.md',
  'docs/agents/environment.md',
  'docs/agents/workflow.md',
  'docs/agents/third-party-skills.md',
  'docs/agents/feature-list.json',
];

function findRetiredRefs(repoRoot = REPO) {
  const hits = [];
  for (const rel of ACTIVE_FILES) {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full)) {
      hits.push(`${rel}:MISSING`);
      continue;
    }
    const lines = fs.readFileSync(full, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      if (RETIRED_RE.test(line)) hits.push(`${rel}:${idx + 1}`);
    });
  }
  return hits;
}

/**
 * 檢查 gate3 證據一致性：
 * 1. status === 'verified' 的條目不得出現「執行中／進行中／尚未完成／pending」等未完成字樣。
 * 2. 若現役檔案仍有已退役流程殘留，gate3 不得宣稱「零殘留」。
 * 3. 若 gate3 宣稱 ceo_spot_check_status === 'completed'，其敘述不得將 gate1.out_of_scope 明列排除之他案（例如 #1699）充當本次抽查證據。
 */
function validateGate3Consistency({ gate3, gate1, retiredHits = [] }) {
  const problems = [];
  for (const ev of gate3?.empirical_evidence ?? []) {
    const text = `${ev.item ?? ''} ${ev.proof_ref ?? ''}`;
    if (ev.status === 'verified' && /(執行中|進行中|尚未跑完|尚未完成|\bpending\b)/i.test(text)) {
      problems.push(`執行中項目被標成 verified：${ev.item}`);
    }
    if (/零殘留/.test(text) && retiredHits.length > 0) {
      problems.push(`宣稱零殘留但現役檔仍有殘留：${retiredHits.join(', ')}`);
    }
  }
  if (gate3?.indirect_design_metrics?.ceo_spot_check_status === 'completed') {
    const excludedIssues = (gate1?.p1_success?.out_of_scope ?? [])
      .flatMap((line) => [...String(line).matchAll(/#(\d+)/g)].map((m) => `#${m[1]}`));
    const gate3Text = JSON.stringify(gate3);
    for (const issueRef of excludedIssues) {
      if (gate3Text.includes('抽查') && gate3Text.includes(issueRef)) {
        problems.push(`ceo_spot_check_status=completed 疑似借用不在範圍內之 ${issueRef}`);
      }
    }
  }
  return problems;
}

test('project-gate.json 必讀知識檔與錯誤歷史皆存在，且保護 src/ 與 db/', () => {
  const cfg = JSON.parse(read('project-gate.json'));
  for (const required of ['DESIGN.md', 'docs/agents/ui.md', 'GLOSSARY.md']) {
    assert.ok(cfg.must_cite.includes(required), `must_cite 缺少 ${required}`);
  }
  for (const rel of [...cfg.must_cite, cfg.error_history_path]) {
    assert.ok(fs.existsSync(path.join(REPO, rel)), `檔案不存在：${rel}`);
  }
  for (const dir of ['src/', 'db/', 'scripts/hooks/', 'package.json', '.github/', 'project-gate.json']) {
    assert.ok(cfg.major_only_paths.includes(dir), `major_only_paths 缺少 ${dir}`);
  }
});

test('.github/workflows/gates.yml 包含 script-tests 工作執行 npm run test:scripts', () => {
  const yml = read('.github/workflows/gates.yml');
  assert.match(yml, /^\s*script-tests:\s*$/m);
  assert.match(yml, /npm run test:scripts/);
});

test('行程金鑰防護鏈路完整：settings.json -> guard-heavy.sh -> guard-heavy.mjs -> guard-process-list.mjs 與測試檔皆存在', () => {
  const settings = JSON.parse(read('.claude/settings.json'));
  const preBash = (settings.hooks?.PreToolUse ?? [])
    .filter((entry) => entry.matcher === 'Bash')
    .flatMap((entry) => entry.hooks ?? [])
    .map((h) => h.command ?? '');
  assert.ok(preBash.some((cmd) => cmd.includes('scripts/hooks/guard-heavy.sh')), '.claude/settings.json 未掛載 guard-heavy.sh');
  assert.ok(read('scripts/hooks/guard-heavy.sh').includes('guard-heavy.mjs'));
  assert.ok(read('scripts/hooks/guard-heavy.mjs').includes('./guard-process-list.mjs'));
  assert.ok(fs.existsSync(path.join(REPO, 'scripts/hooks/process-list-1646.test.mjs')));
});

test('現役設定、腳本與操作文件不含已退役流程殘留（error-log 歷史表格為明確例外）', () => {
  assert.deepEqual(findRetiredRefs(), []);
});

test('docs/agents/error-log.md 檔頭（前 35 行，不含歷史表格）不含已退役自動放行或攔截說法', () => {
  const headerLines = read('docs/agents/error-log.md').split('\n').slice(0, 35);
  const hits = [];
  headerLines.forEach((line, idx) => {
    if (RETIRED_RE.test(line)) hits.push(`docs/agents/error-log.md:${idx + 1}`);
  });
  assert.deepEqual(hits, []);
});

test('validateGate3Consistency 會攔截三類證據不實（執行中標 verified、殘留不實、借用他案抽查）', () => {
  const bad1 = validateGate3Consistency({
    gate3: { empirical_evidence: [{ item: 'CI 執行中', status: 'verified', proof_ref: 'run 1' }] },
    gate1: {},
  });
  assert.equal(bad1.length, 1);

  const bad2 = validateGate3Consistency({
    gate3: { empirical_evidence: [{ item: '掃描確認零殘留', status: 'verified', proof_ref: 'grep' }] },
    gate1: {},
    retiredHits: ['docs/agents/ui.md:132'],
  });
  assert.equal(bad2.length, 1);

  const bad3 = validateGate3Consistency({
    gate3: {
      empirical_evidence: [{ item: '沿用 #1699 原型抽查', status: 'verified', proof_ref: 'chat' }],
      indirect_design_metrics: { ceo_spot_check_status: 'completed', ceo_spot_check_bugs_found: 0 },
    },
    gate1: { p1_success: { out_of_scope: ['不實作 #1699 功能本身'] } },
  });
  assert.equal(bad3.length, 1);
});

test('findRetiredRefs 遇到清單中的檔案不存在時會回報 MISSING，不靜默跳過', () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'four-gates-hygiene-'));
  try {
    const hits = findRetiredRefs(emptyDir);
    assert.equal(hits.length, ACTIVE_FILES.length);
    assert.ok(hits.every((h) => h.endsWith(':MISSING')));
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('目前的 changes/current/gate3-verification-review.json 通過證據一致性檢查', () => {
  const g3Path = path.join(REPO, 'changes/current/gate3-verification-review.json');
  const g1Path = path.join(REPO, 'changes/current/gate1-goal-unknowns.json');
  if (!fs.existsSync(g3Path) || !fs.existsSync(g1Path)) return;
  const problems = validateGate3Consistency({
    gate3: JSON.parse(fs.readFileSync(g3Path, 'utf8')),
    gate1: JSON.parse(fs.readFileSync(g1Path, 'utf8')),
    retiredHits: findRetiredRefs(),
  });
  assert.deepEqual(problems, []);
});

// 第 3 關對帳表的狀態字（PE-RENT-005、PE-RENT-17864）：填自訂的字會被四關引擎退回（G3-11），推上去才知道。
// 引擎通過過的只有這兩個字：pass（做到）與 honestly_limited（沒有完全做到，照實寫）。引擎改了可用的字時，這裡跟著改。
const RECONCILIATION_STATUSES = ['pass', 'honestly_limited'];
function invalidReconciliationStatuses(gate3) {
  return (gate3.reconciliation_table ?? [])
    .map((row, index) => ({ index, status: row?.status }))
    .filter((row) => !RECONCILIATION_STATUSES.includes(row.status))
    .map((row) => `對帳表第 ${row.index + 1} 列的狀態「${row.status ?? ''}」不是 ${RECONCILIATION_STATUSES.join(' 或 ')}`);
}

test('invalidReconciliationStatuses 擋下自訂的狀態字', () => {
  assert.deepEqual(invalidReconciliationStatuses({ reconciliation_table: [{ status: 'pass' }, { status: 'honestly_limited' }] }), []);
  assert.deepEqual(invalidReconciliationStatuses({ reconciliation_table: [{ status: 'delivered' }, { status: 'pass' }, {}] }), [
    '對帳表第 1 列的狀態「delivered」不是 pass 或 honestly_limited',
    '對帳表第 3 列的狀態「」不是 pass 或 honestly_limited',
  ]);
});

test('目前的 changes/current/gate3-verification-review.json 對帳表只用引擎認得的狀態字', () => {
  assert.deepEqual(invalidReconciliationStatuses(JSON.parse(read('changes/current/gate3-verification-review.json'))), []);
});
