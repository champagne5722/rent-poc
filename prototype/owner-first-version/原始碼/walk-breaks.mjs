// 故意改壞，看走查抓不抓得到。用法（在專案根目錄）：node prototype/owner-first-version/原始碼/walk-breaks.mjs
// 每次改壞一個地方，打包到暫存資料夾，只走會受影響的那一組。原本的網頁與原始碼不動。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from './bundle.mjs';

const here = dirname(fileURLToPath(import.meta.url));
/** [名稱, 檔案, 原本的字, 改成, 走哪一段, 哪一組, 應該看到的問題] */
const BREAKS = [
  ['房屋資料沒填齊也能簽名', 'lease-acts.ts', 'if (markGap(s).length) return markNow(', 'if (markGap(s).length > 99) return markNow(', '登記', '單獨持有', '還缺：坐落地號'],
  ['離開始還有一個月以上，也能要補償', 'owner-rules.ts', "  if (c.early === 'yes') {", "  if (c.early === 'never') {", '確認', '租約都照舊', '不能要補償'],
  ['連結過期了還能打開', 'tenant.tsx', '{x.sent && s.today <= x.until && (', '{x.sent && (', '確認', '過期重寄', '過期後不能再按連結'],
  ['打開連結就算確認', 'owner-rules.ts', '    if (x?.sent) x.opened ??= s.today;', "    if (x?.sent) MORE.confirm(s, { id: a.id, how: 'link' });", '確認', '打開不算', '還沒打開|入住|確認|走不下去'],
  ['更正結清的金額，差了也不記', 'owner-rules.ts', '  fixSettle(s, a) {', '  fixSettle(s, a) {\n    if (a.id) return;', '確認', '結清後更正', '更正用另外的紀錄'],
  ['沒有 Email 還叫人寄出', 'lease-acts.ts', 'main: c.email ? a.send : a.paper', 'main: a.send', '確認', '起租前解除用紙本', '印出來簽'],
  ['付出的錢能選收入的類別', 'content.tsx', "  return c && c.dir !== 'both' && c.dir !== v.dir ?", "  return c && c.dir === 'never' ?", '先後', '現金帳', '是付出的錢'],
  ['過戶後不能更正結清的金額', 'owner-rules.ts', "'settle', 'fixSettle',", "'settle',", '先後', '沒結清', '更正|走不下去'],
];
const run = async ([name, file, from, to, only, group, want]) => {
  let hit = false;
  const html = await bundle([{ name: 'break', enforce: 'pre', transform: (code, id) => (id.endsWith(`/${file}`) && code.includes(from) ? ((hit = true), code.replace(from, () => to)) : code) }]);
  if (!hit) return { name, ok: false, text: '對不到要弄壞的地方' };
  const dir = mkdtempSync(join(tmpdir(), 'walk-'));
  writeFileSync(join(dir, 'index.html'), html);
  const text = await new Promise((done) => {
    let out = '';
    const p = spawn(process.execPath, [resolve(here, 'walk.mjs')], { env: { ...process.env, HTML: join(dir, 'index.html'), ONLY: only, NAME: group, SHOTS: '' } });
    p.stdout.on('data', (x) => (out += x));
    p.stderr.on('data', (x) => (out += x));
    p.on('close', () => done(out));
  });
  rmSync(dir, { recursive: true, force: true });
  const line = text.split('\n').find((x) => new RegExp(want).test(x) && !/^檢查|^有 /.test(x));
  return { name, ok: /有 \d+ 個問題/.test(text) && !!line, text: line ?? text.slice(-300) };
};
const queue = [...BREAKS];
let missed = 0;
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let b; (b = queue.shift()); ) {
    const r = await run(b);
    if (!r.ok) missed++;
    console.log(`${r.ok ? '抓到' : '沒抓到'}「${r.name}」：${r.text.slice(0, 200)}`);
  }
}));
process.exitCode = missed ? 1 : 0;
