// 更新看板的測試：成功才換、失敗時舊的看板一個字都不動、排程看得懂的結束碼。產生與檢查用假的程式代替，不連網、不開瀏覽器。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check, COUNTS } from './check.mjs';
import { renderProof } from './proof.mjs';
import { loadHistory, releaseLock, takeLock } from './store.mjs';
import { redactJson } from './text.mjs';
import { BUSY, DONE, FAILED, OUTPUTS, update } from './update.mjs';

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
// 整套檔案的資料夾與指到它的捷徑是該有的，其餘隱藏的都是沒收乾淨
const hidden = (dir) => readdirSync(dir).filter((f) => f.startsWith('.') && f !== '.current' && !f.startsWith('.set-'));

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

/** 外面看得到的整套檔案的內容。沒有的檔記成 null。 */
const visible = (dir) => JSON.stringify(OUTPUTS.map((f) => { try { return createHash('sha256').update(readFileSync(path.join(dir, f))).digest('hex'); } catch { return null; } }));
/** 另開一個程序跑真的 update()，在第 n 個會動到磁碟的動作出事（fixtures/crash.mjs）。 */
const crash = (dir, mode, n) => new Promise((done) => {
  const child = spawn(process.execPath, [path.join(HERE, 'fixtures/crash.mjs'), dir, mode, String(n)], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', (code, signal) => done({ code, signal, out }));
});
/** 以前更新過的看板：每個檔案都有舊的內容。linked 是已經換成捷徑的，不然是第一次改用這個做法。 */
async function oldBoard(t, linked) {
  const { dir, put } = board(t);
  for (const f of ['證明.html', 'leaks.md', 'leaks.json']) put(f, `舊的 ${f}`);
  if (linked) assert.equal((await crash(dir, 'none', 0)).code, DONE);
  return dir;
}

describe('換檔中斷與磁碟滿', { concurrency: 3 }, () => {
  for (const [linked, mode] of [[true, 'kill'], [true, 'full'], [true, 'dead'], [false, 'kill'], [false, 'full']]) {
    test(`${{ kill: '每一個寫檔動作前強制關掉', full: '從每一個寫檔動作起磁碟一直是滿的', dead: '從每一個動作起什麼都改不了' }[mode]}（${linked ? '平常' : '第一次改用捷徑'}）：看到的是整套舊的或整套新的，下一次跑完全部一致`, async (t) => {
      const start = await oldBoard(t, linked);
      const copy = () => { const dir = mkdtempSync(path.join(os.tmpdir(), 'board-')); t.after(() => rmSync(dir, { recursive: true, force: true })); cpSync(start, dir, { recursive: true, verbatimSymlinks: true }); return dir; };
      const probe = copy();
      const steps = Number((await crash(probe, 'count', 0)).out);
      assert.ok(steps > 20, `只數到 ${steps} 個動作`);
      const seen = { old: 0, new: 0 };
      const one = async (n) => {
        const dir = copy();
        const before = visible(dir);
        const r = await crash(dir, mode, n);
        if (mode === 'kill') assert.equal(r.signal, 'SIGKILL', `第 ${n} 個動作`);
        const after = visible(dir);
        // 每次更新的歷史、件數都帶這一次的代號，所以整套新的裡面全部是同一個代號
        const ids = new Set(OUTPUTS.filter((f) => f !== 'history.prev.json').map((f) => readFileSync(path.join(dir, f), 'utf8').match(/第[0-9a-f]+次/)?.[0] ?? '沒有代號'));
        if (after === before) seen.old += 1; else { assert.equal(ids.size, 1, `第 ${n} 個動作之後新舊混在一起：${[...ids]}`); seen.new += 1; }
        if (r.code === DONE) assert.notEqual(after, before, `第 ${n} 個動作：說成功就要真的換了`);
        const again = await crash(dir, 'none', 0);
        assert.equal(again.code, DONE, `第 ${n} 個動作之後，下一次要能照常更新：${again.out}`);
        const last = new Set(OUTPUTS.filter((f) => f !== 'history.prev.json').map((f) => readFileSync(path.join(dir, f), 'utf8').match(/第[0-9a-f]+次/)?.[0]));
        assert.deepEqual([...last], [again.out.match(/第[0-9a-f]+次/)[0]], '下一次跑完全部是同一次的');
      };
      const queue = Array.from({ length: steps }, (_, i) => i + 1);
      await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await one(queue.shift()); }));
      assert.ok(seen.old && seen.new, `換之前與換之後都要試到：${JSON.stringify(seen)}`);
    });
  }
});

