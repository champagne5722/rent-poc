// 資產走一輪的規則模組，由議題 #1709 樣本分支的 rules-source.mjs（修正與改字）產生一次後放進來，金額算法原樣不改。
/* 規則模組：純函式。不碰畫面、不讀時鐘、不存檔。
   apply(狀態, 動作) 回 { state, blocked }；擋下時 state 不變，blocked 是給人看的原因。
   現況一律由紀錄（登記、案件、帳、過戶）和「今天」算出來，沒有任何一格是手動選的狀態。 */
/* useOf 是規則函式（誰在用這個單位），不是 React Hook */
/* eslint-disable react-hooks/rules-of-hooks */
const AssetRules = (() => {
  const SELLER = '陳先生', BUYER = '買方';
  const CATS = ['買進', '改良', '賣出', '土地增值稅', '持有的收入', '持有的支出', '付給業者', '要還或代收的錢', '其他', '押金'];
  const APART = ['押金', '買賣']; // 不算進「剩多少」
  const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const addYears = (d, n) => { const x = (Number(d.slice(0, 4)) + n) + d.slice(4); return Number.isNaN(Date.parse(x)) || new Date(x + 'T00:00:00Z').toISOString().slice(0, 10) !== x ? (Number(d.slice(0, 4)) + n) + '-03-01' : x; };
  const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
  const money = (n) => Number(n).toLocaleString('en-US');
  const FOREVER = '9999-12-31';
  const by = (list, id) => list.find((x) => x.id === id);
  const last = (a) => a[a.length - 1];

  /* ---------- 名稱 ---------- */
  const unitName = (s, u) => by(s.units, u).name;
  const unitsLabel = (s, us) => (us.length === s.units.length && us.length > 1 ? '整棟' : s.units.filter((u) => us.includes(u.id)).map((u) => u.name).join('、'));
  const TYPE = { lease: '出租', mandate: '委託管理', sale: '出售' };
  const caseName = (s, c) => unitsLabel(s, c.units) + TYPE[c.type];

  /* ---------- 期間 ---------- */
  // 承租人實際佔用到哪天：點交還屋那天為止；租期過了還沒搬，就是還沒有結束日
  const leaseEnd = (s, c) => c.movedOut || (c.movedIn && s.today > c.to ? (nextOf(s, c) ? addDays(nextOf(s, c).from, -1) : FOREVER) : c.to);
  // 借用到哪天：有登記搬走就到那天；過期沒登記搬走，就是還沒有結束日
  const lendEnd = (s, r) => r.leftOn || (r.to < s.today ? FOREVER : r.to);
  const mandateEnd = (c) => c.lastDay || c.to;
  const hit = (a1, a2, b1, b2) => a1 <= b2 && b1 <= a2;
  const nextOf = (s, c) => s.cases.find((x) => x.renewOf === c.id && x.stage === 'signed' && !x.rescindedOn && x.signedOn <= s.today);
  const startedNext = (s, c, d) => { const n = nextOf(s, c); return n && n.movedIn && n.movedIn <= d ? n : undefined; };
  // 出租人有沒有馬上反對承租人續住：記過請他搬走，或說好住到期滿為止（民法第 451 條）
  const against = (c) => !!c.asked || (!!c.leaveDate && c.leaveDate <= c.to && c.to !== FOREVER);
  // 出租人自己收了期滿之後的租金：當作同意繼續租。業者代收的、記成沒搬走的賠償的、結清時從押金抵的，都不算
  const agreed = (s, c) => s.entries.some((e) => e.caseId === c.id && String(e.period || '').startsWith('gap-') && e.in > 0 && e.by !== 'agent' && !e.stay && !e.settle && !voided(s, e));
  // 合約到哪天為止：本來就沒有寫期限的、期滿後屋主又收了租金的，是沒有期限；屋主還沒表態的，停在原本的到期日；之後說好或通知了終止，就到那一天
  const tenancyEnd = (s, c) => (c.leaveDate && (c.to === FOREVER || c.leaveDate > c.to) ? c.leaveDate : c.movedIn && !c.movedOut && s.today > c.to && !against(c) && agreed(s, c) ? FOREVER : c.to);
  const signed = (s, type) => s.cases.filter((c) => c.type === type && c.stage === 'signed');
  const share = (a, b) => a.find((x) => b.includes(x));

  /* ---------- 誰在用：由上往下，第一個成立的就是答案 ---------- */
  function useOf(s, u) {
    const d = s.today, mine = signed(s, 'lease').filter((c) => c.units.includes(u) && c.signedOn <= d);
    const inside = last(mine.filter((c) => c.from <= d && c.movedIn && c.movedIn <= d && !(c.movedOut && c.movedOut <= d) && !startedNext(s, c, d)).sort((a, b) => (a.movedIn < b.movedIn ? -1 : 1)));
    const next = inside && d > inside.to && nextOf(s, inside);
    if (inside) return { kind: d > tenancyEnd(s, inside) && !next ? 'overdue' : 'leased', who: inside.who, to: next ? next.to : tenancyEnd(s, inside), from: inside.from, caseId: inside.id };
    const regs = s.regs.filter((r) => !r.replaced && r.units.includes(u));
    const now = last(regs.filter((r) => r.from <= d && (!r.to || r.to >= d)));
    if (now) return { kind: now.kind, who: now.who, from: now.from, to: now.to, regId: now.id };
    const late = last(regs.filter((r) => r.kind === 'lend' && r.to < d && !(r.leftOn && r.leftOn < d)));
    if (late) return { kind: 'lendLate', who: late.who, from: late.from, to: late.to, regId: late.id };
    const gone = last(mine.filter((c) => c.movedOut && c.movedOut <= d).sort((a, b) => (a.movedOut < b.movedOut ? -1 : 1)));
    if (gone && !regs.some((r) => r.from >= gone.movedOut && r.from <= d)) return { kind: 'empty', from: gone.movedOut, caseId: gone.id };
    return { kind: 'none' };
  }
  function useText(s, u) {
    const x = useOf(s, u), sold = !!s.transfer;
    switch (x.kind) {
      case 'leased': return '出租給' + x.who + (x.to === FOREVER ? '，沒有期限' : '，到 ' + x.to);
      case 'overdue': return '出租給' + x.who + '，租期過了還沒搬';
      case 'self': return sold ? SELLER + '還沒搬走' : '自己住' + (x.to ? '，到 ' + x.to : '');
      case 'lend': return sold ? SELLER + '的' + x.who + '還沒搬走' : '借給' + x.who + '，到 ' + x.to;
      case 'lendLate': return sold ? SELLER + '的' + x.who + '還沒搬走' : '借給' + x.who + '，過了期限還沒還';
      case 'empty': return '沒有人用，' + x.from + ' 起';
      default: return s.wording === 'idle' ? '沒有人用' : '還沒登記';
    }
  }
  function useSummary(s) {
    const k = s.units.map((u) => useOf(s, u.id).kind), n = (...a) => k.filter((x) => a.includes(x)).length;
    const parts = [[n('self'), s.transfer ? SELLER + '還沒搬走' : '自己住'], [n('lend', 'lendLate'), s.transfer ? '借用人還沒搬走' : '借人'], [n('leased'), '出租'], [n('overdue'), '租期過了還沒搬'], [n('empty'), '沒有人用'], [n('none'), s.wording === 'idle' ? '沒有人用' : '還沒登記']];
    const vacant = n('empty') + (s.wording === 'idle' ? n('none') : 0);
    return { text: parts.filter(([c]) => c).map(([c, t]) => t + ' ' + c).join('、'), vacant, vacantText: '空屋 ' + vacant + ' 個' + (n('none') && s.wording !== 'idle' ? '，另有 ' + n('none') + ' 個還沒登記' : ''), unregistered: n('none') };
  }
  // 已簽約還沒入住：不改變誰在用，只在旁邊標
  const waitingLeases = (s, u) => signed(s, 'lease').filter((c) => c.units.includes(u) && c.signedOn <= s.today && !c.movedIn && c.to >= s.today);

  /* ---------- 誰在管、限制、誰的 ---------- */
  const mandateOf = (s, u) => signed(s, 'mandate').find((c) => c.units.includes(u) && c.from <= s.today && mandateEnd(c) >= s.today);
  function manageOf(s, u) {
    const m = s.transfer ? null : mandateOf(s, u);
    return m ? { by: m.who, duties: m.duties, to: mandateEnd(m), caseId: m.id, text: m.who } : { by: null, text: s.transfer ? '買方自己管' : '自己管' };
  }
  function manageSummary(s) {
    const g = {}; s.units.forEach((u) => { const t = manageOf(s, u.id).text; (g[t] = g[t] || []).push(u.id); });
    const ks = Object.keys(g); return ks.length === 1 ? ks[0] : ks.map((k) => unitsLabel(s, g[k]) + '：' + k).join('，');
  }
  const holder = (s) => (s.transfer ? BUYER : SELLER);
  const limitOf = (s, kind) => (s.title?.limits ?? []).some((x) => x.kind === kind);
  const limits = (s) => (!limitOf(s, 'mortgage') ? '沒有抵押' : s.mortgageCleared && s.mortgageCleared <= s.today ? '房貸抵押已塗銷' : '有房貸抵押') + (limitOf(s, 'seizure') ? '，有查封' : '，沒有查封');
  const landlord = (s, c) => { if (!s.transfer) return SELLER; const n = startedNext(s, c, s.transfer.date); if (n) return landlord(s, n); const o = leaseOutcome(s, c); return o.key === 'follow' || c.takenOver ? BUYER : SELLER; };

  /* ---------- 案件：五步與狀態 ---------- */
  const STEPS = ['定內容', '找對方（招募）', '簽文件', '生效', '結束'];
  const stepStatuses = (type) => (type === 'sale' ? [null, null, '系統還沒定', '系統還沒定', '系統還沒定'] : ['還沒有案件', '還沒有案件', '草稿、簽署中', '生效中', type === 'lease' ? '退租中、結算中、已結案' : '已終止、已到期']);
  function progress(s, c) {
    const r = (step, status, tone, flag) => ({ step, status, tone, flag });
    if (c.type === 'sale') return s.transfer ? r(5, '系統還沒定', 'neutral', '已過戶') : r(4, '系統還沒定', 'warning', '已簽買賣合約，等過戶');
    if (c.stage === 'recruit') return r(2, '還沒有案件', 'neutral');
    if (c.stage === 'draft') return r(3, '草稿', 'neutral');
    if (c.stage === 'signing') return r(3, '簽署中', 'progress');
    if (c.type === 'mandate') {
      if (mandateEnd(c) < s.today) return r(5, c.lastDay && c.lastDay < c.to ? '已終止' : '已到期', 'neutral');
      return r(4, '生效中', 'success', c.from > s.today ? '已簽約，' + c.from + ' 開始' : c.lastDay ? '做到 ' + c.lastDay : '');
    }
    if (c.closedOn) return r(5, '已結案', 'neutral');
    if (c.movedOut) return r(5, '結算中', 'warning');
    if (c.leavingOn) return r(5, '退租中', 'warning', s.today > c.to ? '租期過了還沒搬' : '');
    return r(4, '生效中', 'success', !c.movedIn ? '已簽約，還沒入住' : s.today > c.to ? '租期過了還沒搬' : '');
  }
  const isPast = (s, c) => ['已結案', '已終止', '已到期'].includes(progress(s, c).status) || (c.type === 'sale' && !!s.transfer);

  /* ---------- 現金帳與押金 ---------- */
  // 修正過的：記錯的那筆和拿掉它的那筆互相抵掉，兩筆都留著看，但不算進收、付的合計
  const voided = (s, e) => e.fix === 'reverse' || s.entries.some((x) => x.fixes === e.id);
  function ledger(s, view) {
    const rows = view === 'buyer' ? s.entries.filter((e) => e.move === 'buyer').map((e) => ({ ...e, in: e.amount, out: 0, cat: '押金', item: e.item.replace('交給買方', '，陳先生交來') })) : s.entries;
    const sum = (list, k) => list.reduce((t, e) => t + (e[k] || 0), 0);
    const real = rows.filter((e) => !voided(s, e)), earn = real.filter((e) => !APART.includes(e.cat)), trade = real.filter((e) => e.cat === '買賣');
    return { rows, income: sum(earn, 'in'), expense: sum(earn, 'out'), left: sum(earn, 'in') - sum(earn, 'out'), none: earn.length === 0, trade: trade.length ? { in: sum(trade, 'in'), out: sum(trade, 'out') } : null, upTo: rows.length ? rows.map((e) => e.date).sort().pop() : null };
  }
  const HOLD = { agent: '業者', seller: SELLER, buyer: '已交給買方', tenant: '已退還承租人', offset: '拿去抵租金了' };
  function deposits(s) {
    return s.entries.filter((e) => e.dep && !e.move).map((e) => {
      const moves = s.entries.filter((m) => m.dep === e.dep && m.move), at = moves.length ? last(moves).move : e.holder, c = by(s.cases, e.caseId);
      const over = !!c.movedOut; // 承租人已點交還屋：押金是要退承租人的，不是交給買方的
      const pending = at === 'agent' || at === 'seller', undecided = !!s.transfer && pending && !over && landlord(s, c) !== BUYER;
      return { id: e.dep, caseId: c.id, units: e.units, amount: e.in, at, held: pending, over, undecided, owedToBuyer: !!s.transfer && pending && !over && !undecided,
        text: (undecided ? '還沒交，等買方決定要不要承接合約，在' : s.transfer && pending && !over ? '還沒交，在' : at === 'buyer' || at === 'tenant' ? '' : '在') + HOLD[at], why: toBuyerWhy(s, c, at) };
    });
  }
  function toBuyerWhy(s, c, at) {
    if (at === 'buyer') return '這筆押金已經交給買方了';
    if (at === 'tenant' || c.movedOut) return '合約已經結束，押金是要退給承租人的';
    if (!s.transfer) return '還沒過戶，押金不能記成交給買方';
    if (landlord(s, c) !== BUYER) return unitsLabel(s, c.units) + '的合約，買方還沒同意承接，押金不能記成交給買方';
    return '';
  }
  const sumOf = (list) => list.reduce((t, d) => t + d.amount, 0);
  const depositTotals = (s) => { const d = deposits(s); return { held: sumOf(d.filter((x) => x.held)), agent: sumOf(d.filter((x) => x.at === 'agent')), seller: sumOf(d.filter((x) => x.at === 'seller')), buyer: sumOf(d.filter((x) => x.at === 'buyer')), owed: sumOf(d.filter((x) => x.owedToBuyer)), undecided: sumOf(d.filter((x) => x.undecided)) }; };

  /* ---------- 賣掉時每一層怎麼辦 ---------- */
  function leaseOutcome(s, c) {
    const d = s.transfer ? s.transfer.date : s.today;
    if (c.type !== 'lease' || c.stage !== 'signed' || (c.movedOut && c.movedOut <= d)) return { key: 'over' };
    if (startedNext(s, c, d)) return { key: 'over' };
    if (!c.movedIn || c.movedIn > d) return { key: 'await', label: '等買方同意', why: c.renewOf ? '續約簽好了，' + c.from + ' 才開始' : '簽了約，承租人還沒入住' };
    if (d > c.to) return nextOf(s, c) ? { key: 'confirm', label: '還要確認', why: '上一份 ' + c.to + ' 到期，續約 ' + nextOf(s, c).from + ' 才開始，還要確認買方接不接' } : against(c) ? { key: 'confirm', label: '買方可以不接', why: '合約到期了，承租人還沒搬' } : { key: 'confirm', label: '買方可以不接', why: agreed(s, c) ? '到期之後繼續住，變成沒有期限的合約' : '租期滿了，承租人還住著，你還沒決定要不要續租' };
    if (!c.notarized && c.to >= addYears(c.from, 5)) return { key: 'confirm', label: '買方可以不接', why: c.to === FOREVER ? '合約沒有期限，也沒有公證' : '租期超過五年，也沒有公證' };
    return { key: 'follow', label: '合約跟著房子', why: '承租人已入住，還在租期內' };
  }
  function unitOutcomes(s, u) {
    const sold = !!s.transfer, rows = [];
    signed(s, 'lease').filter((c) => c.units.includes(u)).forEach((c) => {
      const o = leaseOutcome(s, c); if (o.key === 'over') return;
      const mine = o.key === 'follow' || c.takenOver;
      rows.push({ ...o, caseId: c.id, tone: mine ? 'success' : 'warning', label: c.takenOver ? '買方已同意承接' : o.label, who: c.who,
        note: c.who + '。' + (c.takenOver ? '出租人已換成買方' : o.key === 'follow' ? o.why + '，' + (sold ? '出租人已換成買方' : '買方會變成出租人') : o.why + (sold ? '。買方選擇承接，出租人才換' : '。過戶後買方選擇承接，出租人才換')) });
    });
    if (!rows.some((r) => r.key !== 'await')) {
      const x = useOf(s, u), end = x.to && x.to < FOREVER ? x.to : null;
      if (['self', 'lend', 'lendLate'].includes(x.kind)) rows.push({ key: 'vacate', tone: 'warning', label: sold ? '還沒搬走' : '交屋前要搬空', note: (x.kind === 'self' ? SELLER + '自己住' : '借給' + x.who + '，不會跟著房子走') + (end && !sold ? '，住到 ' + end : '') });
      else if (x.kind === 'empty') rows.push({ key: 'empty', tone: 'neutral', label: '空屋', note: '沒有人要搬' });
      else rows.push({ key: 'none', tone: 'warning', label: s.wording === 'idle' ? '沒有人用' : '還沒登記', note: '沒有紀錄，要先弄清楚有沒有人住' });
    }
    return rows;
  }
  const pendingMandates = (s) => signed(s, 'mandate').filter((c) => mandateEnd(c) >= (s.transfer ? s.transfer.date : s.today));
  // 過戶前就登記的結束日，如果落在過戶之後，過戶後還是一件待辦：陳先生要決定提早結束，還是讓它到期
  const mandateSettled = (s, c) => !!c.lastDay || mandateEnd(c) < s.today;
  function todos(s) {
    const sale = s.cases.find((c) => c.type === 'sale'); if (!sale) return [];
    const list = [], add = (id, text, done, act) => list.push({ id, text, done, act });
    s.units.forEach((u) => unitOutcomes(s, u.id).filter((o) => o.key === 'vacate').forEach((o) => add('vacate-' + u.id, u.name + '：' + (s.transfer ? '還沒搬走' : '交屋前搬空') + '（' + o.note + '）', false)));
    pendingMandates(s).forEach((c) => add('mandate-' + c.id, '結束委託管理合約（' + caseName(s, c) + '，' + c.who + (c.lastDay ? '，已登記做到 ' + c.lastDay : '') + '）', mandateSettled(s, c), mandateSettled(s, c) ? null : { type: 'endMandate', id: c.id }));
    if (signed(s, 'lease').some((c) => leaseOutcome(s, c).key !== 'over')) add('notify', '書面通知承租人換出租人', !!s.notified, s.notified ? null : { type: 'notify' });
    if (limitOf(s, 'mortgage')) add('mortgage', '房貸還清後，塗銷抵押登記', !!s.mortgageCleared, s.mortgageCleared ? null : { type: 'clearMortgage' });
    return list;
  }

  /* ---------- 日期與文件 ---------- */
  function upcoming(s) {
    const days = (d) => Math.round((Date.parse(d) - Date.parse(s.today)) / 864e5), out = [];
    signed(s, 'lease').filter((c) => !c.movedOut && !c.closedOn && !nextOf(s, c) && c.to >= s.today && c.to < FOREVER && (!s.transfer || landlord(s, c) === BUYER)).forEach((c) => out.push({ date: c.to, text: unitsLabel(s, c.units) + '合約到期（' + c.who + '）', kind: 'lease' }));
    if (!s.transfer) {
      signed(s, 'mandate').filter((c) => mandateEnd(c) >= s.today).forEach((c) => out.push({ date: mandateEnd(c), text: unitsLabel(s, c.units) + '委託' + (c.lastDay ? '結束' : '到期') + '（' + c.who + '）', kind: 'mandate' }));
      s.regs.filter((r) => r.kind === 'lend' && !r.replaced && r.to >= s.today).forEach((r) => out.push({ date: r.to, text: unitsLabel(s, r.units) + '借用到期（' + r.who + '）', kind: 'lend' }));
    }
    return out.map((x) => ({ ...x, days: days(x.date) })).sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  // 過戶之後陳先生看到的四項現況：停在過戶前一天
  const frozenForSeller = (s) => { if (!s.transfer) return s; const today = addDays(s.transfer.date, -1); const cases = s.cases.map((c) => (c.endedAfterSale ? { ...c, lastDay: c.lastDayAtSale } : c)); return { ...s, today, cases, transfer: null, mortgageCleared: s.mortgageCleared && s.mortgageCleared <= today ? s.mortgageCleared : null }; };

  /* ---------- 擋下的檢查 ---------- */
  function checkScope(s, kind, units) {
    if (s.transfer) return '房子已經過戶給買方，這裡只能看，不能再安排。';
    if (kind === 'sale') {
      if (units.length && units.length < s.units.length) return '這棟只有一個建號，不能單獨賣一層，但可以只出租一層。';
      if (s.cases.some((c) => c.type === 'sale')) return '已經有一件出售在等過戶。';
    }
    return units.length ? '' : '請選範圍。';
  }
  function checkRegister(s, units, from, to, kind) {
    for (const c of signed(s, 'lease')) {
      const u = share(units, c.units); if (!u || c.movedOut && c.movedOut <= from) continue;
      if (kind === 'empty' && !c.movedIn) continue; // 簽了約還沒入住時，仍得登記沒有人用
      const end = leaseEnd(s, c); if (!hit(from, to || FOREVER, c.from, end)) continue;
      if (end === FOREVER) return unitName(s, u) + '租給' + c.who + '，還住著，要先記錄點交還屋。';
      return unitName(s, u) + '租給' + c.who + '到 ' + end + '。';
    }
    return '';
  }
  function checkTerms(s, c, from, to) {
    const others = signed(s, c.type).filter((o) => o.id !== c.id && share(c.units, o.units));
    const endOf = c.type === 'lease' ? (o) => leaseEnd(s, o) : mandateEnd;
    const first = others.find((o) => hit(from, to, o.from, endOf(o)));
    if (first) {
      if (endOf(first) === FOREVER) return first.who + '還住著，要先記錄點交還屋。';
      let start = from, again; while ((again = others.find((o) => endOf(o) !== FOREVER && start >= o.from && start <= endOf(o)))) start = addDays(endOf(again), 1);
      if (start === from) start = addDays(endOf(first), 1);
      return c.type === 'lease' ? '和' + first.who + '的合約重疊，最早從 ' + start + ' 起。' : unitsLabel(s, first.units) + '已經委託' + first.who + '到 ' + endOf(first) + '，最早從 ' + start + ' 起。';
    }
    if (c.type === 'lease') {
      const r = s.regs.find((r) => r.kind === 'lend' && !r.replaced && share(c.units, r.units) && hit(from, to, r.from, lendEnd(s, r)));
      if (r) return unitsLabel(s, r.units) + '借給' + r.who + (r.to === FOREVER ? '，沒有定到哪一天' : lendEnd(s, r) === FOREVER ? '，過了期限還沒還' : '到 ' + lendEnd(s, r)) + '，請先登記' + r.who + '搬走。';
    }
    return '';
  }

  /* ---------- 動作 ---------- */
  class Stop extends Error {}
  const stop = (m) => { throw new Stop(m); };
  const need = (v, m) => { if (!v) stop(m); return v; };
  const amount = (v, m) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) stop(m); return n; };
  const AFTER_SALE = ['advance', 'setWording', 'depositBack', 'depositToBuyer', 'accept', 'endMandate', 'notify', 'clearMortgage', 'addEntry', 'attach'];
  const nid = (s, p) => p + ++s.seq;
  const pick = (s, a, type, m) => { const c = by(s.cases, a.id); if (!c || (type && c.type !== type)) stop(m || '請先選一件。'); return c; };
  const addDoc = (s, name, on, onId) => s.docs.push({ id: nid(s, 'd'), name, on, onId, date: s.today });
  const isSigned = (c) => { if (c.stage !== 'signed') stop('還沒簽完約，不能做這一步。'); return c; };

  const DO = {
    advance(s, a) { if (!isDate(a.to)) stop('請選日期。'); if (a.to < s.today) stop('示範日期只能往後跳。要回到前面，請按「回到這個情境的起點」。'); s.today = a.to; },
    setWording(s, a) { s.wording = a.wording; },

    // 安排：出租、委託管理、出售
    arrange(s, a) {
      const bad = checkScope(s, a.kind, a.units); if (bad) stop(bad);
      const c = { id: a.id || nid(s, 'c'), type: a.kind, units: a.units.slice(), createdOn: s.today };
      if (a.kind === 'sale') { Object.assign(c, { stage: 'signed', who: BUYER, signedOn: s.today }); s.cases.push(c); addDoc(s, s.units.length > 1 ? '整棟買賣合約' : '買賣合約', 'case', c.id); return; }
      Object.assign(c, a.who ? { stage: 'draft', who: a.who, skippedRecruit: true } : { stage: 'recruit', who: '' });
      s.cases.push(c);
    },
    agree(s, a) { const c = pick(s, a); if (c.stage !== 'recruit') stop('這一件已經有對方了。'); c.who = need((a.who || '').trim(), '請填對方是誰。'); c.stage = 'draft'; c.agreedOn = s.today; },
    fillTerms(s, a) {
      const c = pick(s, a); if (c.type === 'sale') stop('出售這一輪只示意，不填內容。');
      if (c.stage === 'recruit') stop('還沒談成，沒有案件可以填。'); if (c.stage !== 'draft') stop('已經送出簽名，內容不能再改。');
      if (!isDate(a.from) || !isDate(a.to)) stop('請填開始日和結束日。'); if (a.to < a.from) stop('結束日要在開始日之後。');
      const bad = checkTerms(s, c, a.from, a.to); if (bad) stop(bad);
      if (c.type === 'lease') { c.rent = amount(a.rent, '請填月租金，只填數字。'); c.deposit = Number(a.deposit) === 0 ? 0 : amount(a.deposit, '請填押金，只填數字。沒有就填 0。'); c.notarized = !!a.notarized; }
      else { c.fee = amount(a.fee, '請填每月代管費，只填數字。'); c.duties = '收租、修繕、點交'; }
      c.from = a.from; c.to = a.to;
    },
    sendSign(s, a) { const c = pick(s, a); if (c.stage === 'recruit') stop('還沒談成，沒有文件可以簽。'); if (c.stage !== 'draft') stop('這一件已經送出簽名了。'); if (!c.from) stop('日期和金額還沒填，不能送出簽名。'); c.stage = 'signing'; },
    signed(s, a) {
      const c = pick(s, a); if (c.stage !== 'signing') stop(c.stage === 'signed' ? '這一件已經簽完了。' : '還沒送出簽名。');
      const bad = checkTerms(s, c, c.from, c.to); if (bad) stop(bad);
      c.stage = 'signed'; c.signedOn = s.today; addDoc(s, unitsLabel(s, c.units) + (c.type === 'lease' ? '合約' : '委託管理合約'), 'case', c.id);
    },
    handIn(s, a) {
      const c = isSigned(pick(s, a, 'lease', '只有出租才有點交入住。')); if (c.movedIn) stop('承租人已經點交入住了。');
      if (s.today < c.from) stop('起租日是 ' + c.from + '，還沒到。'); if (s.today > c.to) stop('租期只到 ' + c.to + '，已經過了。');
      c.units.forEach((u) => { const x = useOf(s, u); if (x.kind === 'leased' || x.kind === 'overdue') { if (!by(s.cases, x.caseId).movedOut) stop(unitName(s, u) + '的' + x.who + '還沒點交還屋，' + c.who + '不能入住。'); } if (x.kind === 'lend' || x.kind === 'lendLate') stop(unitName(s, u) + '的' + x.who + '還沒登記搬走，' + c.who + '不能入住。'); });
      cutRegs(s, c.units, s.today, c.to, ['self', 'empty']); c.movedIn = s.today; addDoc(s, unitsLabel(s, c.units) + '點交紀錄', 'case', c.id);
    },
    noticeOut(s, a) { const c = isSigned(pick(s, a, 'lease', '只有出租才有退租。')); if (!c.movedIn) stop('承租人還沒入住，沒有退租可以登記。'); if (c.leavingOn || c.movedOut) stop('已經登記過退租了。'); c.leavingOn = s.today; },
    handOut(s, a) { const c = isSigned(pick(s, a, 'lease', '只有出租才有點交還屋。')); if (!c.movedIn) stop('承租人還沒入住，沒有房子可以還。'); if (c.movedOut) stop('已經點交還屋了。'); c.leavingOn = c.leavingOn || s.today; c.movedOut = s.today; addDoc(s, unitsLabel(s, c.units) + '還屋點交紀錄', 'case', c.id); },
    close(s, a) {
      const c = pick(s, a, 'lease', '只有出租要這樣結案。'); if (!c.movedOut) stop('承租人還沒點交還屋，不能結案。'); if (c.closedOn) stop('已經結案了。');
      deposits(s).filter((d) => d.caseId === c.id && d.held).forEach((d) => { if (d.at === 'agent') stop('押金還在業者，要先交回陳先生。'); s.entries.push({ id: nid(s, 'e'), date: s.today, item: unitsLabel(s, d.units) + '押金退還' + c.who, in: 0, out: d.amount, amount: d.amount, cat: '押金', units: d.units, caseId: c.id, dep: d.id, move: 'tenant' }); });
      c.closedOn = s.today;
    },
    endMandate(s, a) {
      const c = isSigned(pick(s, a, 'mandate', '只有委託管理要這樣結束。')); const d = a.lastDay; if (!isDate(d)) stop('請填做到哪一天。');
      if (mandateEnd(c) < s.today) stop('這份委託已經結束了。'); if (d < s.today) stop('最後一天不能早於今天。'); if (d > c.to) stop('委託本來就只到 ' + c.to + '。');
      if (s.transfer && !c.endedAfterSale) { c.lastDayAtSale = c.lastDay || null; c.endedAfterSale = true; }
      c.lastDay = d;
    },

    // 登記誰在用
    register(s, a) {
      const units = a.units || []; if (!units.length) stop('請選範圍。'); if (!isDate(a.from)) stop('請填從哪一天開始。');
      if (a.kind === 'lend') { need((a.who || '').trim(), '請填借給誰。'); if (!isDate(a.to)) stop('請填借到哪一天。'); }
      if (a.to && a.to < a.from) stop('結束日要在開始日之後。');
      const bad = checkRegister(s, units, a.from, a.to, a.kind); if (bad) stop(bad);
      cutRegs(s, units, a.from, a.to || FOREVER);
      s.regs.push({ id: a.id || nid(s, 'r'), kind: a.kind, units: units.slice(), who: (a.who || '').trim(), from: a.from, to: a.to || null, recordedOn: s.today });
    },

    // 現金帳
    addEntry(s, a) {
      if (!isDate(a.date)) stop('請填日期。'); if (a.date > s.today) stop('日期不能晚於今天，帳只記已經發生的。');
      need(CATS.includes(a.cat), '請選類別。'); const n = amount(a.amount, '請填金額，只填數字。'); need(a.units && a.units.length, '請選記在哪裡。');
      const c = a.caseId ? pick(s, { id: a.caseId }) : null;
      if (c && c.stage === 'recruit') stop('這一件還在招募，還沒有案件可以連。');
      if (a.cat === '押金') { if (a.dir === 'out') stop('押金交給誰或退給誰，請在押金那一筆記，不能當成一般的付款。'); if (!c || c.type !== 'lease') stop('押金要選是哪一件出租收的。'); DO.collect(s, { id: c.id, amount: n, date: a.date, holder: 'seller', item: (a.item || '').trim(), file: a.file }); return; }
      const id = a.id || nid(s, 'e');
      s.entries.push({ id, date: a.date, item: (a.item || '').trim() || a.cat, in: a.dir === 'in' ? n : 0, out: a.dir === 'in' ? 0 : n, cat: a.cat, units: a.units.slice(), caseId: a.caseId || null });
      if (a.file) addDoc(s, a.file, 'entry', id);
    },
    correct(s, a) {
      const e = by(s.entries, a.id); if (!e) stop('請選要修正哪一筆。'); if (e.dep) stop('押金要在押金那一筆處理，不能這樣修正。');
      if (e.fix === 'reverse') stop('這一筆是用來抵掉記錯的，不能再修正。'); if (s.entries.some((x) => x.fixes === e.id)) stop('這一筆修正過了。要再改，請修正後來那一筆。');
      const n = amount(a.amount, '請填正確的金額，只填數字。'), units = a.units && a.units.length ? a.units : e.units, cat = a.cat || e.cat;
      if (cat === '押金') stop('一般的帳不能改成押金，請到那件出租收押金。');
      if (n === (e.in || e.out) && cat === e.cat && units.join() === e.units.join()) stop('和原本那一筆一樣，沒有東西要修正。');
      const group = e.group || e.id; e.group = group;
      const at = s.entries.indexOf(e) + 1, rightId = a.newId || nid(s, 'e');
      s.docs.forEach((d) => { if (d.on === 'entry' && d.onId === e.id) { d.onId = rightId; e.docMoved = true; } }); // 收據跟到修正後那筆
      s.entries.splice(at, 0, { ...e, id: nid(s, 'e'), item: '抵掉記錯的：' + e.item, in: e.out, out: e.in, fix: 'reverse', fixes: e.id, group }, { ...e, id: rightId, docMoved: false, item: e.item.replace(/（修正後）$/, '') + '（修正後）', in: e.in ? n : 0, out: e.out ? n : 0, cat, units: units.slice(), fix: 'right', group });
    },
    attach(s, a) { const e = by(s.entries, a.id); if (!e) stop('請選要附在哪一筆。'); addDoc(s, need((a.name || '').trim(), '請填檔案名稱。'), 'entry', e.id); },
    collect(s, a) {
      const c = isSigned(pick(s, a, 'lease', '只有出租才有押金。')); if (c.movedOut) stop('合約已經結束，不能再收押金。');
      if (deposits(s).some((d) => d.caseId === c.id)) stop('這一件的押金已經收過了。'); const n = amount(a.amount || c.deposit, '這一件的押金是 0，沒有要收。');
      if (a.holder === 'agent' && !c.units.every((u) => mandateOf(s, u))) stop('這裡沒有業者在管，押金只能由陳先生收。');
      s.entries.push({ id: nid(s, 'e'), date: a.date || s.today, item: a.item || unitsLabel(s, c.units) + '押金' + (a.holder === 'agent' ? '，在業者' : ''), in: n, out: 0, cat: '押金', units: c.units.slice(), caseId: c.id, dep: a.depId || nid(s, 'p'), holder: a.holder || 'seller' });
      if (a.file) addDoc(s, a.file, 'entry', last(s.entries).id);
    },
    depositBack(s, a) { const d = deposits(s).find((x) => x.id === a.dep) || stop('請選哪一筆押金。'); if (d.at !== 'agent') stop('這筆押金不在業者手上。'); move(s, d, 'seller', '押金，業者交回' + SELLER); },
    depositToBuyer(s, a) { const d = deposits(s).find((x) => x.id === a.dep) || stop('請選哪一筆押金。'); if (d.why) stop(d.why + (d.why.endsWith('。') ? '' : '。')); move(s, d, 'buyer', '押金交給買方'); },

    // 賣掉
    transfer(s) { if (!s.cases.some((c) => c.type === 'sale')) stop('還沒有簽買賣合約，沒有過戶可以記。'); s.transfer = { date: s.today }; },
    accept(s, a) {
      if (!s.transfer) stop('還沒過戶，買方還不能選擇承接。'); const c = pick(s, a, 'lease', '只有合約才能承接。'), o = leaseOutcome(s, c);
      if (o.key === 'over') stop('這份合約沒有生效中的內容可以承接。'); if (o.key === 'follow') stop('這份合約已經跟著房子走，不用另外承接。'); if (c.takenOver) stop('買方已經承接了。');
      c.takenOver = s.today;
    },
    notify(s) { if (!s.cases.some((c) => c.type === 'sale')) stop('還沒有要賣，不用通知承租人換出租人。'); if (s.notified) stop('已經通知過了。'); s.notified = s.today; },
    clearMortgage(s) { if (s.mortgageCleared) stop('已經記過抵押塗銷了。'); s.mortgageCleared = s.today; },
  };
  function move(s, d, to, text) { s.entries.push({ id: nid(s, 'e'), date: s.today, item: unitsLabel(s, d.units) + text, in: 0, out: to === 'buyer' ? d.amount : 0, amount: d.amount, cat: '押金', units: d.units, caseId: d.caseId, dep: d.id, move: to }); }
  // 新的一段開始，原本那一段就結束在前一天；原本排在後面、被蓋到的，標成被取代
  function cutRegs(s, units, from, to, kinds) {
    s.regs.slice().forEach((r) => {
      if (r.replaced || (kinds && !kinds.includes(r.kind)) || !share(units, r.units)) return;
      const end = r.kind === 'lend' ? r.leftOn || FOREVER : r.to || FOREVER; if (!hit(from, to, r.from, end)) return;
      const rest = r.units.filter((u) => !units.includes(u)); // 一筆登記涵蓋好幾層、只動其中幾層時，拆開
      if (rest.length) { s.regs.push({ ...r, id: nid(s, 'r'), units: rest }); r.units = r.units.filter((u) => units.includes(u)); }
      if (r.from >= from) { r.replaced = true; return; }
      const stopOn = addDays(from, -1);
      if (r.to && r.to > stopOn) r.plannedTo = r.to;
      if (r.kind === 'lend') { r.leftOn = stopOn; if (r.to > stopOn) r.to = stopOn; } else r.to = stopOn;
    });
  }

  function apply(state, action) {
    const s = JSON.parse(JSON.stringify(state));
    try {
      if (!DO[action.type]) stop('沒有這個動作。');
      if (s.transfer && !AFTER_SALE.includes(action.type)) stop(['handIn', 'noticeOut', 'handOut', 'close', 'collect', 'sendSign', 'signed', 'fillTerms', 'agree'].includes(action.type) ? '房子已經過戶。過戶之後的簽約、點交和退租由誰記，還沒定。' : action.type === 'transfer' ? '已經記過過戶了。' : '房子已經過戶給買方，這裡只能看。');
      DO[action.type](s, action); return { state: s, blocked: '' };
    } catch (e) { if (e instanceof Stop) return { state, blocked: e.message }; throw e; }
  }

  // 一件事接下來能做的，第一個是主要的那一步
  function nextFor(s, c) {
    if (c.type === 'sale') return s.transfer ? [] : ['transfer'];
    if (c.type === 'mandate' && c.stage === 'signed') return mandateSettled(s, c) || mandateEnd(c) < s.today ? [] : ['endMandate'];
    if (s.transfer) return [];
    if (c.stage === 'recruit') return ['agree'];
    if (c.stage === 'draft') return c.from ? ['sendSign', 'fillTerms'] : ['fillTerms'];
    if (c.stage === 'signing') return ['signed'];
    if (c.closedOn) return [];
    if (c.movedOut) return ['close'];
    const money = c.deposit && !deposits(s).some((d) => d.caseId === c.id) ? ['collect'] : [];
    return !c.movedIn ? [...money, 'handIn'] : [...money, ...(c.leavingOn ? [] : ['noticeOut']), 'handOut'];
  }

  /* ---------- 剛才變了什麼 ---------- */
  function facts(s) {
    const f = [], add = (key, label, value) => f.push({ key, label, value });
    add('holder', '誰的', holder(s)); add('limits', '有什麼限制', limits(s));
    s.units.forEach((u) => {
      add('use-' + u.id, u.name + '誰在用', useText(s, u.id)); add('manage-' + u.id, u.name + '誰在管', manageOf(s, u.id).text);
      const w = waitingLeases(s, u.id); if (w.length) add('wait-' + u.id, u.name, w.map((c) => c.who + '已簽約，還沒入住').join('、'));
      if (s.cases.some((c) => c.type === 'sale')) add('sold-' + u.id, u.name + (s.transfer ? '賣掉的結果' : '預計賣掉的結果'), unitOutcomes(s, u.id).map((o) => o.label).join('、'));
    });
    s.cases.forEach((c) => { const p = progress(s, c); add('case-' + c.id, caseName(s, c), STEPS[p.step - 1] + '，' + (c.type === 'sale' ? p.flag : p.status + (p.flag ? '（' + p.flag + '）' : '')) + (c.from ? '，' + c.from + ' 到 ' + (c.lastDay || c.to) : '')); if (c.type === 'lease' && c.stage === 'signed') add('landlord-' + c.id, caseName(s, c) + '的出租人', landlord(s, c)); });
    const l = ledger(s); add('left', '剩多少', l.none ? '還沒有收支' : money(l.left)); add('entries', '現金帳', l.rows.length + ' 筆');
    const t = depositTotals(s); if (!s.transfer) add('deposit', '押金', money(t.held)); else { add('owed', '應交給買方、還沒交的押金', money(t.owed)); if (t.undecided) add('undecided', '等買方決定的押金', money(t.undecided)); }
    deposits(s).forEach((d) => add('dep-' + d.id, unitsLabel(s, d.units) + '押金 ' + money(d.amount), d.text));
    add('docs', '文件', s.docs.length + ' 份'); s.regs.filter((r) => !r.replaced).forEach((r) => add('reg-' + r.id, unitsLabel(s, r.units) + '登記', REG[r.kind] + (r.who ? r.who : '') + ' ' + r.from + (r.to ? ' 到 ' + r.to : ' 起')));
    if (s.notified) add('notified', '通知承租人', s.notified + ' 已通知');
    return f;
  }
  const REG = { self: '自己住', lend: '借給', empty: '沒有人用' };
  function changes(a, b) {
    const before = new Map(facts(a).map((x) => [x.key, x])), after = facts(b), keys = new Set(after.map((x) => x.key));
    return [...after.filter((x) => !before.has(x.key) || before.get(x.key).value !== x.value).map((x) => ({ ...x, was: before.has(x.key) ? before.get(x.key).value : null })), ...[...before.values()].filter((x) => !keys.has(x.key) && x.key !== 'deposit').map((x) => ({ ...x, was: x.value, value: null }))];
  }

  return { actions: Object.keys(DO), nextOf, against, agreed, tenancyEnd, voided, nextFor, SELLER, BUYER, CATS, STEPS, REG, apply, changes, facts, useOf, useText, useSummary, waitingLeases, manageOf, manageSummary, mandateEnd, holder, limits, landlord, progress, stepStatuses, isPast, ledger, deposits, depositTotals, leaseOutcome, unitOutcomes, todos, upcoming, frozenForSeller, checkScope, checkRegister, checkTerms, caseName, unitsLabel, addDays, addYears, money };
})();

export { AssetRules };