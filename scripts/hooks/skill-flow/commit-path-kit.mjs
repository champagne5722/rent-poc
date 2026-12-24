// #1304 測試共用：真實的 git 暫存 repo 加 worktree，以及用事件執行 protected-gate.mjs 的函式。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendRecord, loadLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'protected-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

export const tmp = (name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `commit-path-${name}-`)));
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
export const write = (cwd, rel, text = 'x') => {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), text);
};
export const trailersOf = (repo) => git(repo, 'log', '-1', '--format=%(trailers:only,unfold)').trim().split('\n').filter(Boolean);
export const headOf = (repo) => git(repo, 'rev-parse', 'HEAD').trim();

/**
 * 主資料夾 main（對話的目錄，什麼都沒暫存），工作樹 wt（暫存 docs/adr/0030-x.md，負責 skill 是 domain-modeling），
 * 另一個工作樹 other（暫存 src/lib/a.ts，沒有受保護檔案）。
 */
export function setup({ enforce = true } = {}) {
  const base = tmp('base');
  const main = path.join(base, 'main');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'dev');
  git(main, 'config', 'user.email', 't@example.com');
  git(main, 'config', 'user.name', 't');
  git(main, 'config', 'commit.gpgsign', 'false');
  write(main, 'README.md', 'init');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const wt = path.join(base, 'wt');
  git(main, 'worktree', 'add', '-q', '-b', 'feature', wt);
  write(wt, 'docs/adr/0030-x.md');
  git(wt, 'add', '.');
  const other = path.join(base, 'other');
  git(main, 'worktree', 'add', '-q', '-b', 'plain', other);
  write(other, 'src/lib/a.ts');
  git(other, 'add', '.');
  const logDir = tmp('log');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ ...REAL_MAP, enforce }));
  const env = { SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir };
  /** loads：[{ skill, agent_id? }]。對話一律是 s1，事件的目錄一律是主資料夾（子代理每個指令前目錄也會回到主資料夾）。 */
  const run = (command, { agent_id, loads = [], cwd = main } = {}) => {
    for (const l of loads) appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill: l.skill, agent_id: l.agent_id ?? null });
    const r = spawnSync('node', [GATE], {
      input: JSON.stringify({ session_id: 's1', cwd, tool_name: 'Bash', tool_input: { command }, ...(agent_id ? { agent_id, agent_type: 'general-purpose' } : {}) }),
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
    return { ...r, out: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null };
  };
  const records = () => {
    const f = path.join(logDir, 's1.decisions.jsonl');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  };
  // 把放行後改寫的指令真的在主資料夾執行，證明紀錄寫進正確的 commit
  const exec = (out, cwd = main) => execFileSync('sh', ['-c', out.updatedInput.command], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { base, main, wt, other, logDir, run, records, exec };
}

export const ADR = /docs\/adr\/0030-x\.md/;
export const DM = { skill: 'domain-modeling' };
export { REAL_MAP };
