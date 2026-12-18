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

/** 與 formatCounts 搭配，值保留字串（擁有者、權限雜湊、sequence 目前值用）。 */
export function parseTextMap(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    map.set(line.slice(0, tab), line.slice(tab + 1));
  }
  return map;
}

/** pg_restore -l 的項目數：不算以分號開頭的註解行與空行。 */
export function tocCount(text) {
  return text.split('\n').filter((line) => line.trim() !== '' && !line.startsWith(';')).length;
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

/**
 * 清空前要逐字輸入的確認字串。
 * cloudsql：<專案>/<執行個體>/<資料庫>；sql：<主機>/<資料庫>。
 * 只打資料庫名稱不夠：同名的資料庫可能在別的專案、別的伺服器。
 */
export function confirmToken({ mode, project, instance, host, db }) {
  return mode === 'cloudsql' ? `${project}/${instance}/${db}` : `${host}/${db}`;
}

/** 清空前的確認：使用者必須逐字輸入 confirmToken 的結果。 */
export function assertWipeConfirmed(expected, confirm) {
  if (!confirm) throw new Error(`沒有確認清空。要清空請加上 --confirm-wipe ${expected}`);
  if (confirm !== expected) throw new Error(`確認的字串與要清空的目標不符：要清空 ${expected}，收到 ${confirm}`);
}

/** RESET_MODE 必填，沒有預設值：忘了設的人不會默默落到 sql 模式。 */
export function assertResetMode(mode) {
  if (!mode) throw new Error('必須設定 RESET_MODE：本機演練用 sql，真示範站用 cloudsql（兩者沒有預設值）');
  if (mode !== 'sql' && mode !== 'cloudsql') throw new Error(`RESET_MODE 只能是 sql 或 cloudsql，收到 ${mode}`);
}

/** serverKind 來自 db-check.mjs server-kind：連線端有 cloudsqlsuperuser 角色就是 cloudsql，否則 plain。 */
export function assertModeMatchesServer(mode, serverKind) {
  if (mode === 'sql' && serverKind === 'cloudsql') {
    throw new Error('連線端是 Cloud SQL，但 RESET_MODE=sql。sql 模式只給本機演練；要清空真示範站請設 RESET_MODE=cloudsql 與 PROJECT');
  }
  if (mode === 'cloudsql' && serverKind !== 'cloudsql') {
    throw new Error('連線端不是 Cloud SQL，但 RESET_MODE=cloudsql。檢查 DEMO_ADMIN_URL 是否連到 Auth Proxy 的埠，而不是別的資料庫');
  }
}

export function isLoopbackHost(host) {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
}

const SYSTEM_DATABASES = new Set(['template0', 'template1', 'cloudsqladmin']);

/**
 * 核對「連線端」就是 gcloud 指定的專案、執行個體：兩邊看到的資料庫清單必須相同，
 * gcloud 列出的使用者必須都存在於連線端，PostgreSQL 主版本必須相同，目標資料庫必須存在。
 * 回傳問題清單，空陣列代表一致。
 */
export function compareInstanceIdentity({ gcloud, server, db }) {
  const problems = [];
  const serverDbs = server.databases.filter((d) => !SYSTEM_DATABASES.has(d)).sort();
  const gcloudDbs = gcloud.databases.filter((d) => !SYSTEM_DATABASES.has(d)).sort();
  if (!serverDbs.includes(db)) problems.push(`連線端沒有資料庫 ${db}`);
  if (!gcloudDbs.includes(db)) problems.push(`gcloud 指定的執行個體沒有資料庫 ${db}`);
  if (serverDbs.join(',') !== gcloudDbs.join(',')) {
    problems.push(`資料庫清單不同：連線端 [${serverDbs.join(', ')}]，gcloud 指定的執行個體 [${gcloudDbs.join(', ')}]`);
  }
  const missing = gcloud.users.filter((u) => !server.users.includes(u));
  if (missing.length > 0) problems.push(`gcloud 指定的執行個體有使用者 ${missing.join('、')}，連線端沒有`);
  const gcloudMajor = Number(/(\d+)/.exec(gcloud.version)?.[1]);
  const serverMajor = Math.floor(server.versionNum / 10000);
  if (gcloudMajor !== serverMajor) problems.push(`PostgreSQL 版本不同：連線端 ${serverMajor}，gcloud 指定的執行個體 ${gcloud.version}`);
  return problems;
}

/** gcloud sql backups list --format=value(id) 的輸出：必須剛好一筆數字，否則回傳 null（描述不唯一不能猜）。 */
export function parseBackupId(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length === 1 && /^\d+$/.test(lines[0]) ? lines[0] : null;
}

export function assertBackupSuccessful(status) {
  const value = status.trim();
  if (!value) throw new Error('Cloud SQL 整台備份沒有狀態');
  if (value !== 'SUCCESSFUL') throw new Error(`Cloud SQL 整台備份的狀態是 ${value}，不是 SUCCESSFUL`);
}

/** 階段順序。失敗時用來判斷資料庫是否已經被清空。 */
export const STAGES = ['preflight', 'pause', 'backup', 'verify', 'verify-instance', 'wipe', 'migrate', 'seeder', 'seed', 'smoke', 'resume'];
const WIPED_FROM = STAGES.indexOf('wipe');

/** 種子階段中斷時，demo_seeder 可能還能登入。腳本會自動收回；收回失敗時操作者手動執行這句。 */
export const SEEDER_LOCK_SQL = 'ALTER ROLE demo_seeder NOLOGIN PASSWORD NULL';

/**
 * 失敗時印給操作者的還原方法。
 * 清空之前失敗：資料庫還是原樣，腳本已自動恢復排程與 app_rw 登入。
 * 清空（含）之後失敗：資料庫已空或只有一半，要從備份還原；app_rw 維持不能登入，避免網站寫進半成品。
 * 連線字串（含密碼）一律不出現在提示裡。
 */
export function restoreHints(stage, { backupDir, dbName, confirm, mode, project, instance }) {
  if (stage === 'resume') {
    return [
      `失敗階段：resume。新版資料庫 ${dbName} 已建好、冒煙已通過，只有排程沒有恢復。`,
      '處理：手動執行 docs/demo-reset-runbook.md 的「恢復排程」。不需要還原備份。',
    ].join('\n');
  }
  const wiped = STAGES.indexOf(stage) >= WIPED_FROM;
  if (!wiped) {
    return [
      `失敗階段：${stage}。資料庫 ${dbName} 沒有清空，資料還在。`,
      '腳本已自動恢復 app_rw 的登入（網站寫入）與排程。',
      '處理：修正原因後重跑同一個指令。若恢復失敗，照 docs/demo-reset-runbook.md 的「恢復網站寫入與排程」手動恢復。',
    ].join('\n');
  }
  const envPrefix = mode === 'cloudsql' ? `RESET_MODE=cloudsql PROJECT=${project} ` : `RESET_MODE=${mode} `;
  const lines = [
    `失敗階段：${stage}。資料庫 ${dbName} 已清空或只做完一半，舊資料只在備份裡。`,
    `備份：${backupDir}/${dbName}.dump（pg_dump 自訂格式）。備份目錄在使用者同意前不得刪除。`,
    '網站寫入（app_rw 登入）維持停止，避免網站寫進半成品。還原成功後 restore-backup.sh 會自動恢復。',
  ];
  if (stage === 'seeder' || stage === 'seed') {
    lines.push(`demo_seeder 的登入已由腳本自動收回。收回失敗時，用管理者身分手動執行：${SEEDER_LOCK_SQL}`);
  }
  lines.push(
    '還原方法一（建議，邏輯備份，一個指令；環境變數與 reset-demo.sh 相同）：',
    `  ${envPrefix}scripts/demo-reset/restore-backup.sh --backup-dir "${backupDir}" --confirm-wipe ${confirm}`,
    '還原方法二（手動，方法一不能用時）：',
    `  1. 用管理者身分刪除並重建空的 ${dbName}。`,
    `  2. PGPASSWORD=<管理者密碼> LC_ALL=C pg_restore -h <主機> -p <埠> -U <管理者> -d ${dbName} --exit-on-error --role=<管理者> "${backupDir}/${dbName}.dump"`,
    `     再用 db-check.mjs 比對 ${backupDir}/row-counts-source.tsv 與 fingerprint-source.tsv（做法見 runbook 的「回復」）。`,
  );
  if (mode === 'cloudsql') {
    lines.push(
      '還原方法三（Cloud SQL 的整台備份，保留作為退路）：',
      `  備份編號在 ${backupDir}/cloudsql-backup.txt，也可用 gcloud sql backups list --instance ${instance} --project ${project} 查。`,
      `  gcloud sql backups restore <BACKUP_ID> --restore-instance ${instance} --project ${project}`,
      '  這會覆蓋整個執行個體。操作前先確認使用者同意。',
    );
  }
  lines.push('還原後：恢復排程，部署回原本的版本。細節見 docs/demo-reset-runbook.md 的「回復」。');
  return lines.join('\n');
}
