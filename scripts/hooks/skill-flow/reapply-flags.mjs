// 重套指令（#700，規格 #699）：拿掉 Matt 外掛的 skill 檔頭旗標 `disable-model-invocation: true`。
// 用法：npm run skill-flow:reapply-flags [-- --check]
// 名單：對照表的頂層欄位 flagSkills（唯一來源）。名單外的 skill、in-progress 資料夾與 README 不碰。
// 範圍：<家目錄>/.claude/plugins/cache/*/mattpocock-skills/<版本>/skills/<分類>/<skill>/SKILL.md，每個已安裝的版本都處理。
// 家目錄預設是 os.homedir()，環境變數 SKILL_FLOW_HOME 覆寫（測試用）。
// 只刪 frontmatter 內值為 `true` 的 `disable-model-invocation` 那一行，其餘位元組不變。
// 沒有旗標的檔案不寫入，重複執行結果相同。frontmatter 缺結尾 `---` 時不修改，列為錯誤。
// --check：不修改任何檔案。有旗標時結束碼 1，沒有時 0。
// 結束碼：0 乾淨或已處理，1 --check 發現旗標，2 有錯誤或參數不認得（錯誤優先於 1）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMapChecked } from './lib.mjs';

const PLUGIN = 'mattpocock-skills';
const SKIP_CATEGORIES = new Set(['in-progress']);

/** 對照表的旗標名單。欄位缺少或格式不對時回傳空陣列。 */
export function flagSkillNames(map) {
  return Array.isArray(map?.flagSkills) ? map.flagSkills.filter((n) => typeof n === 'string' && n) : [];
}

const subdirs = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch {
    return [];
  }
};

/** 掃出每個已安裝的外掛版本。回傳 [{ version, skillsDir }]，已排序，同版本號出現在不同市集時各算一筆。 */
export function installedVersions(home) {
  const cache = path.join(home, '.claude/plugins/cache');
  const out = [];
  for (const market of subdirs(cache)) {
    for (const version of subdirs(path.join(cache, market, PLUGIN))) {
      out.push({ market, version, skillsDir: path.join(cache, market, PLUGIN, version, 'skills') });
    }
  }
  return out;
}

/** 在一個版本裡找 skill 的 SKILL.md。跳過 in-progress。 */
export function findSkillFile(skillsDir, name) {
  for (const category of subdirs(skillsDir)) {
    if (SKIP_CATEGORIES.has(category)) continue;
    const file = path.join(skillsDir, category, name, 'SKILL.md');
    try {
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // 這個分類沒有這個 skill
    }
  }
  return null;
}

const FLAG_KEY = 'disable-model-invocation';
const FLAG_TRUE = new RegExp(`^${FLAG_KEY}:[ \\t]*true[ \\t]*$`);
const FLAG_ANY = new RegExp(`^${FLAG_KEY}:`);

/**
 * 檢視檔案內容（用 latin1 字串，位元組不變）。
 * 回傳 { status, next }。status：
 *   'flagged'  有旗標，next 是拿掉旗標後的內容。
 *   'clean'    沒有值為 true 的旗標。note 說明值不是 true 的情況。
 *   'error'    frontmatter 缺結尾 `---`。
 */
export function inspect(latin1Text) {
  const BOM = 'ï»¿';
  const body = latin1Text.startsWith(BOM) ? latin1Text.slice(BOM.length) : latin1Text;
  const bomPart = latin1Text.slice(0, latin1Text.length - body.length);
  const lines = body.split(/(?<=\n)/);
  const strip = (l) => l.replace(/\r?\n$/, '');
  if (lines.length === 0 || strip(lines[0]).trimEnd() !== '---') return { status: 'clean', note: null };
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (strip(lines[i]).trimEnd() === '---') {
      close = i;
      break;
    }
  }
  if (close === -1) return { status: 'error', reason: 'frontmatter 缺少結尾 ---' };
  const keep = [];
  let removed = 0;
  let otherValue = null;
  for (let i = 1; i < close; i++) {
    const s = strip(lines[i]);
    if (FLAG_TRUE.test(s)) {
      removed += 1;
      continue;
    }
    if (FLAG_ANY.test(s)) otherValue = s.slice(FLAG_KEY.length + 1).trim() || '（空）';
    keep.push(lines[i]);
  }
  if (removed === 0) return { status: 'clean', note: otherValue === null ? null : `旗標值是 ${otherValue}，不是 true，不處理` };
  return { status: 'flagged', next: bomPart + [lines[0], ...keep, ...lines.slice(close)].join('') };
}

