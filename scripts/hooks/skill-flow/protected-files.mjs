// 受保護檔案的 commit 前檢查邏輯（#310）。規格是 #298。
// 這些函式不依賴 Claude Code：輸入檔案清單、對照表與載入狀態，輸出決策與 trailer。
// 紀錄格式見 COMMIT-RECORDS.md。

/** 把路徑樣式轉成正則。`**` 跨資料夾，`*` 只代表單一層名稱。 */
export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** 找出屬於受保護類別的檔案。每個檔案只歸第一個符合的類別。 */
export function classifyFiles(files, map) {
  const classes = (map?.protectedFiles ?? []).map((c) => ({ ...c, res: c.globs.map(globToRegex) }));
  const out = [];
  for (const file of files) {
    const hit = classes.find((c) => c.res.some((r) => r.test(file)));
    if (hit) out.push({ file, name: hit.name, owner: hit.owner });
  }
  return out;
}

const COMMIT_SOURCE = '(^|[;&|(\\n]\\s*)git\\s+commit\\b';

export const isGitCommit = (command) => typeof command === 'string' && new RegExp(COMMIT_SOURCE).test(command);

/** 指令是否帶 -a 或 --all（此時未暫存的已追蹤檔案也會進 commit）。 */
export function commitsAll(command) {
  const m = /git\s+commit\b([^;&|\n]*)/.exec(command ?? '');
  if (!m) return false;
  const flags = m[1].replace(/(-m|--message)\s+("[^"]*"|'[^']*'|\S+)/g, '');
  return /(^|\s)(--all|-[A-Za-z]*a[A-Za-z]*)(\s|$)/.test(flags);
}

/**
 * 判斷一次 commit。
 * loaded 是這個對話載入過的 skill 名稱集合。
 * enforce 是 true 時，缺 skill 回傳 'block'。不是 true 時回傳 'warn'（只記錄，放行）。
 */
export function decideCommit({ files, map, loaded, enforce }) {
  const touched = classifyFiles(files, map);
  const missing = touched.filter((t) => !loaded.has(t.owner));
  if (missing.length === 0) return { action: 'allow', touched, missing };
  return { action: enforce ? 'block' : 'warn', touched, missing };
}

export function blockMessage(missing) {
  const owners = [...new Set(missing.map((m) => m.owner))];
  return [
    'commit 被擋下：這次 commit 變動了受保護檔案，但負責的 skill 在這個對話沒有載入。',
    ...missing.map((m) => `- ${m.file}（${m.name}）需要 skill：${m.owner}`),
    `先用 Skill 工具載入 ${owners.join('、')}，照它的流程修改，再重新 commit。`,
    '確實不能載入時，由使用者在指令中寫 [skip-flow]。',
  ].join('\n');
}

const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * 組出要寫進 commit 的 trailer。格式見 COMMIT-RECORDS.md。
 * Skill-Flow-Record 永遠寫，代表檢查程式有跑。
 */
export function buildTrailers({ loadedSkills, passed }) {
  const trailers = ['Skill-Flow-Record: v1'];
  if (loadedSkills.length > 0) trailers.push(`Skill-Loaded: ${[...loadedSkills].sort().join(', ')}`);
  for (const m of passed) trailers.push(`Skill-Flow-Pass: ${m.reason ?? 'enforce-off'} ${m.file}`);
  return trailers;
}

/** 在每個 `git commit` 後插入 --trailer 參數。 */
export function injectTrailers(command, trailers) {
  const args = trailers.map((t) => `--trailer ${shellQuote(t)}`).join(' ');
  return command.replace(new RegExp(COMMIT_SOURCE, 'g'), (_m, pre) => `${pre}git commit ${args}`);
}
