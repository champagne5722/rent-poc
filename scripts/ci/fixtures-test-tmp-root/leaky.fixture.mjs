// test-tmp-root.test.mjs 的整合案例用：故意把暫存建在共用根目錄以外（監看的資料夾本身），檢查必須抓到。
import { mkdtempSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

test('把暫存建在共用根目錄以外', () => {
  mkdtempSync(path.join(process.env.TEST_TMP_WATCH_DIRS.split(path.delimiter)[0], 'leak-'));
});
