// 更新看板的測試：成功才換、失敗時舊的看板一個字都不動、排程看得懂的結束碼。產生與檢查用假的程式代替，不連網、不開瀏覽器。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check, COUNTS } from './check.mjs';
import { renderProof } from './proof.mjs';
import { loadHistory, publish, releaseLock, takeLock, writeSafely } from './store.mjs';
import { BUSY, DONE, FAILED, update } from './update.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const T1 = '2026-12-28T10:00:00.000Z';
const T2 = '2026-12-28T11:00:00.000Z';
const counts = Object.fromEntries(Object.keys(COUNTS).map((k) => [k, 100]));
const history = (at) => ({ version: 1, passed: { 'F01-1/E01': { rev: 1, at: T1 } }, days: { [at.slice(0, 10)]: { at, states: { 'F01-1': 'can' }, defs: {} } }, runs: [] });
const read = (dir, name) => readFileSync(path.join(dir, name), 'utf8');

function board(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'board-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, text) => writeFileSync(path.join(dir, name), typeof text === 'string' ? text : JSON.stringify(text));
  put('需求清單.json', { features: [] }); put('現在的狀況.json', {}); put('看板.html', '舊的看板'); put('history.json', history(T1)); put('上次成功.json', { takenAt: T1, counts });
  return { dir, put };
}

/** 假的產生器與檢查。generate、checking 是它們結束前要多做的事（一段程式）。 */
const fake = ({ generate = '', checking = '', passed = true } = {}) => (stage) => {
  const start = `const fs=require('fs');const w=(n,x)=>fs.writeFileSync(${JSON.stringify(stage)}+'/'+n,typeof x==='string'?x:JSON.stringify(x));`;
  const summary = { takenAt: T2, broken: [], sources: [{ name: '工作紀錄', ok: true, at: T2 }], counts };
  return {
    generate: ['-e', `${start}w('看板.html','新的看板');w('history.json',${JSON.stringify(history(T2))});w('leaks.md','漏接');w('leaks.json','{}');const summary=${JSON.stringify(summary)};${generate};w('summary.json',summary);`],
    check: ['-e', `${start}${checking};w('check.json',[{name:'件數合理',ok:${passed},detail:'票從 100 變成 40'}]);process.exitCode=${passed ? 0 : 1};`],
  };
};
const hidden = (dir) => readdirSync(dir).filter((f) => f.startsWith('.'));

test('成功：看板、證明、歷史、漏接一起換上去，舊的錯誤訊息清掉，沒有留下半成品', async (t) => {
  const { dir, put } = board(t);
  put('last-error.txt', '上一次的錯');
  const r = await update(dir, { make: fake() });
  assert.equal(r.code, DONE, r.text);
  assert.equal(read(dir, '看板.html'), '新的看板');
  assert.match(read(dir, '證明.html'), /件數合理/);
  assert.equal(JSON.parse(read(dir, '上次成功.json')).takenAt, T2);
  assert.deepEqual(JSON.parse(read(dir, 'history.prev.json')), history(T1), '上一份歷史留著');
  assert.equal(existsSync(path.join(dir, 'last-error.txt')), false);
  assert.deepEqual(hidden(dir), []);
});

test('任何一步失敗：看板與歷史原封不動，原因寫成一句話', async (t) => {
  const cases = [
    ['來源讀不到', fake({ generate: "summary.broken=[{name:'工作紀錄',error:'連不上網路'}];process.exitCode=2" }), null, /有資料讀不到：工作紀錄（連不上網路）/],
    ['產生器自己說明原因', fake({ generate: "console.error('沒有產生：清單有兩個 F01');process.exit(1)" }), null, /產生器出錯：清單有兩個 F01/],
    ['產生器當掉', fake({ generate: 'process.kill(process.pid,"SIGKILL")' }), null, /產生器出錯，沒有跑完/],
    ['產生器什麼都沒做就結束', () => ({ generate: ['-e', ''], check: ['-e', ''] }), null, /產生器出錯，沒有跑完/],
    ['產生器卡住', fake({ generate: 'while(true);' }), { all: 5000, generate: 300, check: 1000 }, /等太久/],
    ['檢查不過', fake({ passed: false }), null, /檢查不過：件數合理（票從 100 變成 40）/],
    ['檢查什麼都沒寫就結束', fake({ checking: 'process.exit(0)' }), null, /檢查程式出錯/],
  ];
  await Promise.all(cases.map(async ([name, make, limits, want]) => {
    const { dir } = board(t);
    const before = read(dir, 'history.json');
    const r = await update(dir, { make, ...(limits ? { limits } : {}) });
    assert.equal(r.code, FAILED, name);
    assert.equal(read(dir, '看板.html'), '舊的看板', name);
    assert.equal(read(dir, 'history.json'), before, name);
    const error = read(dir, 'last-error.txt');
    assert.match(error, want, name);
    assert.equal(error.trim().split('\n').length, 1, `${name}：只有一句`);
    assert.deepEqual(hidden(dir), [], name);
  }));
});

