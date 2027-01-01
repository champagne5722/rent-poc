// 更新看板的測試：換檔中斷、磁碟滿、同時搶鎖。每一種都另開程序真的跑，比較慢，所以自己一個檔，和其他測試並行。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crash, oldBoard, visible } from './fixtures/board.mjs';
import { BUSY, DONE, OUTPUTS } from './update.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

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

test('鎖：甲停在半路、乙接手、甲繼續、丙再來，每一種停法都最多一個拿到；舊的寫法會有兩個', () => {
  const play = (file) => JSON.parse(spawnSync(process.execPath, [path.join(HERE, 'fixtures/interleave.mjs'), path.join(HERE, file)], { encoding: 'utf8' }).stdout);
  const old = play('fixtures/old-lock.mjs');
  assert.equal(old.most, 2, '這個方法要抓得到舊的寫法');
  assert.match(old.worst, /甲停在 renameSync 前，乙來；.+丙來：乙、丙都拿到/);
  const now = play('store.mjs');
  assert.ok(now.orders > 5, `只試了 ${now.orders} 種`);
  assert.deepEqual([now.most, now.none, now.worst], [1, 0, null], '最多一個，而且一定有一個拿得到');
});

test('六個程序同時來，上次留下的鎖檔還在：只有一個做事', async (t) => {
  const dir = await oldBoard(t, true);
  writeFileSync(path.join(dir, '.update.lock'), '上次留下的');
  const codes = (await Promise.all(Array.from({ length: 6 }, () => crash(dir, 'slow', 0)))).map((r) => r.code).sort((a, b) => a - b);
  assert.deepEqual(codes, [BUSY, BUSY, BUSY, BUSY, BUSY, DONE]);
});

test('主程式被強制關掉、子程序還在寫：別人拿不到鎖；子程序一結束就拿得到，不用等', async (t) => {
  const dir = await oldBoard(t, true);
  const before = visible(dir);
  const main = spawn(process.execPath, [path.join(HERE, 'fixtures/crash.mjs'), dir, 'slow', '0'], { stdio: 'ignore' });
  const gone = new Promise((done) => { main.on('close', done); });
  let writer = 0;
  while (!writer) {
    await new Promise((r) => { setTimeout(r, 10); });
    for (const f of readdirSync(dir)) if (f.startsWith('.staging-')) try { writer = Number(readFileSync(path.join(dir, f, 'writer'), 'utf8')); } catch { /* 還沒寫 */ }
  }
  main.kill('SIGKILL');
  await gone;
  const writing = () => { try { process.kill(writer, 0); return true; } catch { return false; } };
  const blocked = await crash(dir, 'none', 0);
  assert.ok(writing(), '這時候子程序要還在寫，才算試到');
  assert.equal(blocked.code, BUSY);
  assert.equal(visible(dir), before);
  while (writing()) await new Promise((r) => { setTimeout(r, 20); });
  assert.equal((await crash(dir, 'none', 0)).code, DONE);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('.staging-')), [], '留下的半成品清掉了');
});
