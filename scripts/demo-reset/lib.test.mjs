import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertWipeConfirmed, dbNameOf, diffCounts, formatCounts, parseCounts, redactSecrets, restoreHints, withCredentials, withDatabase } from './lib.mjs';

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

test('restoreHints 依失敗階段回傳不同的還原方法，清空前不需要還原資料', () => {
  const before = restoreHints('verify', { backupDir: '/b', dbName: 'rentpoc' });
  assert.match(before, /沒有清空/);
  assert.ok(!/pg_restore/.test(before));
  const after = restoreHints('migrate', { backupDir: '/b', dbName: 'rentpoc' });
  assert.match(after, /已清空/);
  assert.match(after, /pg_restore/);
  assert.match(after, /\/b\/rentpoc\.dump/);
  assert.match(after, /gcloud sql backups restore/);
  assert.match(after, /restore-backup\.sh --backup-dir "\/b" --confirm-wipe rentpoc/);
});

test('restoreHints 的 resume 階段：新版已建好，只要恢復排程，不叫人還原備份', () => {
  const text = restoreHints('resume', { backupDir: '/b', dbName: 'rentpoc' });
  assert.match(text, /恢復排程/);
  assert.ok(!/pg_restore/.test(text));
});