test('錯誤訊息不帶出本機路徑與金鑰', async (t) => {
  const { dir } = board(t);
  await update(dir, { make: fake({ generate: "console.error('沒有產生：讀不到 /Users/someone/x 用 ghp_'+'a'.repeat(30));process.exit(1)" }) });
  assert.match(read(dir, 'last-error.txt'), /讀不到/);
  assert.doesNotMatch(read(dir, 'last-error.txt') + read(dir, '更新紀錄.jsonl'), /someone|ghp_/);
});

test('換到一半寫不進去：已經換的都換回原本的', async (t) => {
  for (const stopAt of ['history.json', '證明.html', '看板.html']) {
    const { dir } = board(t);
    const before = read(dir, 'history.json');
    const put = (file, text) => { if (path.basename(file) === stopAt) throw Object.assign(new Error('滿了'), { code: 'ENOSPC' }); writeSafely(file, text); };
    assert.equal((await update(dir, { make: fake(), put })).code, FAILED, stopAt);
    assert.equal(read(dir, '看板.html'), '舊的看板', stopAt);
    assert.equal(read(dir, 'history.json'), before, stopAt);
    assert.equal(existsSync(path.join(dir, '證明.html')), false, stopAt);
  }
});

test('換到一半被強制關掉：看板還是完整的舊檔，歷史讀得懂，下一次照常更新', async (t) => {
  await Promise.all([1, 2, 3].map(async (n) => {
    const { dir } = board(t);
    const files = [['history.json', JSON.stringify(history(T2))], ['證明.html', '新'], ['看板.html', '新的看板']];
    const code = `import{publish,writeSafely,takeLock}from${JSON.stringify(path.join(HERE, 'store.mjs'))};takeLock(${JSON.stringify(path.join(dir, '.lock'))});let n=0;publish(${JSON.stringify(dir)},${JSON.stringify(files)},(f,x)=>{n+=1;if(n===${n})process.kill(process.pid,'SIGKILL');writeSafely(f,x)})`;
    assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', code]).signal, 'SIGKILL');
    assert.equal(read(dir, '看板.html'), '舊的看板');
    assert.equal(loadHistory(dir, true).from, 'now');
    assert.equal((await update(dir, { make: fake() })).code, DONE, '死掉的程序留下的鎖要能接手');
  }));
});

