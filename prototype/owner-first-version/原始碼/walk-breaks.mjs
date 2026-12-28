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
  ['通知終止了還能直接續約', 'lease-acts.ts', 'if (old?.leaveDate && s.today <= R.tenancyEnd(s, old)) return now(', 'if (old?.leaveDate === null && s.today) return now(', '先後', '變成沒有期限', '取消終止|走不下去'],
  ['謄本過舊也不提醒', 'title-rules.ts', 's.title && !s.transfer && oldDate(', 's.title && s.transfer && oldDate(', '先後', '登錄第二間', '超過 3 個月'],
  ['續約欠租，不收了卻算成收到', 'owner-rules.ts', 'const waived = c.waived?.[key] ?? 0;', 'const waived = 0;', '先後', '不收了', '不收了|走不下去|已經續約'],
  ['有查封，出租第一步不說', 'title-rules.ts', "export const seizedWhy = (s: State): string => (seizureOf(s) &&", "export const seizedWhy = (s: State): string => (seizureOf(s) && s.transfer &&", '登記', '有查封-不能過戶', '現在不能簽|走不下去'],
  ['選項上面沒有寫問題', 'form.tsx', '        {f.label}\n        {f.optional && <span className="font-normal text-muted-foreground">（選填）</span>}\n      </p>', '      </p>', '先後', '補登已經過期', '你有沒有馬上告訴對方不續租'],
  ['期滿隔天就說沒有期限', 'owner-rules.ts', '!R.against(c) && !R.agreed(s, c);', '!R.against(c) && !s.today;', '先後', '過期沒有反對', '租期滿了'],
  ['收期滿後的錢不先說後果', 'lease-acts.ts', '照收租金，可能變成沒有期限的租約，之後要收回房子，就要有法律列的理由。`,\n        fields: [\n          {\n            id: \'as\'', '`,\n        fields: [\n          {\n            id: \'as\'', '先後', '過期沒有反對', '要收回房子'],
  ['當賠償收，也寫成租金', 'owner-rules.ts', "${stay ? (hold ? '沒搬走的賠償' : '租期滿後的錢') : '租金'}", '租金', '先後', '過期沒有反對', '沒搬走的賠償'],
  ['買方不接手也列通知', 'owner-rules.ts', "c.type === 'lease' && !c.refusedOn && !waitOf(c, 'in', 'out', 'rescind') && (R.leaseOutcome(s, c).key === 'follow'", "c.type === 'lease' && (R.leaseOutcome(s, c).key !== 'over'", '先後', '還沒入住就賣', '沒有要通知換出租人'],
  ['過戶那一期沒收，寫成全額是你的', 'lease-acts.ts', 'filter((o) => o.x);', 'filter((o) => o.x && !o.p);', '先後', '過戶那一期還沒收', '收齊後你留 11,355'],
  ['過戶日就是收租日，寫成全額是你的', 'money-rules.ts', "if (!crosses(s, c, at) || p.to < at) return null;", "if (!crosses(s, c, at) || p.to < at || p.from >= at) return null;", '先後', '過戶日就是收租日', '全部算買方的'],
  ['收完不說要分給買方', 'lease.tsx', "splitsOf(s).filter((x) => x.caseId === c.id && x.left > 0)", "splitsOf(s).filter((x) => x.caseId === '' && x.left > 0)", '先後', '過戶那一期還沒收', '有 10,645 元要交給買方'],
  ['租約上的出租人寫「你」', 'lease.tsx', "items={[['出租人', s.asset.claim],", "items={[['出租人', '你'],", '先後', '紙本印得出來', '出租人寫姓名'],
  ['租約沒有簽名欄', 'lease.tsx', '{`${role}簽名`}', '{`${role}姓名`}', '先後', '紙本印得出來', '出租人簽名'],
  ['付給業者寫成負數', 'mandate.tsx', '${given < 0 ? `你已經補給${m.who} ${yuan(-given)}` : `已經交給你 ${yuan(given)}`}', '已經交給你 ${yuan(given)}', '先後', '你付給業者', '-1,500'],
  ['說明的詞和標籤不同', 'sale.tsx', "ask.map((x) => `「${x}」`).join('、')", "'「買方可以不接」'", '先後', '沒押金的新租約', '標「等買方同意」'],
  ['沒入住也問修理費', 'lease-acts.ts', '...(all && c.movedIn\n', '...(all\n', '先後', '還沒入住就賣', '不問修理費'],
  ['查封中還說由買方重新簽', 'sale.tsx', "note: seizedWhy(s) ?", "note: !s.today ?", '登記', '有查封-不能過戶', '這一份現在不能簽'],
  ['今天才到期也算欠', 'owner-rules.ts', 'list.filter((p) => p.due < s.today);', 'list.filter((p) => p.due <= s.today);', '先後', '催租有紀錄', '今天要收'],
  ['期滿的租約，續約藏在其他裡', 'lease-acts.ts', 'second: going ? [] : [a.renew],', '', '先後', '過期沒有反對', '續約直接看得到'],
  ['共有人同意不夠，簽約前沒說', 'sale.tsx', 'lines: [...shareWarn, ...warn]', 'lines: warn', '登記', '只記錄', '共有人同意還不夠'],
  ['舊謄本的提醒不在限制旁邊', 'asset.tsx', '(old && oldCopy(s) ?', '(old && !s.title ?', '先後', '登錄第二間', '限制旁邊'],
  ['快轉不說是示範，也不能選', 'store.ts', '...(passes(s, day) ? { bare:', '...(!s.today ? { bare:', '先後', '過戶那一期還沒收', '沒有問要不要代記'],
  ['所有權人是空的', 'register.tsx', 'draft && Object.keys(draft).length ? draft', 'draft ? draft', '先後', '登錄第三間', '所有權人帶入'],
  ['等過戶還叫人把空房租出去', 'unit-acts.ts', "i.kind === 'empty' && !selling(s) && !i.going", "i.kind === 'empty' && !i.going", '先後', '等過戶時不叫人', '空房不列成待辦|賣-等過戶時不叫人'],
  ['等過戶時出租、續約前沒提醒', 'title-acts.ts', '(selling(s) ? [SELLING] : [])', '(!s.today ? [SELLING] : [])', '先後', '等過戶時不叫人', '簽了買賣契約，等過戶'],
  // 下面四條是兩頁樣本換排法之後改寫的：頁首不再放捷徑，押金與等買方決定的都列在同一張清單，所以改成弄壞清單
  // 改成一欄之後，後兩條再改寫一次：第一件放大成一塊，兩個答案的那一塊不放黑色按鈕；頁首的數字改成待辦標題旁的那一句
  ['押金那一列沒有按鈕', 'sale.tsx', 'main: depAct(d), menu: [direct(d)] })));', 'main: null, menu: [] })));', '先後', '沒押金的新租約', '那一列沒有按鈕|走不下去'],
  ['要辦的事那一列沒有按鈕', 'sale.tsx', 'main: sale ? r.main : null, menu: [sale && r.undo], more:', 'main: null, menu: [sale && r.undo], more:', '先後', '還沒入住就賣', '那一列沒有按鈕|走不下去'],
  ['黑色按鈕替買方選了接手', 'calm.tsx', '{hero.main && <BigButton act={hero.main} />}', '{hero.main && <BigButton act={hero.main} primary />}', '先後', '只剩等買方決定', '替買方選|沒有黑色按鈕'],
  ['待辦標題旁的件數和清單對不起來', 'sale.tsx', '`還有 ${leftCount} 件${doneCount', '`還有 ${leftCount + 1} 件${doneCount', '先後', '只剩等買方決定', '還要交接幾件|待交接件數'],
  ['沒入住的寫成搬走', 'lease-acts.ts', "c.movedIn ? `${who}搬走了，押金也處理好了` : `${who}沒有入住，租約結清了`", '`${who}搬走了，押金也處理好了`', '先後', '還沒入住就賣', '沒有入住|搬走了'],
  ['補償沒有寫進租約頁', 'owner-rules.ts', '...(a.comp ? { comp: a.comp } : {}),', '', '先後', '還沒入住就賣', '另外補償'],
  // 兩頁樣本不能按的按鈕不再用 ui.tsx 那個寫法，改成弄壞每一列放動作的那一格（改成一欄之後，那一格是 RowActs 的外框）
  ['手機的按鈕把頁面撐開', 'calm.tsx', 'data-row-acts="" className="flex items-center justify-end gap-1 max-md:ml-auto"', 'data-row-acts="" className="flex w-[600px] shrink-0 items-center justify-end gap-1 max-md:ml-auto"', '手機', '', '左右超出|畫面外|橫向捲軸'],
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
    const p = spawn(process.execPath, [resolve(here, 'walk.mjs')], { env: { ...process.env, HTML: join(dir, 'index.html'), ONLY: only, NAME: group, SHOTS: '', PART: '1/1' } });
    p.stdout.on('data', (x) => (out += x));
    p.stderr.on('data', (x) => (out += x));
    p.on('close', () => done(out));
  });
  rmSync(dir, { recursive: true, force: true });
  const line = text.split('\n').find((x) => new RegExp(want).test(x) && !/^檢查|^有 /.test(x));
  return { name, ok: /有 \d+ 個問題/.test(text) && !!line, text: line ?? text.slice(-300) };
};
// 拆開同時跑：PART=1/3 到 PART=3/3
const [part, parts] = (process.env.PART ?? '1/1').split('/').map(Number);
// 只跑名字裡有這幾個字的：PICK=清單
const queue = BREAKS.filter((_, i) => i % parts === part - 1).filter(([name]) => !process.env.PICK || process.env.PICK.split('|').some((x) => name.includes(x)));
let missed = 0;
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let b; (b = queue.shift()); ) {
    const r = await run(b);
    if (!r.ok) missed++;
    console.log(`${r.ok ? '抓到' : '沒抓到'}「${r.name}」：${r.text.slice(0, 200)}`);
  }
}));
process.exitCode = missed ? 1 : 0;
