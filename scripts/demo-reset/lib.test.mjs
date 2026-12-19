import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertBackupSuccessful,
  assertExportComplete,
  assertRestrictedWipeReady,
  isBucketPermissionPending,
  copyRowCounts,
  policyHasBinding,
  serviceMountsDottedSign,
  assertSeedMatchesService,
  assertModeMatchesServer,
  assertResetMode,
  assertWipeConfirmed,
  assertBackupTarget,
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

test('restoreHints：刪庫之前失敗（wipe-before）不得說已清空，並說明已自動恢復', () => {
  const text = restoreHints('wipe-before', hintArgs);
  assert.ok(!/已清空/.test(text.replace('沒有清空', '')), text);
  assert.match(text, /沒有清空/);
  assert.match(text, /自動恢復/);
  assert.ok(!/pg_restore/.test(text));
});

test('restoreHints：清空後失敗時，寫明要用清空前那一次的備份目錄，並說明目標庫不存在時的做法', () => {
  const text = restoreHints('migrate', hintArgs);
  assert.match(text, /清空前那一次的備份目錄：\/b/);
  assert.match(text, /重跑.*新目錄.*不能拿來還原/s);
  assert.match(text, /目標庫不存在/);
});

test('assertBackupTarget：備份目錄記錄的目標必須等於這次要還原的目標', () => {
  assert.doesNotThrow(() => assertBackupTarget('p1/inst1/rentpoc\n', 'p1/inst1/rentpoc'));
  assert.throws(() => assertBackupTarget('127.0.0.1/rentpoc\n', 'p1/inst1/rentpoc'), /不是這個目標的備份.*127\.0\.0\.1\/rentpoc.*p1\/inst1\/rentpoc/s);
  assert.throws(() => assertBackupTarget('', 'p1/inst1/rentpoc'), /target\.txt/);
  assert.throws(() => assertBackupTarget(undefined, 'p1/inst1/rentpoc'), /target\.txt/);
});

// --- 受限身分的備份路徑（#860）：Cloud SQL 匯出的純文字 SQL

const SAMPLE_EXPORT = [
  '-- PostgreSQL database dump',
  'COPY audit.events (chain_id, seq) FROM stdin;',
  'A\t1',
  'A\t2',
  '\\.',
  'COPY org."Weird" (id) FROM stdin;',
  '\\.',
  'COPY org.properties (id, name) FROM stdin;',
  'p1\tx',
  '\\.',
  '-- PostgreSQL database dump complete',
].join('\n');

test('copyRowCounts：每張表的資料列數，空表是 0，名稱去掉引號', () => {
  const counts = copyRowCounts(SAMPLE_EXPORT);
  assert.deepEqual([...counts.entries()], [['audit.events', 2], ['org.Weird', 0], ['org.properties', 1]]);
});

test('copyRowCounts：同一張表出現多個 COPY（分割表的子表合併到父表以外的情況）時加總', () => {
  const text = 'COPY a.t (x) FROM stdin;\n1\n\\.\nCOPY a.t (x) FROM stdin;\n2\n3\n\\.\n';
  assert.equal(copyRowCounts(text).get('a.t'), 3);
});

test('assertExportComplete：沒有結尾標記就拒絕（匯出被截斷）', () => {
  assert.doesNotThrow(() => assertExportComplete(SAMPLE_EXPORT));
  assert.throws(() => assertExportComplete(SAMPLE_EXPORT.replace('-- PostgreSQL database dump complete', '')), /沒有結尾標記|被截斷/);
  assert.throws(() => assertExportComplete(''), /沒有結尾標記|被截斷/);
});

test('policyHasBinding：判斷儲存區的權限政策裡有沒有某個成員的某個角色', () => {
  const policy = { bindings: [{ role: 'roles/storage.admin', members: ['serviceAccount:a@x'] }, { role: 'roles/storage.objectCreator', members: ['serviceAccount:sql@x'] }] };
  assert.equal(policyHasBinding(policy, 'serviceAccount:sql@x', 'roles/storage.objectCreator'), true);
  assert.equal(policyHasBinding(policy, 'serviceAccount:sql@x', 'roles/storage.admin'), false);
  assert.equal(policyHasBinding({}, 'serviceAccount:sql@x', 'roles/storage.admin'), false);
});

