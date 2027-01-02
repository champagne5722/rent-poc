// 給使用者看的看板資料。純函式。這裡的文字會直接出現在畫面，所以不放票號、代號與工程用語；過不了檢查的不放，並算有幾項。
import { DEMO_URL, FIX_DAYS, NOTE_DAYS, REPO, STALE_HOURS } from './config.mjs';
import { readBusiness } from './business.mjs';
import { buildDiagrams } from './diagrams.mjs';
import { explain, GATES, gateBrief, gateOf, PROOF_KIND, PROOF_RESULT, RESULT, resultKey, shortfall, titleOf } from './explain.mjs';
import { buildFacts, decisionNeeds, SCOPES } from './facts.mjs';
import { badOf, lastLost, week } from './history.mjs';
import { readNote } from './note.mjs';
import { readPrd } from './prd.mjs';
import { combine, ORDER, tallyExamples } from './status.mjs';
import { humanize, isPlain } from './text.mjs';

const DAY = 86400e3;
const SOURCE = {
  issues: '工作紀錄', cards: '追蹤卡', deploys: '示範站的更新紀錄', acceptance: '示範站的自動走查', walk: '示範站的手動走查', design: '設計圖冊', adrs: '決策的日期',
  register: '你說過的事', plan: '功能清單與產品說明', evidence: '示範站的自動檢查', fetched: '最新版的程式與文件',
};

/** 追蹤卡的問題欄位可能是一句話、一個物件或一串。 */
export function questionTexts(question) {
  if (!question) return [];
  if (typeof question === 'string') return [question];
  if (Array.isArray(question)) return question.flatMap(questionTexts);
  const own = question.text || question.question || question.title || question.prompt;
  return [...(own ? [String(own)] : []), ...questionTexts(question.questions || question.asks)];
}

