// 更新看板，一次做完：抓最新的狀態、產在旁邊、檢查、一次換上去。任何一步失敗，舊的看板原封不動。
//   node scripts/workbench/update.mjs --board <看板資料夾> [--accept-smaller]
// 平常不直接叫這一支，叫看板資料夾裡的 update.sh（這個資料夾的 update.sh 的複本）：這支自己掛掉時，要由外面那層發現。
// 換的方式：整套檔案做好在旁邊，最後只換一個捷徑（store.mjs 的 publish），所以看到的不是整套舊的就是整套新的。
// 看板資料夾要先有：需求清單.json、現在的狀況.json（人寫的，這裡只讀）。其餘由這裡產生：
//   看板.html、證明.html、leaks.md 與 leaks.json（漏接）、history.json 與它的上一份、上次成功.json、更新紀錄.jsonl、last-error.txt（失敗才有，成功就刪掉）。
// --accept-smaller：清單真的刪減很多時，用這個讓「件數合理」放行一次。
// 結束碼：20 換上去了（不用 0：什麼都沒做就結束的程式也是 0）；3 另一次更新正在跑，這次沒做；10 失敗，原因在 last-error.txt；其他是這支程式自己壞了。
import { spawn } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { STALE_HOURS } from './config.mjs';
import { loadHistory, publish, takeLock, writeSafely } from './store.mjs';
import { redact } from './text.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DONE = 20;
export const BUSY = 3;
export const FAILED = 10;
const LIMITS = { all: 100_000, generate: 75_000, check: 50_000 };
const STAGE = '.staging-';
// 一起換上去的整套。上次成功的時間也在裡面，和看板同一刻換
export const OUTPUTS = ['看板.html', '證明.html', 'leaks.md', 'leaks.json', 'history.json', 'history.prev.json', '上次成功.json'];

/** 可以直接給人看的原因。其他的錯一律寫成「更新程式出錯」，細節放紀錄。 */
class Reason extends Error {}

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const readOr = (file, other) => { try { return read(file); } catch { return other; } };
const clock = (iso) => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hourCycle: 'h23', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)).replace(/\s/g, ' ');

const steps = (stage, dir, acceptSmaller) => ({
  generate: [path.join(HERE, 'generate.mjs'), '--out', path.join(stage, '看板.html'), '--needs', path.join(dir, '需求清單.json'), '--note', path.join(dir, '現在的狀況.json'), '--history', path.join(stage, 'history.json'), '--leaks', path.join(stage, 'leaks.md'), '--summary', path.join(stage, 'summary.json')],
  check: [path.join(HERE, 'check.mjs'), '--stage', stage, '--previous', path.join(dir, '上次成功.json'), '--old-history', path.join(stage, 'history.before.json'), ...(acceptSmaller ? ['--accept-smaller'] : [])],
});

const stop = (child) => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 已經結束 */ } };

/** 另開一個程序做一步：它當掉、卡住或吃光記憶體，都不會拖垮更新本身。超過時間連它開的程序一起停掉。lock 交給它一起拿著：它還在寫的時候，別人拿不到鎖。 */
function run(args, ms, children, lock) {
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe', lock] });
    children.add(child);
    let out = '';
    let late = false;
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (t) => { out = (out + t).slice(-4000); });
    const timer = setTimeout(() => { late = true; stop(child); }, Math.max(ms, 1));
    const end = (code) => { clearTimeout(timer); children.delete(child); done({ code, out, late }); };
    child.on('error', () => end(-1)).on('close', end);
  });
}

function needFile(dir, name) {
  const file = path.join(dir, name);
  if (!existsSync(file)) throw new Reason(`找不到「${name}」`);
  try { read(file); } catch { throw new Reason(`「${name}」讀不懂，格式壞了`); }
}

