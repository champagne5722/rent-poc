// 看板資料夾的讀寫：寫到一半被中斷不會留下半份檔案；同時跑兩次時只有一次做事；歷史壞了有上一份可以接。只用 Node 內建的功能。
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';

/** 先完整寫進旁邊的暫存檔、確定進了磁碟，再換名字。任何時候讀到的都是完整的舊檔或完整的新檔。 */
export function writeSafely(file, text) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.new`);
  try {
    const fd = openSync(temp, 'w');
    try { const data = Buffer.from(text); for (let at = 0; at < data.length;) at += writeSync(fd, data, at); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, file);
  } catch (error) { rmSync(temp, { force: true }); throw error; }
}

const parse = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
export const isHistory = (h) => isObject(h) && isObject(h.passed) && isObject(h.days) && Object.values(h.days).every((d) => d?.at && isObject(d.states));

/** 歷史檔。讀不懂就接上一份；兩份都不能用而以前更新過，就停下來，不拿空的歷史蓋掉。from：now、previous、none（第一次）。 */
export function loadHistory(dir, usedBefore) {
  const files = ['history.json', 'history.prev.json'].map((f) => path.join(dir, f));
  const [now, previous] = files.map(parse);
  if (isHistory(now)) return { history: now, from: 'now' };
  if (isHistory(previous)) return { history: previous, from: 'previous' };
  if (usedBefore || files.some(existsSync)) throw new Error('歷史檔和它的上一份都讀不懂，要人來看');
  return { history: null, from: 'none' };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** 拿到鎖回傳代號，別人正在用回傳 null。拿鎖的程序已經不在，或拿超過 maxAge（遠大於一次更新的上限），就當成上一次被中斷，接手。 */
export function takeLock(file, { maxAge = 5 * 60_000, now = Date.now() } = {}) {
  const token = randomUUID();
  const mine = `${file}.${token}`;
  writeSafely(mine, JSON.stringify({ pid: process.pid, token, at: now }));
  try {
    for (let n = 0; n < 5; n += 1) {
      // link 在目標已存在時會失敗，所以同時來兩個只有一個成功，而且鎖的內容一定完整
      try { linkSync(mine, file); return token; } catch (error) { if (error.code !== 'EEXIST') throw error; }
      const held = parse(file);
      if (held && alive(held.pid) && Math.abs(now - held.at) < maxAge) return null;
      const aside = `${mine}.old`;
      try { renameSync(file, aside); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      const moved = parse(aside);
      // 移開的不是剛才判斷過期的那一個：別人剛接手，還給他
      if (moved?.token !== held?.token) { try { linkSync(aside, file); } catch { /* 又有新的人拿了 */ } rmSync(aside, { force: true }); return null; }
      rmSync(aside, { force: true });
    }
    return null;
  } finally { rmSync(mine, { force: true }); }
}
export const holdsLock = (file, token) => parse(file)?.token === token;
export function releaseLock(file, token) { if (holdsLock(file, token)) rmSync(file, { force: true }); }

/**
 * 把旁邊做好的檔案換上去。files 是 [檔名, 內容]，最後一個是看板：它換了才算更新完成。
 * 前面任何一個換到一半失敗，已經換的都換回原本的，錯誤照樣丟出去。
 */
export function publish(dir, files, write = writeSafely) {
  const before = files.map(([name]) => { const f = path.join(dir, name); return existsSync(f) ? readFileSync(f) : null; });
  let done = 0;
  try {
    for (const [name, text] of files) { write(path.join(dir, name), text); done += 1; }
  } catch (error) {
    for (let i = 0; i < done; i += 1) { const f = path.join(dir, files[i][0]); if (before[i] === null) rmSync(f, { force: true }); else writeSafely(f, before[i]); }
    throw error;
  }
}