/** 對每個版本、每個名單內的 skill 做一次處理。check 為真時不寫入。回傳逐項結果。檔案讀不到時該項是 error，cause 放原始例外。 */
export function reapply({ home, names, check }) {
  const versions = installedVersions(home);
  const results = [];
  for (const name of names) {
    for (const v of versions) {
      const file = findSkillFile(v.skillsDir, name);
      if (!file) {
        results.push({ name, version: v.version, file: null, status: 'missing' });
        continue;
      }
      let r;
      try {
        r = inspect(fs.readFileSync(file).toString('latin1'));
      } catch (e) {
        results.push({ name, version: v.version, file, status: 'error', note: `讀不到檔案：${e.message}`, cause: e });
        continue;
      }
      if (r.status === 'error') results.push({ name, version: v.version, file, status: 'error', note: r.reason });
      else if (r.status === 'clean') results.push({ name, version: v.version, file, status: 'clean', note: r.note });
      else if (check) results.push({ name, version: v.version, file, status: 'flagged' });
      else {
        fs.writeFileSync(file, Buffer.from(r.next, 'latin1'));
        results.push({ name, version: v.version, file, status: 'removed' });
      }
    }
    if (versions.length === 0) results.push({ name, version: null, file: null, status: 'missing' });
  }
  return { results, versions };
}

const LABEL = { removed: '已拿掉', clean: '本來就沒有', missing: '找不到', error: '錯誤', flagged: '仍有旗標' };

export function formatReport({ results, versions }, { check }) {
  const lines = [check ? '檢查模式：不修改任何檔案。' : '重套旗標：只刪值為 true 的 disable-model-invocation 那一行。'];
  lines.push(versions.length === 0 ? '找不到任何外掛版本。' : `已安裝的版本：${[...new Set(versions.map((v) => v.version))].join('、')}`);
  for (const r of results) {
    const where = r.version ? `（版本 ${r.version}）` : '';
    const note = r.note ? `：${r.note}` : '';
    lines.push(`${r.name}${where}：${LABEL[r.status]}${note}`);
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  lines.push(
    check
      ? `合計：仍有旗標 ${count('flagged')}，本來就沒有 ${count('clean')}，找不到 ${count('missing')}，錯誤 ${count('error')}。`
      : `合計：已拿掉 ${count('removed')}，本來就沒有 ${count('clean')}，找不到 ${count('missing')}，錯誤 ${count('error')}。`,
  );
  return lines.join('\n');
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const unknown = argv.filter((a) => a !== '--check');
  if (unknown.length > 0) {
    process.stderr.write(`不認得的參數：${unknown.join(' ')}\n用法：npm run skill-flow:reapply-flags [-- --check]\n`);
    return 2;
  }
  const check = argv.includes('--check');
  const { map, error } = loadMapChecked(env.SKILL_FLOW_MAP || undefined);
  if (error) {
    process.stderr.write(`${error}\n`);
    return 2;
  }
  const names = flagSkillNames(map);
  if (names.length === 0) {
    process.stderr.write('對照表沒有 flagSkills 名單。\n');
    return 2;
  }
  const home = env.SKILL_FLOW_HOME || os.homedir();
  const report = reapply({ home, names, check });
  process.stdout.write(`${formatReport(report, { check })}\n`);
  if (report.results.some((r) => r.status === 'error')) return 2;
  if (check && report.results.some((r) => r.status === 'flagged')) return 1;
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = main();
}
