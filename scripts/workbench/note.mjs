// 總覽最上面的「現在的狀況」與「接下來先做」：句子與順序由主控寫在一個固定檔案，數字與狀態由系統算，兩者分開。
// 這裡只負責讀、核對、標出矛盾；寫什麼都不會改變任何一件事的狀態。純函式。
// 句子裡提到某件事時寫成 {F06-C05=做一部分}：頁面上這個記號會拿掉，讓話讀得順；
// 提到的事集中列在這段話下面，接現在算出來的狀態，可以點；和算出來的不同就標出來。
import { STAGE } from './status.mjs';
import { humanize, isPlain } from './text.mjs';

const PARTS = [['stuck', '壞了、卡住的'], ['why', '為什麼'], ['added', '新增的'], ['means', '代表什麼']];
const REF = /\{(F\d{2}-C?\d+)=([^{}]+)\}/g;
const NUMBER = /\d+\s*(?:件|步|項|個|成|%|％)|[一二兩三四五六七八九十]+成/;
// 說法對到哪一種狀態：句子裡有這些字，底下的事就必須是那一種狀態。
const SAYS = [[/走過就算|只差走|差走一次|不用寫新功能/, 'walk', '走過就算數']];
const DATE = /\d+\s*月\s*\d+|\d{1,2}\/\d{1,2}|(?:這|下)(?:週|個月)|(?:明|後)天/;

function readLine(raw, capabilities) {
  const warnings = [];
  const refs = [];
  for (const [, id, claimed] of raw.matchAll(REF)) {
    const c = capabilities.get(id);
    if (!Object.values(STAGE).includes(claimed)) throw new Error(`現在的狀況寫了不認得的狀態「${claimed}」，只能寫：${Object.values(STAGE).join('；')}`);
    if (!c) { warnings.push('提到一件清單裡沒有的事'); continue; }
    refs.push({ id, now: c.stage, wrote: STAGE[c.stage] === claimed ? null : claimed });
  }
  const text = raw.replace(REF, '').trim();
  if (NUMBER.test(text)) warnings.push('句子裡的數字是人寫的，以算出來的為準');
  const clean = isPlain(humanize(text));
  if (!clean) warnings.push('有一句帶工程用語，沒有放出來');
  if (!refs.length) warnings.push('有一句沒有附憑據，點不到是哪一件事');
  return { text: clean ? text : '', refs, warnings };
}

/** 回傳 null（沒有寫）或看板要的樣子。recent 是最近七天的變化，用來看寫完之後有沒有又退回。 */
export function readNote(note, capabilities, recent = null) {
  if (!note) return null;
  const lines = PARTS.filter(([k]) => note[k]).map(([key, label]) => ({ label, ...readLine(String(note[key]), capabilities) }));
  // 同一件事提到兩次只列一次；寫的和算的不同的那一次優先，才不會漏標。
  const refs = new Map();
  for (const r of lines.flatMap((l) => l.refs)) if (!refs.get(r.id)?.wrote) refs.set(r.id, r);
  const seen = new Set(refs.keys());
  const label = (c) => c.short || c.can;
  const next = (note.next || []).map((n) => {
    // all 寫一種狀態：這一段就是屋主第一版裡那種狀態的每一件，由資料挑，不用手列，也就不會漏、不會混進別的。
    if (n.all && !Object.values(STAGE).includes(n.all)) throw new Error(`接下來先做寫了不認得的狀態「${n.all}」，只能寫：${Object.values(STAGE).join('；')}`);
    const auto = n.all ? [...capabilities.values()].filter((c) => c.scope === 'owner' && STAGE[c.stage] === n.all && !c.bugs?.length).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) : null;
    const listed = auto ?? (n.items || []).map((id) => capabilities.get(id)).filter(Boolean);
    const warnings = [];
    // 這一段的說法和項目的狀態要對得起來：說「走過就算」的，底下只能是只差走一次的事。對不起來的那幾件不列在這一段，並標出來。
    const claim = SAYS.find(([re]) => re.test(`${n.do}${n.why || ''}`));
    const off = claim ? listed.filter((c) => c.stage !== claim[1]) : [];
    if (off.length) warnings.push(`這一段說「${claim[2]}」，但「${off.map(label).join('」「')}」不是${STAGE[claim[1]]}，沒有列在這一段`);
    const list = listed.filter((c) => !off.includes(c));
    if (!n.why) warnings.push('沒有寫為什麼先做這一段');
    if (DATE.test(`${n.do}${n.why || ''}`)) warnings.push('不寫日期：沒有可靠的完成日');
    if (!auto && (listed.length < (n.items || []).length || !listed.length)) warnings.push('有一件對不到清單');
    if (auto && !auto.length) warnings.push(`現在沒有一件是「${n.all}」，這一段是空的`);
    if (list.length && list.every((c) => c.stage === 'can')) warnings.push('這一段每一件都做得到了，可以拿掉');
    const plain = isPlain(humanize(`${n.do}${n.why || ''}`));
    if (!plain) warnings.push('這一段帶工程用語，沒有放出來');
    return { do: plain ? n.do : '', why: plain ? n.why || '' : '', items: list.map((c) => c.id), warnings };
  });
  const broken = [...capabilities.values()].filter((c) => c.stage === 'broken' && !seen.has(c.id));
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date(note.at));
  const later = new Set((recent?.events || []).filter((e) => e.move === 'lost' && e.day > day).map((e) => e.id));
  const general = [
    ...(broken.length ? [`有 ${broken.length} 件壞了，這一段沒有提到`] : []),
    ...(later.size ? [`寫完之後又有 ${later.size} 件退回，這一段還沒有更新`] : []),
    ...(next.length ? [] : ['沒有寫接下來先做什麼']),
  ];
  const said = Object.fromEntries(Object.entries(note.explained || {}).filter(([id, text]) => capabilities.has(id) && isPlain(text)));
  const differ = [...refs.values()].filter((r) => r.wrote).map((r) => `${r.id} 寫的時候是「${r.wrote}」，現在算出來是「${STAGE[r.now]}」`);
  return {
    at: note.at, draft: Boolean(note.draft), principle: note.principle && isPlain(note.principle) ? note.principle : '', text: lines.map((l) => l.text).join(''), refs: [...refs.values()].map(({ id, wrote }) => ({ id, wrote })), next, said,
    general: [...new Set(lines.flatMap((l) => l.warnings)), ...general],
    warnings: [...lines.flatMap((l) => l.warnings.map((w) => `${l.label}：${w}`)), ...differ, ...next.flatMap((n, i) => n.warnings.map((w) => `接下來第 ${i + 1} 段：${w}`)), ...general],
  };
}
