// 示範站清空換新版的純函式（#860）。腳本入口是 reset-demo.sh，資料庫操作在 db-check.mjs。
// 這個檔案不連線、不讀環境變數，所以能單元測試（lib.test.mjs）。

/** 換掉連線字串的資料庫名稱，保留帳密、主機與參數。 */
export function withDatabase(url, db) {
  const parsed = new URL(url);
  parsed.pathname = `/${db}`;
  return parsed.toString();
}

export function dbNameOf(url) {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
}

/** 換掉連線字串的帳號與密碼。特殊字元由 URL 編碼。 */
export function withCredentials(url, user, password) {
  const parsed = new URL(url);
  parsed.username = user;
  parsed.password = password;
  return parsed.toString();
}

/** 輸出前遮掉連線字串裡的密碼與指定的秘密值。 */
export function redactSecrets(text, secrets = []) {
  let out = text.replace(/(postgres(?:ql)?:\/\/[^:/\s@]+:)[^@\s]*@/g, '$1***@');
  for (const secret of secrets) if (secret) out = out.split(secret).join('***');
  return out;
}

/** 表名與筆數存成兩欄的文字，依表名排序，方便人讀與 diff。 */
export function formatCounts(counts) {
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([table, n]) => `${table}\t${n}\n`).join('');
}

export function parseCounts(text) {
  const counts = new Map();
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [table, n] = line.split('\t');
    counts.set(table, Number(n));
  }
  return counts;
}

/** 回傳筆數不同的表。只在其中一邊出現的表，另一邊填 null。沒有差異時回傳空陣列。 */
export function diffCounts(source, restored) {
  const tables = new Set([...source.keys(), ...restored.keys()]);
  const diffs = [];
  for (const table of [...tables].sort()) {
    const s = source.has(table) ? source.get(table) : null;
    const r = restored.has(table) ? restored.get(table) : null;
    if (s !== r) diffs.push({ table, source: s, restored: r });
  }
  return diffs;
}

/** 清空前的確認：使用者必須逐字輸入要清空的資料庫名稱。 */
export function assertWipeConfirmed(dbName, confirm) {
  if (!confirm) throw new Error(`沒有確認清空。要清空請加上 --confirm-wipe ${dbName}`);
  if (confirm !== dbName) throw new Error(`確認的名稱與要清空的資料庫不符：要清空 ${dbName}，收到 ${confirm}`);
}

/** 階段順序。失敗時用來判斷資料庫是否已經被清空。 */
export const STAGES = ['preflight', 'pause', 'backup', 'verify', 'wipe', 'migrate', 'seeder', 'seed', 'smoke', 'resume'];
const WIPED_FROM = STAGES.indexOf('wipe');

/**
 * 失敗時印給操作者的還原方法。
 * 清空之前失敗：資料庫還是原樣，只需要恢復排程。
 * 清空（含）之後失敗：資料庫已空或只有一半，要從備份還原。
 */
export function restoreHints(stage, { backupDir, dbName }) {
  if (stage === 'resume') {
    return [
      `失敗階段：resume。新版資料庫 ${dbName} 已建好、冒煙已通過，只有排程沒有恢復。`,
      '處理：手動執行 docs/demo-reset-runbook.md 的「恢復排程」。不需要還原備份。',
    ].join('\n');
  }
  const wiped = STAGES.indexOf(stage) >= WIPED_FROM && stage !== 'resume';
  if (!wiped) {
    return [
      `失敗階段：${stage}。資料庫 ${dbName} 沒有清空，資料還在。`,
      '處理：修正原因後重跑同一個指令。若排程仍是暫停狀態，執行 docs/demo-reset-runbook.md 的「恢復排程」。',
    ].join('\n');
  }
  return [
    `失敗階段：${stage}。資料庫 ${dbName} 已清空或只做完一半，舊資料只在備份裡。`,
    `備份：${backupDir}/${dbName}.dump（pg_dump 自訂格式）。`,
    '還原方法一（建議，邏輯備份，一個指令；環境變數與 reset-demo.sh 相同）：',
    `  scripts/demo-reset/restore-backup.sh --backup-dir "${backupDir}" --confirm-wipe ${dbName}`,
    '還原方法二（手動，方法一不能用時）：',
    `  1. 用管理者身分刪除並重建空的 ${dbName}。`,
    `  2. pg_restore --dbname=<管理者連線字串> "${backupDir}/${dbName}.dump"，再比對 ${backupDir}/row-counts-source.tsv。`,
    '還原方法三（Cloud SQL 的整台備份，只有 RESET_MODE=cloudsql 才有）：',
    '  gcloud sql backups list --instance rent-poc-demo-pg',
    '  gcloud sql backups restore <BACKUP_ID> --restore-instance rent-poc-demo-pg',
    '  這會覆蓋整個執行個體。操作前先確認使用者同意。',
    '還原後：恢復排程，部署回原本的版本。細節見 docs/demo-reset-runbook.md 的「回復」。',
  ].join('\n');
}