test('留著上一套，更早的刪掉', async (t) => {
  const dir = await oldBoard(t, true);
  for (let i = 0; i < 3; i += 1) assert.equal((await crash(dir, 'none', 0)).code, DONE);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('.set-')).length, 2);
});

test('不同程序同時搶一個過期的鎖：只有一個做事，檔案是同一套', async (t) => {
  const dir = await oldBoard(t, true);
  writeFileSync(path.join(dir, '.lock'), JSON.stringify({ pid: 999999, token: 'x', at: Date.now() - 36e5 }));
  const codes = (await Promise.all(Array.from({ length: 6 }, () => crash(dir, 'slow', 0)))).map((r) => r.code).sort((a, b) => a - b);
  assert.deepEqual(codes, [BUSY, BUSY, BUSY, BUSY, BUSY, DONE]);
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
  // 設定檔寫壞、寫了會提早結束的指令：不執行它，照樣說得出原因
  for (const bad of ['REPO=(壞\n', 'exit 1\n', 'if\n', '']) { put('設定.sh', bad); assert.deepEqual([call(), call('--for-schedule')], [1, 0], bad); }
  put('設定.sh', `exit 1\nREPO='${path.join(dir, 'repo')}'\n`);
  assert.deepEqual([call(), call('--for-schedule')], [0, 1], '其他行不影響');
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

test('update.sh 自己被要求結束：排程照樣叫人，更新程式也跟著停', async (t) => {
  const { dir, put } = board(t);
  const program = path.join(dir, 'repo/scripts/workbench/update.mjs');
  mkdirSync(path.dirname(program), { recursive: true });
  copyFileSync(path.join(HERE, 'update.sh'), path.join(dir, 'update.sh'));
  put('設定.sh', `REPO=${path.join(dir, 'repo')}\n`);
  writeFileSync(program, "require('fs').writeFileSync(process.argv[3]+'/pid',String(process.pid));setTimeout(()=>process.exit(20),20000)".replace("require('fs')", "(await import('node:fs'))"));
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    rmSync(path.join(dir, 'pid'), { force: true });
    const child = spawn('sh', [path.join(dir, 'update.sh'), '--for-schedule'], { stdio: 'ignore' });
    const ended = new Promise((done) => { child.on('close', (code) => done(code)); });
    while (!existsSync(path.join(dir, 'pid')) || !read(dir, 'pid')) await new Promise((r) => { setTimeout(r, 20); });
    child.kill(signal);
    assert.equal(await ended, 0, signal);
    assert.match(read(dir, 'last-error.txt'), /被中斷/);
    assert.throws(() => process.kill(Number(read(dir, 'pid')), 0), '更新程式要跟著停');
  }
});

test('排程那一行：外層整支不見、不能執行、被強制關掉也會叫人', async (t) => {
  const { dir } = board(t);
  const script = path.join(dir, 'update.sh');
  const line = () => spawnSync('sh', ['-c', `${script} --for-schedule; [ $? -ne 1 ]`]).status;
  assert.equal(line(), 0, '不見');
  writeFileSync(script, '#!/bin/sh\nexit 1\n');
  assert.equal(line(), 0, '不能執行');
  chmodSync(script, 0o755);
  assert.equal(line(), 1, '成功才安靜');
  writeFileSync(script, '#!/bin/sh\nkill -9 $$\n');
  assert.equal(line(), 0, '被強制關掉');
});

test('一起輸出的檔案都要過個資檢查；遮過的 JSON 還讀得懂', () => {
  for (const f of ['leaks.md', 'leaks.json', 'history.json']) assert.deepEqual(failed({ files: { ...page(), [f]: '寄到 a@example.com' } }), ['沒有電子郵件、金鑰、本機路徑與個資'], f);
  const { text, found } = redactJson({ a: '在 /tmp/x"後面', b: ['a@example.com'], c: 1 });
  assert.deepEqual(JSON.parse(text), { a: '在 （已遮住）"後面', b: ['（已遮住）'], c: 1 });
  assert.deepEqual(found, { 本機路徑: 1, 電子郵件: 1 });
});
