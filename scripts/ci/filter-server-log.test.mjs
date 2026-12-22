import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterServerLog } from '../e2e/filter-server-log.mjs';

const LOG = [
  ' ✓ Ready in 300ms',
  '[mailer:log] login_code -> lin.zhiming@example.com | 登入驗證碼',
  '您的驗證碼是 482913，10 分鐘內有效。',
  '請勿轉寄。',
  ' POST /api/auth/verify 200 in 12ms',
  'Error: 連線中斷',
  '    at query (db.js:1:1)',
].join('\n');

test('濾掉 [mailer:log] 那一行與信件內文，其餘保留', () => {
  const out = filterServerLog(LOG);
  assert.doesNotMatch(out, /mailer:log|482913|請勿轉寄|驗證碼是/);
  assert.match(out, /Ready in 300ms/);
  assert.match(out, /POST \/api\/auth\/verify 200/);
  assert.match(out, /Error: 連線中斷/);
  assert.match(out, /at query/);
});

test('其他地方出現的 6 位數字（可能是驗證碼）一律遮掉', () => {
  assert.equal(filterServerLog('code 123456 sent'), 'code ****** sent');
  assert.equal(filterServerLog('port 3410 id 1234567'), 'port 3410 id 1234567');
});

test('沒有信件的 log 原樣保留', () => {
  assert.equal(filterServerLog('a\nb'), 'a\nb');
});
