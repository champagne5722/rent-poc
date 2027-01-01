// 只給測試用：2026-12-29 盲審退回的舊鎖，照原樣留著。它看檔案多舊決定能不能接手，三個程序交錯時會有兩個都拿到。
// 測試用它確認「重現那個順序」的方法真的抓得到，不是剛好沒發生。正式的鎖在 ../store.mjs。
import { randomUUID } from 'node:crypto';
import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const parse = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** 拿到鎖回傳代號，別人正在用回傳 null。拿鎖的程序已經不在，或拿超過 maxAge（遠大於一次更新的上限），就當成上一次被中斷，接手。 */
export function takeLock(file, { maxAge = 5 * 60_000, now = Date.now() } = {}) {
  const token = randomUUID();
  const mine = `${file}.${token}`;
  writeFileSync(mine, JSON.stringify({ pid: process.pid, token, at: now }));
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
