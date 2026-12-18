import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertBackupSuccessful,
  assertModeMatchesServer,
  assertResetMode,
  assertWipeConfirmed,
  compareInstanceIdentity,
  confirmToken,
  dbNameOf,
  diffCounts,
  formatCounts,
  isLoopbackHost,
  parseBackupId,
  parseCounts,
  parseTextMap,
  redactSecrets,
  restoreHints,
  tocCount,
  withCredentials,
  withDatabase,
} from './lib.mjs';

test('withDatabase 只換資料庫名稱，保留帳密、主機與參數', () => {
  assert.equal(withDatabase('postgres://u:p@127.0.0.1:54320/rentpoc?sslmode=disable', 'postgres'), 'postgres://u:p@127.0.0.1:54320/postgres?sslmode=disable');
  assert.equal(dbNameOf('postgres://u:p@h:5432/rentpoc?x=1'), 'rentpoc');
});

test('withCredentials 換帳密，特殊字元會編碼', () => {
  const url = withCredentials('postgres://postgres:old@h:5432/rentpoc', 'demo_seeder', 'p@ss/w:rd');
  const parsed = new URL(url);
  assert.equal(parsed.username, 'demo_seeder');
  assert.equal(decodeURIComponent(parsed.password), 'p@ss/w:rd');
  assert.equal(parsed.pathname, '/rentpoc');
});

test('redactSecrets 遮掉連線字串的密碼與指定的秘密值', () => {
  const text = '連線 postgres://postgres:s3cret@127.0.0.1:5432/rentpoc 失敗，token=abc123';
  const out = redactSecrets(text, ['abc123']);
  assert.ok(!out.includes('s3cret'));
  assert.ok(!out.includes('abc123'));
  assert.ok(out.includes('postgres://postgres:***@127.0.0.1:5432/rentpoc'));
});

test('parseCounts 與 formatCounts 互為反運算，順序固定', () => {
  const counts = new Map([['org.cases', 12], ['audit.events', 340]]);
  const text = formatCounts(counts);
  assert.equal(text, 'audit.events\t340\norg.cases\t12\n');
  assert.deepEqual([...parseCounts(text)], [['audit.events', 340], ['org.cases', 12]]);
});

test('diffCounts 找出筆數不同、只在備份、只在原庫的表', () => {
  const src = new Map([['a.x', 5], ['a.y', 0], ['a.z', 7]]);
  const dst = new Map([['a.x', 4], ['a.y', 0], ['a.w', 1]]);
  const diffs = diffCounts(src, dst);
  assert.deepEqual(diffs, [
    { table: 'a.w', source: null, restored: 1 },
    { table: 'a.x', source: 5, restored: 4 },
    { table: 'a.z', source: 7, restored: null },
  ]);
  assert.deepEqual(diffCounts(src, new Map(src)), []);
});

test('assertWipeConfirmed 必須逐字等於資料庫名稱，沒有確認或不符就丟例外', () => {
  assert.doesNotThrow(() => assertWipeConfirmed('rentpoc', 'rentpoc'));
  assert.throws(() => assertWipeConfirmed('rentpoc', ''), /確認/);
  assert.throws(() => assertWipeConfirmed('rentpoc', undefined), /確認/);
  assert.throws(() => assertWipeConfirmed('rentpoc', 'other'), /不符/);
});

const hintArgs = { backupDir: '/b', dbName: 'rentpoc', confirm: 'p1/inst1/rentpoc', mode: 'cloudsql', project: 'p1', instance: 'inst1' };

test('restoreHints 依失敗階段回傳不同的還原方法，清空前不需要還原資料', () => {
  const before = restoreHints('verify', hintArgs);
  assert.match(before, /沒有清空/);
  assert.ok(!/pg_restore/.test(before));
  const after = restoreHints('migrate', hintArgs);
  assert.match(after, /已清空/);
  assert.match(after, /pg_restore/);
  assert.match(after, /\/b\/rentpoc\.dump/);
  assert.match(after, /gcloud sql backups restore <BACKUP_ID> --restore-instance inst1 --project p1/);
  assert.match(after, /RESET_MODE=cloudsql PROJECT=p1 scripts\/demo-reset\/restore-backup\.sh --backup-dir "\/b" --confirm-wipe p1\/inst1\/rentpoc/);
});

test('restoreHints 的 resume 階段：新版已建好，只要恢復排程，不叫人還原備份', () => {
  const text = restoreHints('resume', hintArgs);
  assert.match(text, /恢復排程/);
  assert.ok(!/pg_restore/.test(text));
});