/** 更新一次。make 換掉產生與檢查的指令，只給測試用。 */
export async function update(dir, { acceptSmaller = false, make = steps, limits = LIMITS } = {}) {
  const started = Date.now();
  const at = (name) => path.join(dir, name);
  const errorFile = at('last-error.txt');
  const logFile = at('更新紀錄.jsonl');
  const left = () => started + limits.all - Date.now();
  const runs = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
  const log = (entry) => writeSafely(logFile, `${[...runs().slice(-299), { at: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 100) / 10, ...entry }].map((r) => JSON.stringify(r)).join('\n')}\n`);

  const lock = takeLock(at('.update.lock'));
  if (lock === null) {
    const last = readOr(at('上次成功.json'), null)?.takenAt;
    if (!last || Date.now() - Date.parse(last) < STALE_HOURS * 36e5) return { code: BUSY, text: '另一次更新正在跑，這次不做。' };
    // 讓開是安靜的。前一次卡住不結束時，每一次都讓開就沒有人會知道，所以看板過期了就改成叫人
    const text = `${clock(new Date().toISOString())} 沒有更新：前一次更新一直沒有結束，看板已經超過 ${STALE_HOURS} 小時沒更新。看板留著 ${clock(last)} 那一份。`;
    writeSafely(errorFile, `${text}\n`);
    return { code: FAILED, text };
  }
  const children = new Set();
  const stopAll = () => { for (const c of children) stop(c); };
  let stage = null;
  let cut = null;
  const onSignal = () => { cut = new Reason('更新到一半被中斷'); stopAll(); };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, onSignal);
  let detail = '';
  try {
    // 被強制關掉的那幾次留下的半成品：從來沒有換上去。拿到鎖就代表寫它的程序都結束了，可以清。
    // 寫錯誤原因的暫存檔不用鎖，所以放超過五分鐘才清；舊版的鎖檔也順便收掉
    const stray = (f) => f.startsWith(STAGE) || (/^\..+\.new$|^\.lock(?:\.|$)/.test(f) && Date.now() - lstatSync(at(f), { throwIfNoEntry: false })?.mtimeMs > 5 * 60_000);
    for (const f of readdirSync(dir)) if (stray(f)) rmSync(at(f), { recursive: true, force: true });
    for (const f of ['需求清單.json', '現在的狀況.json']) needFile(dir, f);
    const previous = readOr(at('上次成功.json'), null);
    let old;
    try { old = loadHistory(dir, Boolean(previous)); } catch (error) { throw new Reason(error.message); }

    stage = mkdtempSync(at(STAGE));
    for (const f of old.history ? ['history.json', 'history.before.json'] : []) writeFileSync(path.join(stage, f), JSON.stringify(old.history));
    const plan = make(stage, dir, acceptSmaller);

    const made = await run(plan.generate, Math.min(limits.generate, left()), children, lock);
    detail = made.out;
    if (cut) throw cut;
    if (made.late) throw new Reason('讀資料與產生看板等太久，沒有做完');
    const summary = readOr(path.join(stage, 'summary.json'), null);
    if (made.code === 2 && summary?.broken?.length) throw new Reason(`有資料讀不到：${summary.broken.map((b) => `${b.name}（${b.error}）`).join('、')}`);
    if (/ENOSPC/.test(made.out)) throw new Reason('磁碟滿了，寫不下');
    if (made.code !== 0 || !summary) throw new Reason(made.out.match(/^沒有產生：(.*)$/m)?.[1] ? `產生器出錯：${made.out.match(/^沒有產生：(.*)$/m)[1]}` : '產生器出錯，沒有跑完');

    const checked = await run(plan.check, Math.min(limits.check, left()), children, lock);
    detail = checked.out;
    if (cut) throw cut;
    if (checked.late) throw new Reason('檢查等太久，沒有做完');
    const checks = readOr(path.join(stage, 'check.json'), null);
    const bad = checks?.filter((c) => !c.ok) ?? [];
    if (bad.length) throw new Reason(`檢查不過：${bad.map((c) => `${c.name}（${c.detail}）`).join('、')}`);
    if (checked.code !== 0 || !checks?.length) throw new Reason('檢查程式出錯，沒有跑完');

    const { renderProof } = await import('./proof.mjs');
    const design = readdirSync(dir).filter((f) => /^證明-.+\.html$/.test(f)).sort().at(-1) ?? null;
    const proof = renderProof({ summary, previous, checks, runs: runs().slice(-10).reverse(), designProof: design });
    if (Object.keys(redact(proof).found).length) throw new Reason('證明頁有不該出現的個資或路徑');

    // 換之前最後確認：沒有超過時間（例如電腦睡著再醒來）
    if (cut) throw cut;
    if (left() <= 0) throw new Reason('更新花太久，這份資料不換上去');
    writeFileSync(path.join(stage, '證明.html'), proof);
    writeFileSync(path.join(stage, 'history.prev.json'), JSON.stringify(old.history ?? read(path.join(stage, 'history.json'))));
    writeFileSync(path.join(stage, '上次成功.json'), `${JSON.stringify({ takenAt: summary.takenAt, counts: summary.counts })}\n`);
    for (const f of readdirSync(stage)) if (!OUTPUTS.includes(f)) rmSync(path.join(stage, f), { recursive: true, force: true });
    publish(dir, stage, OUTPUTS);
    // 看板已經換好。剩下的只是紀錄，寫不進去也不算這次失敗
    try { rmSync(errorFile, { force: true }); log({ ok: true, takenAt: summary.takenAt, ...(old.from === 'previous' ? { note: '歷史檔讀不懂，接上一份' } : {}) }); } catch { /* 下一次再記 */ }
    return { code: DONE, text: `看板更新好了，資料是 ${clock(summary.takenAt)} 的，花 ${((Date.now() - started) / 1000).toFixed(1)} 秒。`, summary, checks };
  } catch (error) {
    const why = redact(error instanceof Reason ? error.message : error.code === 'ENOSPC' ? '磁碟滿了，寫不下' : `更新程式出錯（${error.code || error.name}）`).text;
    const now = readOr(at('上次成功.json'), null)?.takenAt;
    const text = `${clock(new Date().toISOString())} 沒有更新：${why}。看板留著${now ? ` ${clock(now)} ` : '原本'}那一份。`;
    // 磁碟滿時連原因都寫不進去：畫面照樣印出來，結束碼照樣是失敗
    try { writeSafely(errorFile, `${text}\n`); log({ ok: false, reason: why, detail: redact(error instanceof Reason ? detail.slice(-1000) : String(error.stack)).text }); } catch { /* 見上 */ }
    return { code: FAILED, text };
  } finally {
    stopAll();
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(s, onSignal);
    if (stage) rmSync(stage, { recursive: true, force: true });
    closeSync(lock);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 先當成壞掉，做完才改：中途不明不白結束時，不會被當成成功
  process.exitCode = 70;
  const { values: opt } = parseArgs({ options: { board: { type: 'string' }, 'accept-smaller': { type: 'boolean', default: false } } });
  if (!opt.board || !existsSync(opt.board)) throw new Error('要用 --board 指定看板資料夾');
  const { code, text } = await update(path.resolve(opt.board), { acceptSmaller: opt['accept-smaller'] });
  (code === DONE || code === BUSY ? console.log : console.error)(text);
  process.exitCode = code;
}