test('同時跑：只有一個做事，另外的不動任何檔案', async (t) => {
  const { dir } = board(t);
  const slow = fake({ generate: 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,400)' });
  const codes = (await Promise.all([1, 2, 3].map(() => update(dir, { make: slow })))).map((r) => r.code).sort((a, b) => a - b);
  assert.deepEqual(codes, [BUSY, BUSY, DONE]);
  assert.equal(existsSync(path.join(dir, 'last-error.txt')), false, '讓出來不算失敗');
  assert.deepEqual(hidden(dir), []);
});

test('鎖：拿著的人還在就等，放太久或寫壞了就接手，不是自己的不能放', (t) => {
  const { dir } = board(t);
  const lock = path.join(dir, '.lock');
  const token = takeLock(lock);
  assert.ok(token);
  assert.equal(takeLock(lock), null);
  assert.ok(takeLock(lock, { now: Date.now() + 6 * 60_000 }), '超過五分鐘，遠大於一次更新的上限');
  releaseLock(lock, token);
  assert.ok(existsSync(lock));
  writeFileSync(lock, '{"pid":');
  assert.ok(takeLock(lock));
});

test('歷史檔壞了接上一份；兩份都壞就停下來，不拿空的蓋掉', async (t) => {
  const { dir, put } = board(t);
  put('history.prev.json', history(T1)); put('history.json', JSON.stringify(history(T2)).slice(0, 40));
  assert.equal((await update(dir, { make: fake() })).code, DONE);
  assert.match(read(dir, '更新紀錄.jsonl'), /接上一份/);
  put('history.json', ''); put('history.prev.json', '{');
  assert.equal((await update(dir, { make: fake() })).code, FAILED);
  assert.match(read(dir, 'last-error.txt'), /歷史檔和它的上一份都讀不懂/);
  assert.equal(read(dir, 'history.prev.json'), '{', '壞掉的檔留著給人看');
  assert.equal(loadHistory(mkdtempSync(path.join(dir, 'x')), false).from, 'none', '第一次沒有歷史是正常的');
});

test('人寫的兩個檔不見或寫壞：說得出是哪一個', async (t) => {
  const { dir, put } = board(t);
  put('現在的狀況.json', '{"at":');
  await update(dir, { make: fake() });
  assert.match(read(dir, 'last-error.txt'), /「現在的狀況.json」讀不懂/);
  rmSync(path.join(dir, '需求清單.json'));
  await update(dir, { make: fake() });
  assert.match(read(dir, 'last-error.txt'), /找不到「需求清單.json」/);
});

test('update.sh：排程的結束碼是反的，更新程式自己掛掉也要叫人', (t) => {
  const { dir, put } = board(t);
  const program = path.join(dir, 'repo/scripts/workbench/update.mjs');
  mkdirSync(path.dirname(program), { recursive: true });
  copyFileSync(path.join(HERE, 'update.sh'), path.join(dir, 'update.sh'));
  chmodSync(path.join(dir, 'update.sh'), 0o755);
  const call = (...args) => spawnSync(path.join(dir, 'update.sh'), args, { encoding: 'utf8', cwd: '/' }).status;
  put('設定.sh', `REPO="${path.join(dir, 'repo')}"\n`);
  // [更新程式怎麼結束, 平常的結束碼, 排程的結束碼]
  const ends = [['process.exit(20)', 0, 1], ['process.exit(3)', 3, 1], ['process.exit(10)', 1, 0], ['process.exit(1)', 1, 0], ['', 1, 0], ['process.kill(process.pid,"SIGKILL")', 1, 0], ['這不是程式(', 1, 0]];
  for (const [end, normal, schedule] of ends) {
    writeFileSync(program, end);
    assert.deepEqual([call(), call('--for-schedule')], [normal, schedule], end || '什麼都沒做就結束');
  }
  assert.match(read(dir, 'last-error.txt'), /沒有跑完就結束了（結束碼 1）/);
  writeFileSync(program, 'console.log(process.argv.slice(4).join("|"));process.exit(20)');
  assert.equal(spawnSync(path.join(dir, 'update.sh'), ['--accept-smaller', '--for-schedule', 'a b'], { encoding: 'utf8' }).stdout.trim(), '--accept-smaller|a b', '其他參數原樣交過去');
  put('設定.sh', 'REPO=/沒有這個地方\n');
  assert.deepEqual([call(), call('--for-schedule')], [1, 0]);
  assert.match(read(dir, 'last-error.txt'), /找不到更新程式/);
  rmSync(path.join(dir, '設定.sh'));
  assert.deepEqual([call(), call('--for-schedule')], [1, 0], '沒有設定檔');
});

const ability = (id, kind) => ({ id, scope: 'owner', gate: { kind, ok: kind === 'can', brief: '' } });
const data = (over = {}) => ({ takenAt: T2, features: [{ abilities: [ability('A', 'todo'), ability('B', 'can')] }], scopes: { owner: { name: '屋主第一版', total: 2, kinds: { todo: 1, can: 1 } } }, ...over });
const page = (over) => ({ '看板.html': `<html><script type="application/json" id="board-data">${JSON.stringify(data(over))}</script></html>` });
const failed = (opts) => check({ files: page(), counts, previous: { takenAt: T1, counts }, history: history(T2), oldHistory: history(T1), ...opts }).results.filter((r) => !r.ok).map((r) => r.name);

test('檢查：正常的過；少一大半、帶個資、對不起來、變舊、歷史變少的都不過', () => {
  assert.deepEqual(failed({}), []);
  assert.deepEqual(failed({ counts: { ...counts, tickets: 40 } }), ['件數合理']);
  assert.deepEqual(failed({ counts: { ...counts, tickets: 40 }, acceptSmaller: true }), [], '人說過可以少，放行一次');
  assert.deepEqual(failed({ counts: { ...counts, needs: 0 }, acceptSmaller: true }), ['件數合理'], '0 不放行');
  for (const bad of ['a@example.com', '/Users/someone/x', `ghp_${'a'.repeat(30)}`]) assert.deepEqual(failed({ files: page({ note: bad }) }), ['沒有電子郵件、金鑰、本機路徑與個資']);
  assert.deepEqual(failed({ files: page({ scopes: { owner: { name: '屋主第一版', total: 2, kinds: { todo: 2 } } } }) }), ['總數和逐件數出來的相同']);
  assert.deepEqual(failed({ files: page({ takenAt: '2026-12-28T09:00:00.000Z' }) }), ['資料比現在看板上的新']);
  assert.deepEqual(failed({ history: { ...history(T2), passed: {} } }), ['歷史沒有變少']);
  assert.deepEqual(failed({ files: { '看板.html': page()['看板.html'].slice(0, 60) } }), ['看板的檔案完整']);
});

test('證明頁：寫的是這次的結果，讀來的字不會變成網頁的一部分', () => {
  const html = renderProof({ summary: { takenAt: T2, counts, sources: [{ name: '<b>粗', at: T2 }] }, previous: null, checks: [{ name: '件數合理', ok: true, detail: '100' }], designProof: '證明-第十一輪.html' });
  assert.match(html, /12\/28 19:00/);
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, /<a href="[^"]+\.html">/);
});

test('換上去的順序：看板排最後，它換了才算更新完成', (t) => {
  const { dir } = board(t);
  const order = [];
  publish(dir, [['a', '1'], ['看板.html', '2']], (f, x) => { order.push(path.basename(f)); writeSafely(f, x); });
  assert.deepEqual(order, ['a', '看板.html']);
});