test('restoreHints 的還原方法二不把密碼放進連線字串，用 PGPASSWORD 加分開的參數', () => {
  const text = restoreHints('seed', hintArgs);
  assert.match(text, /PGPASSWORD=<管理者密碼>/);
  assert.match(text, /-h <主機> -p <埠> -U <管理者> -d rentpoc/);
  assert.match(text, /--exit-on-error/);
  assert.ok(!/postgres(ql)?:\/\//.test(text), '提示裡不得出現連線字串');
});

test('restoreHints 在 seeder 與 seed 階段提醒收回 demo_seeder 登入，並說明網站寫入仍停止', () => {
  for (const stage of ['seeder', 'seed']) {
    const text = restoreHints(stage, hintArgs);
    assert.match(text, /ALTER ROLE demo_seeder NOLOGIN PASSWORD NULL/);
    assert.match(text, /app_rw/);
  }
  assert.ok(!/demo_seeder/.test(restoreHints('migrate', hintArgs)));
});

test('restoreHints 清空前失敗時說明 app_rw 已自動恢復', () => {
  assert.match(restoreHints('backup', hintArgs), /app_rw/);
});

test('confirmToken：cloudsql 是 <專案>/<執行個體>/<資料庫>，sql 是 <主機>/<資料庫>', () => {
  assert.equal(confirmToken({ mode: 'cloudsql', project: 'p1', instance: 'inst1', host: '127.0.0.1', db: 'rentpoc' }), 'p1/inst1/rentpoc');
  assert.equal(confirmToken({ mode: 'sql', project: '', instance: 'inst1', host: '127.0.0.1', db: 'rentpoc' }), '127.0.0.1/rentpoc');
});

test('只有資料庫名稱的舊確認字串不再被接受', () => {
  const token = confirmToken({ mode: 'sql', host: '127.0.0.1', db: 'rentpoc' });
  assert.throws(() => assertWipeConfirmed(token, 'rentpoc'), /不符/);
  assert.doesNotThrow(() => assertWipeConfirmed(token, '127.0.0.1/rentpoc'));
  assert.throws(() => assertWipeConfirmed(token, ''), /--confirm-wipe 127\.0\.0\.1\/rentpoc/);
});

test('assertResetMode：沒設或寫錯都丟例外，不再有預設值', () => {
  assert.doesNotThrow(() => assertResetMode('sql'));
  assert.doesNotThrow(() => assertResetMode('cloudsql'));
  assert.throws(() => assertResetMode(''), /必須設定 RESET_MODE/);
  assert.throws(() => assertResetMode(undefined), /必須設定 RESET_MODE/);
  assert.throws(() => assertResetMode('prod'), /只能是 sql 或 cloudsql/);
});

test('assertModeMatchesServer：模式與連線端是否為 Cloud SQL 不符就丟例外', () => {
  assert.doesNotThrow(() => assertModeMatchesServer('sql', 'plain'));
  assert.doesNotThrow(() => assertModeMatchesServer('cloudsql', 'cloudsql'));
  assert.throws(() => assertModeMatchesServer('sql', 'cloudsql'), /是 Cloud SQL.*RESET_MODE=sql/s);
  assert.throws(() => assertModeMatchesServer('cloudsql', 'plain'), /不是 Cloud SQL.*RESET_MODE=cloudsql/s);
});

test('isLoopbackHost 只接受本機位址', () => {
  for (const h of ['127.0.0.1', 'localhost', '::1', '[::1]']) assert.ok(isLoopbackHost(h), h);
  for (const h of ['10.0.0.5', 'db.example.com', '']) assert.ok(!isLoopbackHost(h), h);
});

const goodServer = { databases: ['postgres', 'rentpoc', 'template0', 'template1', 'cloudsqladmin'], users: ['postgres', 'app_rw', 'cloudsqlagent'], versionNum: 170004 };
const goodGcloud = { databases: ['postgres', 'rentpoc'], users: ['postgres', 'app_rw'], version: 'POSTGRES_17' };

test('compareInstanceIdentity：連線端與 gcloud 看到的執行個體一致時沒有問題', () => {
  assert.deepEqual(compareInstanceIdentity({ gcloud: goodGcloud, server: goodServer, db: 'rentpoc' }), []);
});

test('compareInstanceIdentity：資料庫清單、使用者或版本不同時列出問題', () => {
  const otherDbs = compareInstanceIdentity({ gcloud: { ...goodGcloud, databases: ['postgres', 'rentpoc', 'other'] }, server: goodServer, db: 'rentpoc' });
  assert.equal(otherDbs.length, 1);
  assert.match(otherDbs[0], /資料庫清單/);
  const missingUser = compareInstanceIdentity({ gcloud: { ...goodGcloud, users: ['postgres', 'ghost'] }, server: goodServer, db: 'rentpoc' });
  assert.match(missingUser.join('\n'), /ghost/);
  const version = compareInstanceIdentity({ gcloud: { ...goodGcloud, version: 'POSTGRES_15' }, server: goodServer, db: 'rentpoc' });
  assert.match(version.join('\n'), /版本/);
  const noDb = compareInstanceIdentity({ gcloud: goodGcloud, server: goodServer, db: 'missing' });
  assert.match(noDb.join('\n'), /missing/);
});

test('parseBackupId 取第一個非空行，必須是數字', () => {
  assert.equal(parseBackupId('\n1765000000000\n'), '1765000000000');
  assert.equal(parseBackupId(''), null);
  assert.equal(parseBackupId('ERROR: something'), null);
  assert.equal(parseBackupId('1\n2\n'), null, '多於一筆代表描述不唯一，不能猜');
});

test('assertBackupSuccessful 只接受 SUCCESSFUL', () => {
  assert.doesNotThrow(() => assertBackupSuccessful('SUCCESSFUL\n'));
  assert.throws(() => assertBackupSuccessful('RUNNING'), /RUNNING/);
  assert.throws(() => assertBackupSuccessful(''), /沒有狀態/);
});

test('parseTextMap 保留字串值，和 formatCounts 互為反運算', () => {
  const m = new Map([['owner:a.b', 'app_owner'], ['seq:a.s', '12|true']]);
  assert.deepEqual([...parseTextMap(formatCounts(m))], [...m]);
  assert.deepEqual(diffCounts(m, new Map([['owner:a.b', 'app_rw'], ['seq:a.s', '12|true']])), [{ table: 'owner:a.b', source: 'app_owner', restored: 'app_rw' }]);
});

test('tocCount 不算註解行與空行', () => {
  assert.equal(tocCount(';\n; Archive created\n;     dbname: x\n10; 1259 16385 TABLE a b o\n11; 1259 16386 TABLE a c o\n\n'), 2);
});
