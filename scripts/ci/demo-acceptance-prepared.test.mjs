// 部署後驗收「要先備起點」的幾項（#1774）：畫面上的字與種子的值對得上、示範站的驗收不帶「故意改壞」、資料用完判失敗。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHECKS, ORG_NAMES, PREPARED_ACCOUNTS, PROPERTY, preparedAcceptance, saleBuildingNo, UI } from './demo-acceptance-prepared.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

const sources = (dir) =>
  readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(ROOT, path)).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [read(path)] : [];
  });

test('畫面上的字都找得到（畫面改字時這裡會失敗）', () => {
  const all = sources('src').join('\n');
  const strings = Object.values(UI).flatMap((group) => Object.values(group));
  // 畫面上組出來的字：原始碼裡是樣板，改比對樣板的各段
  const composed = {
    [UI.holdover.master]: ['不能${action}', "'包租給業者'"],
    [UI.review.seq]: ['`第 ${n} 列的登記次序`'],
    [UI.review.holder]: ['`第 ${n} 列的遮罩姓名`'],
  };
  const missing = strings.filter((s) => !(composed[s] ?? [s]).every((part) => all.includes(part)));
  assert.deepEqual(missing, []);
});

test('帳號、組織名稱與物件地址和種子一致', () => {
  const seed = read('src/lib/demo-seed/mock-data/seed/acceptance-prepared.ts');
  for (const email of Object.values(PREPARED_ACCOUNTS)) assert.ok(seed.includes(`'${email}'`), email);
  for (const name of Object.values(ORG_NAMES)) assert.ok(seed.includes(`'${name}'`), name);
  for (const part of Object.values(PROPERTY)) assert.ok(seed.includes(`'${part.replace('和平東路三段 ', '')}'`), part);
});

test('示範站的驗收登記了這幾項，而且不帶 broken', () => {
  const script = read('scripts/ci/demo-acceptance.mjs');
  const call = script.match(/await preparedAcceptance\(\{[^;]*\);/)?.[0] ?? '';
  assert.ok(call, '驗收腳本沒有呼叫 preparedAcceptance');
  assert.ok(!call.includes('broken'));
  assert.match(script, /Object\.assign\(ACCOUNTS, PREPARED_ACCOUNTS\)/);
});

test('檢查名稱各帶一個需求例子編號，不重複', () => {
  const names = Object.values(CHECKS);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(name, /（F\d{2}-C\d{2}-E\d{2}）$/);
});

test('建號：10000 到 89999，避開種子用的 98 開頭', () => {
  for (const now of [0, 79_999_000, 80_000_000, Date.now()]) {
    const n = Number(saleBuildingNo(now));
    assert.ok(n >= 10000 && n <= 89999, String(n));
  }
});

test('起點資料不在時每一項都判失敗，不略過', async () => {
  const names = [];
  const messages = [];
  const page = { goto: async () => {}, locator: () => ({ first: () => ({ waitFor: async () => {} }) }), context: () => ({}) };
  await preparedAcceptance({
    check: async (name, fn) => {
      names.push(name);
      await fn().then(
        (outcome) => messages.push(`通過 ${name} ${JSON.stringify(outcome)}`),
        (error) => messages.push(error.message),
      );
    },
    login: async () => {},
    sessions: new Proxy({}, { get: () => ({ page }) }),
    get: async () => ({ status: 200, body: { data: [] } }),
    newContext: async () => {
      throw new Error('不應該走到');
    },
    origin: 'http://127.0.0.1:1',
    remaining: {},
  });
  assert.equal(names.length, Object.keys(CHECKS).length);
  assert.deepEqual(messages.filter((m) => m.startsWith('通過')), []);
});