/** 卡片上的題目，連同選項與建議。卡片沒寫的就是空的，不替它補。 */
export function questionList(question) {
  if (!question) return [];
  if (Array.isArray(question)) return question.flatMap(questionList);
  if (typeof question === 'object' && !question.text && !question.question && !question.title && !question.prompt) return questionList(question.questions || question.asks);
  // 卡片有把題目與回答選項分開時照它；說明是題目那一行之前的文字
  if (question.decisions?.length) {
    const lines = String(question.text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const at = lines.indexOf(question.decisions[0].question);
    const context = lines.slice(0, Math.max(at, 0)).map((l) => humanize(l.replace(/^[-*・]\s+/, ''))).filter(Boolean);
    return question.decisions.map((d, i) => ({ text: humanize(d.question), context: i ? [] : context, options: (d.replies || []).map((r) => humanize(r.label)), recommended: humanize(d.replies?.find((r) => r.recommended)?.label) || null }));
  }
  const options = (question.options || []).map((o) => humanize(typeof o === 'string' ? o : [o.label, o.detail || o.description].filter(Boolean).join('：')));
  return [{ text: humanize(questionTexts(question)[0]), context: [], options, recommended: Number.isInteger(question.recommended) ? options[question.recommended - 1] || null : null }];
}

export function parseAtlas(readme) {
  return [...readme.matchAll(/^\| (D-\d+) \|(.+)\|\s*$/gm)].map((m) => {
    const [kind, title, question, status, source, basis] = m[2].split('|').map((c) => c.trim());
    return { id: m[1], kind, title, question, status, source: source?.replace(/`/g, ''), basis };
  });
}

/** 更新紀錄裡最後一次提到這張圖的日期：換過圖，或寫過「這次不需要換」。 */
export function lastReview(readme, id) {
  return [...readme.matchAll(/^- (\d{4}-\d\d-\d\d)[：:](.*)$/gm)].filter((m) => new RegExp(`${id}(?!\\d)`).test(m[2])).map((m) => m[1]).sort().at(-1) || null;
}

export function buildBoard(snapshot, { drafts = [], prdDraft, businessDraft = null, titles = null }) {
  const { sources: s, takenAt } = snapshot;
  const f = buildFacts(snapshot);
  const dropped = [];
  const problems = [];
  const keep = (text, where) => { if (isPlain(text)) return text; dropped.push(where); return null; };

  // 你說過的事：原話來自已定事項對照表，「現在在哪」由它對到的那幾件事算，不用表上人填的狀態。
  const register = s.register.ok ? s.register.data.register.items || [] : [];
  const needsOf = decisionNeeds(f);
  const decisions = [];
  for (const r of register) {
    if (r.status === '作廢') continue;
    const text = keep(humanize(r.content), `已定的事 ${r.id}`);
    if (!text) continue;
    const needs = needsOf.get(r.id) || [];
    const quote = r.quotes?.[0];
    decisions.push({
      id: r.id, text, own: r.kind !== '主控解讀', needs, state: r.status === '照舊' ? 'keep' : needs.length ? combine(needs.map((id) => f.capabilities.get(id).stage)) : 'none',
      quote: quote ? { text: quote.text, date: quote.date, spoken: quote.level !== '逐字' } : null,
      missing: (r.gaps || []).map((g) => humanize(g.what)).filter((t) => t && isPlain(t)),
    });
  }

  const atlas = s.design.ok ? parseAtlas(s.design.data.readme) : [];
  const designs = {};
  for (const d of atlas) {
    const file = s.design.data.svgs[`${d.source}.svg`];
    const reviewed = [file?.changedAt?.slice(0, 10), lastReview(s.design.data.readme, d.id)].filter(Boolean).sort().at(-1) || '';
    const late = (s.adrs.ok ? s.adrs.data : []).some((a) => d.basis?.includes(`ADR-${a.id}`) && a.changedAt?.slice(0, 10) > reviewed);
    if (!file) problems.push(`設計圖「${d.title}」找不到圖檔`);
    else if (d.kind === '需求') designs[d.id] = { title: d.title, question: d.question, reviewed, late, svg: file.svg };
  }

  // 帶工程字的句子不放原文，也不少算：留一句提醒，讓主控去改清單。
  let rewrite = 0;
  const counted = new Set();
  const plainText = (text) => { const t = humanize(text); if (isPlain(t)) return t; if (!counted.has(t)) { counted.add(t); rewrite += 1; } return '（這一句還要改成白話）'; };
  // 短名寫在清單的 short。沒寫的先用整句頂著，並算有幾件，讓主控去補。
  let unnamed = 0;
  // 同一句已經在別處算過要不要改白話，這裡不重複算
  const quiet = (text) => { const t = humanize(text); return isPlain(t) ? t : '（這一句還要改成白話）'; };
  const nameOf = (c) => { if (c.short && isPlain(c.short)) return c.short; unnamed += 1; return quiet(c.can).replace(new RegExp(`^${c.actor}(?:能|記下)?`), '').split(/[，：；]/)[0]; };
  // 每條例子做過的查驗，逐筆列：哪一種、哪一天、哪一版示範站、結果，與打得開的紀錄。紀錄放在公開的程式庫，不用登入示範站就看得到。
  const stamp = (iso) => (iso ? new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hourCycle: 'h23', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '');
  const deployOf = (sha) => (s.deploys.ok ? s.deploys.data.filter((d) => d.deployed && d.sha === sha).at(-1) : null);
  const versionOf = (sha) => { const d = sha && deployOf(sha); return d ? `示範站 ${stamp(d.at)} 更新的那一版${sha === f.live ? '（現在這一版）' : '（之後又更新過）'}` : '不知道是示範站哪一版'; };
  const BASE = `https://github.com/${REPO}`;
  const run = (source) => (s[source].ok && s[source].data.run ? `${BASE}/actions/runs/${s[source].data.run}` : null);
  const proofOf = (v) => {
    const auto = v.type === 'auto_test' || v.type === 'data_check';
    const counted = !['none', 'missing', 'unverified'].includes(v.result);
    const sha = v.type === 'demo_run' ? f.acceptance?.sha : v.type === 'demo_walk' ? (s.walk.ok ? s.walk.data.sha : null) : auto ? (s.evidence.ok ? s.evidence.data.sha : null) : null;
    const file = auto && s.evidence.ok && s.evidence.data.tests[v.check] === 'found' ? `${BASE}/blob/${s.evidence.data.sha}/${encodeURI(v.check.split(' › ')[0])}${s.evidence.data.lines?.[v.check] ? `#L${s.evidence.data.lines[v.check]}` : ''}` : null;
    // 自動檢查沒有逐項的執行結果可讀：通過是從「示範站有更新」推出來的（全過才會更新）。照實寫，不寫成哪一天跑過。
    // 連得到那一版更新的執行紀錄就連過去；檢查本身只能打開它的程式，按鈕照實叫。
    const deployed = auto && counted && sha && deployOf(sha)?.id ? `${BASE}/actions/runs/${deployOf(sha).id}` : null;
    const inferred = auto && (v.result === 'pass' || v.result === 'partial');
    const links = auto
      ? [...(deployed ? [{ label: '看那一版更新的執行紀錄', href: deployed }] : []), ...(file ? [{ label: '看檢查的程式', href: file }] : [])]
      : [v.type === 'demo_run' ? run('acceptance') : run('walk')].filter(Boolean).map((href) => ({ label: '看那一次走查的執行紀錄', href }));
    const basis = !inferred ? '' : deployed ? '依示範站有更新推知：自動檢查全過才會更新。' : '依示範站有更新推知：自動檢查全過才會更新，這裡打開的是檢查的程式，不是那一次的執行紀錄。';
    return {
      kind: PROOF_KIND[v.type], when: counted && !auto ? stamp(v.at) : '', version: counted ? versionOf(sha) : '',
      result: `${inferred ? (v.result === 'pass' ? '推知通過' : '推知通過，但只驗到這一條的一部分') : v.incomplete ? '只做到一部分' : PROOF_RESULT[v.result] ?? v.result}${v.result === 'weak' && v.why ? `：${quiet(v.why)}` : ''}${v.result === 'partial' && v.gap ? `（${quiet(v.gap)}）` : ''}`,
      basis, links,
    };
  };
  // 人做的核對（法規核對、有人實際試）沒有紀錄時不列成一筆查驗：沒有就是沒有
  const proofsOf = (e) => e.evidence.filter((v) => v.type in PROOF_KIND && !(['law_check', 'human_walk', 'ceo_check'].includes(v.type) && v.result === 'none')).map(proofOf);
  // 每條例子的短標題寫在 example-titles.json：一句「誰做什麼、結果應該怎樣」。沒寫的，或例子改過版次而標題沒跟著重寫的，先用例子開頭的幾個字頂著並提醒。
  let untitled = 0;
  const titleFor = (c, e) => { const t = titles?.[c.id]?.[e.id]; if (t && t.rev === e.rev && isPlain(t.title)) return t.title; if (!e.whole && titles) untitled += 1; return titleOf(quiet(e.text)); };
  const stepOf = new Map(f.path.flatMap((p, i) => p.capabilities.map((id) => [id, i + 1])));
  const ability = (c) => { const gate = gateOf(c); return ({
    name: nameOf(c), gate: { ...gate, blocks: gate.blocks.map((b) => ({ ...b, text: quiet(b.text) })), brief: gateBrief(gate) }, step: stepOf.get(c.id) ?? null,
    id: c.id, said: decisions.filter((d) => d.own && d.needs.includes(c.id)).map((d) => d.id), who: c.actor, text: plainText(c.can), scope: c.scope, state: c.stage, work: c.work, draft: !c.approved, short: shortfall({ ...c, examples: c.examples.map((e) => ({ ...e, text: plainText(e.text) })) }),
    split: !c.examples[0].whole, known: [...new Set(c.bugs.map((b) => b.text).filter(Boolean))].map(plainText), tally: tallyExamples(c.examples),
    examples: c.examples.map((e) => ({ id: e.id, title: titleFor(c, e), text: plainText(e.text), key: resultKey(e), label: RESULT[resultKey(e)], bugged: c.bugs.some((b) => b.examples.includes(e.id)), proofs: proofsOf(e), ...(({ why, see, lack, redo, owes }) => ({ why: why.map(quiet), see, lack: e.result === 'partial' && e.gap ? quiet(`${lack}：${e.gap}`) : lack, redo, owes }))(explain(e)) })),
  }); };
  const features = f.features.map((x) => ({
    id: x.id, name: x.name, goal: x.goal, abilities: x.capabilities.map(ability),
    designs: (x.designs || []).filter((id) => designs[id]),
  }));
  if (rewrite) problems.push(`有 ${rewrite} 句還要改成白話`);
  if (unnamed) problems.push(`有 ${unnamed} 件事沒有短名，先用整句的前半頂著`);
  if (untitled) problems.push(`有 ${untitled} 條例子沒有短標題，或例子改過、標題要重寫`);

  const count = (list) => ({ total: list.length, ...Object.fromEntries(ORDER.map((k) => [k, list.filter((c) => c.stage === k).length])) });
  const kinds = (list) => Object.fromEntries(GATES.map((k) => [k, list.filter((c) => gateOf(c).kind === k).length]));
  const every = [...f.capabilities.values()];
  const recent = week(f.history, every);
  const note = readNote(snapshot.note, f.capabilities, recent);
  const bad = badOf(recent, every, f.history.today, FIX_DAYS, f.history.days).map((b) => ({ ...b, said: note?.said[b.id] ?? null }));
  const scopes = Object.fromEntries(Object.entries(SCOPES).map(([key, name]) => {
    const mine = f.features.map((x) => ({ id: x.id, goal: x.goal, list: x.capabilities.filter((c) => c.scope === key) })).filter((x) => x.list.length);
    const all = mine.flatMap((x) => x.list);
    const ids = new Set(all.map((c) => c.id));
    return [key, {
      name, ...count(all), kinds: kinds(all), draft: all.filter((c) => !c.approved).length,
      features: mine.map((x) => ({ id: x.id, state: combine(x.list.map((c) => c.stage)), ...count(x.list), kinds: kinds(x.list) })),
      bad: bad.filter((b) => ids.has(b.id)),
      week: recent && {
        since: recent.since, events: recent.events.filter((e) => ids.has(e.id)), gained: recent.gained.filter((id) => ids.has(id)), lost: recent.lost.filter((id) => ids.has(id)), reset: recent.reset.filter((id) => ids.has(id)).length,
        // 可以比的從哪一天起（每件事的起點裡最晚的那一天）；一件都不能比就是 null
        blind: recent.blind.filter((id) => ids.has(id)).length, from: Object.entries(recent.starts).filter(([id]) => ids.has(id)).map(([, d]) => d).sort().at(-1) ?? null,
        // 那一天最後一次算的時刻：頁面寫「從哪一次起算」
        fromAt: f.history.days.find((d) => d.day === (Object.entries(recent.starts).filter(([id]) => ids.has(id)).map(([, d]) => d).sort().at(-1) ?? ''))?.at ?? null,
      },
      // 留著的紀錄裡最近一次退回的事。原因用當時記下的；當時沒記的，頁面說沒有留下
      last: lastLost(f.history, every, ids).map((x) => ({ ...x, why: x.why ? quiet(x.why) : null })),
    }];
  }));

  // 最近多了什麼：票真的關了，而且併進示範站現在的版本。沒有白話的只算數量。
  const from = Date.parse(takenAt) - 14 * DAY;
  const plain = new Map(drafts.map((d) => [d.number, d]));
  const live = new Set(s.evidence.ok ? s.evidence.data.shipped || [] : []);
  const shipped = [];
  let small = 0;
  for (const i of f.issues) {
    if (i.state !== 'closed' || i.reason !== 'completed' || !i.closedAt || Date.parse(i.closedAt) < from || !live.has(i.number)) continue;
    const owner = f.ownerOf(i);
    if (owner === 'engineering') continue;
    const d = plain.get(i.number);
    if (d && d.title === i.title && isPlain(d.plain)) shipped.push({ at: i.closedAt, text: d.plain, feature: owner || d.feature || null });
    else small += 1;
  }
  shipped.sort((a, b) => b.at.localeCompare(a.at) || a.text.localeCompare(b.text));

  const runs = s.deploys.ok ? s.deploys.data : [];
  let streak = 0;
  for (const r of [...runs].reverse()) { if (r.conclusion !== 'success') break; streak += 1; }

  const cards = s.cards.ok ? s.cards.data.cards : [];
  const known = ['needs_you', 'in_progress', 'waiting', 'planned', 'done', 'canceled', 'cancelled'];
  if (cards.some((c) => !known.includes(c.status))) problems.push('有追蹤卡的狀態看不懂，可能漏掉等你的事');
  if (s.plan.ok && !f.features.length) problems.push('功能清單讀到了，但裡面沒有功能');

  // 商業設計：產品說明有寫就讀產品說明，還沒有就讀草稿。帶工程字的句子照樣換成提醒。
  const plainAll = (v, key) => (typeof v === 'string' ? (key === 'kind' ? v : plainText(v)) : Array.isArray(v) ? (key === 'needs' ? v : v.map((x) => plainAll(x))) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plainAll(x, k)])) : v);
  const business = s.plan.ok && (businessDraft || /^##\s+商業設計\s*$/m.test(s.plan.data.product)) ? plainAll(readBusiness(s.plan.data.product, businessDraft)) : null;
  if (business?.warning) problems.push(business.warning);
  const diagrams = buildDiagrams(f, business);
  if (diagrams.missing.length) problems.push(`圖上有 ${diagrams.missing.length} 處對不到清單，那幾塊只算剩下的事`);

  // 屋主這條路第一個走不通的一步：有一件壞了，或有一件一條都還沒做。rank 是「接下來先做」的第幾段會處理它，沒排到是 0。
  const at = f.path.findIndex((p) => p.capabilities.some((id) => ['broken', 'todo'].includes(f.capabilities.get(id).stage)));
  const stepsOf = (ids) => [...new Set(ids.map((id) => stepOf.get(id)).filter(Boolean))].sort((a, b) => a - b);
  if (note) note.next = note.next.map((n) => ({ ...n, steps: stepsOf(n.items) }));
  const planned = new Set(note?.next.flatMap((n) => n.items) ?? []);
  const owners = every.filter((c) => c.scope === 'owner');
  const stuck = at < 0 ? null : { at: at + 1, step: f.path[at].step, rank: (note?.next.findIndex((n) => n.steps.includes(at + 1)) ?? -1) + 1, left: f.path[at].capabilities.filter((id) => !planned.has(id) && f.capabilities.get(id).stage !== 'can') };
  // 有已知的錯卻沒排進任何一段的事：頁面直接標出來，不能靠讀的人自己發現
  if (note) note.bugsOut = owners.filter((c) => c.bugs.length && !planned.has(c.id)).map((c) => c.id);
  const prd = s.plan.ok ? readPrd(s.plan.data.product, prdDraft) : null;
  return {
    takenAt, staleHours: STALE_HOURS,
    broken: Object.entries(SOURCE).filter(([k]) => !s[k].ok).map(([k, name]) => ({ key: k, name, error: s[k].error })),
    sources: Object.entries(SOURCE).map(([k, name]) => ({ name, ok: s[k].ok, at: s[k].at, error: s[k].error || null })),
    note, noteDays: NOTE_DAYS, fixDays: FIX_DAYS, problems, hidden: dropped.length, demo: DEMO_URL,
    scopes, features,
    path: f.path.map((p) => ({ step: p.step, state: p.state, abilities: p.capabilities, kinds: kinds(p.capabilities.map((id) => f.capabilities.get(id))) })), stuck,
    needsYou: cards.filter((c) => c.status === 'needs_you').map((c) => ({ title: humanize(c.title), questions: questionList(c.question), goal: humanize(c.doneMeans || '') })),
    cardsRead: s.cards.ok, cardsUnmarked: s.cards.ok ? s.cards.data.unmarked.filter((c) => c.status === 'needs_you').length : 0,
    pullsRead: s.issues.ok, strayWork: f.strayPulls.length,
    decisions, decisionsDraft: s.register.ok && s.register.data.from === 'branch',
    shipped, small, streak, lastUpdate: runs.filter((d) => d.deployed).at(-1)?.at || null,
    prd: prd && {
      promise: prd.promise.text, who: prd.who.map(({ who, problem, gets, decided }) => ({ who, problem, gets, decided })), notDoing: prd.notDoing.map(({ text, decided }) => ({ text, decided })), laws: prd.laws.map(({ law, rule, effect }) => ({ law, rule, effect })), lawNote: prd.lawNote,
      goals: prd.goals.map((g) => ({ ...g, scope: isPlain(g.scope) && !/指標見|尚未另外/.test(g.scope) ? g.scope : '' })),
    },
    diagrams: diagrams.map(({ slug, title, desc, svg, nodes, scope }) => ({ slug, title, desc, svg, nodes, scope })),
    business: business && Object.fromEntries(Object.entries(business).filter(([k]) => k !== 'life' && k !== 'warning')),
    designs,
  };
}
