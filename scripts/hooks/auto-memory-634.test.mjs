// #634 的測試：被版本控制的專案設定檔關掉自動記憶，且既有的 hooks 設定還在。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const SETTINGS = '.claude/settings.json';
const load = () => fs.readFileSync(path.join(root, SETTINGS), 'utf8');

test('專案設定檔是合法的 JSON', () => {
  assert.doesNotThrow(() => JSON.parse(load()));
});

test('專案設定檔最上層的 autoMemoryEnabled 是 false', () => {
  assert.strictEqual(JSON.parse(load()).autoMemoryEnabled, false);
});

test('專案設定檔的 hooks 設定還在', () => {
  const { hooks } = JSON.parse(load());
  assert.ok(Array.isArray(hooks?.SessionStart));
  assert.ok(Array.isArray(hooks?.PreToolUse));
});