// --- 受限身分清空（#860 主控定案）：退路是這一輪新建的 Cloud SQL 整台備份

test('assertRestrictedWipeReady：整台備份與匯出驗證兩項都完成才放行，缺任一項就停', () => {
  assert.doesNotThrow(() => assertRestrictedWipeReady({ fullBackupOk: true, exportVerified: true }));
  assert.throws(() => assertRestrictedWipeReady({ fullBackupOk: false, exportVerified: true }), /整台備份/);
  assert.throws(() => assertRestrictedWipeReady({ fullBackupOk: true, exportVerified: false }), /匯出/);
  assert.throws(() => assertRestrictedWipeReady({}), /整台備份.*匯出|匯出.*整台備份/s);
});

test('restoreHints（受限身分）：清空後失敗只指向整台備份，不指向不存在的 .dump 與 restore-backup.sh 方法一', () => {
  const text = restoreHints('migrate', { ...hintArgs, restricted: true });
  assert.match(text, /gcloud sql backups restore/);
  assert.match(text, /cloudsql-backup\.txt/);
  assert.match(text, /app_rw-login-before\.txt|ALTER ROLE app_rw LOGIN/);
  assert.doesNotMatch(text, /\.dump/);
  assert.doesNotMatch(text, /restore-backup\.sh --backup-dir/);
  assert.doesNotMatch(text, /PGPASSWORD=/);
});

test('restoreHints（受限身分）：清空前失敗與一般身分相同，資料還在', () => {
  assert.equal(restoreHints('verify', { ...hintArgs, restricted: true }), restoreHints('verify', hintArgs));
});

// --- #860 第四次真站執行：匯出回 412，授權才幾秒、還沒傳到。只對這種錯誤重試

test('isBucketPermissionPending：只有 412「沒有 bucket 權限」算授權還沒生效，其他錯誤不重試', () => {
  assert.equal(isBucketPermissionPending('ERROR: (gcloud.sql.export.sql) HTTPError 412: The service account does not have the required permissions for the bucket.'), true);
  assert.equal(isBucketPermissionPending('HTTPError 403: caller does not have permission'), false);
  assert.equal(isBucketPermissionPending('HTTPError 409: Operation failed because another operation was already in progress'), false);
  assert.equal(isBucketPermissionPending(''), false);
});

// 種子帶不帶點點簽金鑰，要和示範站（Cloud Run 服務）有沒有掛載金鑰一致（#973 審查）
const envOf = (...entries) => ({ spec: { template: { spec: { containers: [{ env: entries }] } } } });
const fromSecret = (name) => ({ name, valueFrom: { secretKeyRef: { name: `${name}-secret`, key: 'latest' } } });

test('serviceMountsDottedSign：服務把 DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET 都掛成 secret 才算有掛載', () => {
  assert.equal(serviceMountsDottedSign(envOf(fromSecret('DOTTEDSIGN_CLIENT_ID'), fromSecret('DOTTEDSIGN_CLIENT_SECRET'))), true);
  assert.equal(serviceMountsDottedSign(envOf(fromSecret('DOTTEDSIGN_CLIENT_ID'))), false);
  assert.equal(serviceMountsDottedSign(envOf({ name: 'DOTTEDSIGN_CLIENT_ID', value: 'x' }, { name: 'DOTTEDSIGN_CLIENT_SECRET', value: 'y' })), false, '明文值不是掛載的 secret');
  assert.equal(serviceMountsDottedSign(envOf({ name: 'AUTH_SECRET', value: 'x' })), false);
  assert.equal(serviceMountsDottedSign({}), false);
});

test('assertSeedMatchesService：種子的簽署模式與示範站不一致就停', () => {
  assert.doesNotThrow(() => assertSeedMatchesService('secret-manager', true));
  assert.doesNotThrow(() => assertSeedMatchesService('off', false));
  assert.throws(() => assertSeedMatchesService('secret-manager', false), /沒有掛載點點簽金鑰.*SEED_DOTTEDSIGN=off/s);
  assert.throws(() => assertSeedMatchesService('off', true), /已掛載點點簽金鑰.*SEED_DOTTEDSIGN=secret-manager/s);
});
