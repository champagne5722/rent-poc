// 看板資料夾的讀寫：寫到一半被中斷不會留下半份檔案；同時跑兩次時只有一次做事；歷史壞了有上一份可以接。只用 Node 內建的功能。
import { spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeSync } from 'node:fs';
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

/**
 * 同時只有一個在更新。拿到回傳開著的檔案編號，別人正在用回傳 null。
 * 鎖由作業系統保管（flock），跟著「開著的檔案」走，不看鎖檔裡寫什麼、也不看它多舊：拿著它的程序全部結束，鎖就自動放開，被強制關掉也一樣。
 * 會寫檔的子程序要一起拿著這個編號，這樣主程式先死了、子程序還在寫的時候，別人拿不到。鎖檔一直留著，不搬也不刪。
 */
export function takeLock(file) {
  const fd = openSync(file, 'a');
  // Node 沒有這個功能，借系統的指令替這個開著的檔案上鎖。指令結束後鎖還在，因為檔案還開著
  const [tool, args, busy] = process.platform === 'darwin' ? ['/usr/bin/lockf', ['-s', '-t', '0', '3'], 75] : ['flock', ['-n', '3'], 1];
  const { status } = spawnSync(tool, args, { stdio: ['ignore', 'ignore', 'ignore', fd], timeout: 10_000 });
  if (status === 0) return fd;
  closeSync(fd);
  if (status === busy) return null;
  throw new Error('沒辦法上鎖');
}

// 每次更新的整套檔案放在自己的資料夾（.set-…）。CURRENT 是指到現在這一套的捷徑，外面看到的每個檔名都是「CURRENT 裡的那個檔」的捷徑。
// 換上新的一套就是換 CURRENT 這一個捷徑，一個動作，所以任何時候中斷，看到的不是整套舊的就是整套新的，不用復原。
export const CURRENT = '.current';
const SET = '.set-';
const isLink = (file) => Boolean(lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink());
const flush = (file) => { const fd = openSync(file, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } };

/** 建一個捷徑，已經有同名的檔就蓋過去。先建在旁邊再換名字，中間不會有檔案不見的時候。 */
function point(target, file) {
  if (isLink(file) && readlinkSync(file) === target) return;
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.new`);
  rmSync(temp, { force: true });
  try { symlinkSync(target, temp); renameSync(temp, file); } catch (error) { rmSync(temp, { force: true }); throw error; }
}

/** 旁邊做好的一整套（stage，在 dir 裡面）換上去。names 是外面看得到的檔名。舊的那一套留著，再更早的刪掉。 */
export function publish(dir, stage, names) {
  const at = (name) => path.join(dir, name);
  // 先確定整套都寫進磁碟：滿了會在這裡停，外面還沒動過
  for (const name of names) flush(path.join(stage, name));
  flush(stage);
  // 第一次用這個做法，或有人放了真的檔案進來：現在看得到的先照原樣收成一套。內容一樣，換成捷徑前後看到的相同
  if (!isLink(at(CURRENT)) || names.some((name) => existsSync(at(name)) && !isLink(at(name)))) {
    const first = mkdtempSync(at(SET));
    for (const name of names) if (existsSync(at(name))) { copyFileSync(at(name), path.join(first, name)); flush(path.join(first, name)); }
    point(path.basename(first), at(CURRENT));
  }
  for (const name of names) point(path.join(CURRENT, name), at(name));
  const before = readlinkSync(at(CURRENT));
  const now = `${SET}${path.basename(stage).replace(/^.*-/, '')}`;
  renameSync(stage, at(now));
  try { point(now, at(CURRENT)); } catch (error) { rmSync(at(now), { recursive: true, force: true }); throw error; }
  // 已經換好了。清不掉更早的只是多占一點空間，不算失敗
  try { for (const f of readdirSync(dir)) if (f.startsWith(SET) && f !== now && f !== before) rmSync(at(f), { recursive: true, force: true }); } catch { /* 下一次再清 */ }
}
