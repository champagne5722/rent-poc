// 只給測試與演練用：在另一個程序裡跑真的 update()，讓第 n 個會動到磁碟的動作出事。
//   node crash.mjs <看板資料夾> <模式> <n> [真的輸出的資料夾]
// 模式：none 正常；count 只數有幾個動作；slow 產生器開始後先記下自己是誰、停一下才寫；kill 第 n 個動作前強制關掉自己；
//       full 從第 n 個動作起磁碟是滿的（不能再多寫，改名與刪除還可以）；dead 從第 n 個動作起什麼都改不了。
// 有給真的輸出的資料夾，就拿那一套（真的頁面）當這次產生的，不然用很小的假檔案。
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const [dir, mode, at, real] = process.argv.slice(2);
const n = Number(at);
const id = `第${randomBytes(4).toString('hex')}次`;
let count = 0;
const GROW = ['writeSync', 'writeFileSync', 'copyFileSync', 'symlinkSync', 'linkSync', 'mkdtempSync'];
const real_ = { ...fs };
for (const name of [...GROW, 'openSync', 'fsyncSync', 'renameSync', 'rmSync']) {
  fs[name] = (...args) => {
    const grows = GROW.includes(name) || (name === 'openSync' && args[1] === 'w');
    if (name !== 'openSync' || grows) {
      count += 1;
      if (mode === 'kill' && count === n) process.kill(process.pid, 'SIGKILL');
      if ((mode === 'full' && count >= n && (grows || name === 'fsyncSync')) || (mode === 'dead' && count >= n)) throw Object.assign(new Error('磁碟滿了'), { code: 'ENOSPC' });
    }
    return real_[name](...args);
  };
}
syncBuiltinESMExports();
const { DONE, update } = await import('../update.mjs');

const takenAt = new Date().toISOString();
const history = { version: 1, passed: {}, days: { [takenAt.slice(0, 10)]: { at: takenAt, states: {}, defs: {} } }, runs: [], mark: id };
const make = (stage) => {
  const write = real
    ? `for(const f of ['看板.html','leaks.md','leaks.json','history.json','summary.json'])fs.copyFileSync(${JSON.stringify(real)}+'/'+f,s+f);`
    : `for(const f of ['看板.html','leaks.md','leaks.json'])fs.writeFileSync(s+f,'新的 ${id}');fs.writeFileSync(s+'history.json',${JSON.stringify(JSON.stringify(history))});fs.writeFileSync(s+'summary.json',${JSON.stringify(JSON.stringify({ takenAt, broken: [], sources: [], counts: { mark: id } }))});`;
  const start = `const fs=require('fs');const s=${JSON.stringify(`${stage}${path.sep}`)};`;
  return {
    generate: ['-e', `${start}${mode === 'slow' ? "fs.writeFileSync(s+'writer',String(process.pid));Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500);" : ''}${write}`],
    check: ['-e', `${start}fs.writeFileSync(s+'check.json',JSON.stringify([{name:'檢查',ok:true,detail:'${id}'}]))`],
  };
};
process.exitCode = 70;
const r = await update(dir, { make });
console.log(mode === 'count' ? count : `${id} ${r.text}`);
process.exitCode = r.code;
if (mode === 'none' && r.code !== DONE) console.log(r.text);
