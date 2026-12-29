// 一件委託代管現在怎樣、能做什麼。
import { R, addDays, agentHolds, backItems, cj, label, feeSkips, feeIn, mandateEnd, mandateSkip, mandateStep, noticeSkip, type Case, type State } from './store';
import { depositBack, dayCheck, type Now } from './lease-acts';
import { consentNow, seizedNow, signLines } from './title-acts';
import { PATH, termsPath, yuan, type Act, type Status, type Ui } from './ui';

export function mandateStatus(s: State, m: Case): Status {
  return (
    {
      finding: { label: '找業者中', tone: 'progress' },
      draft: { label: '委託管理合約還沒送出', tone: 'neutral' },
      signing: { label: '等業者簽名', tone: 'progress' },
      waiting: { label: '簽好了，還沒開始', tone: 'warning' },
      running: m.lastDay && m.lastDay < m.to ? { label: `做到 ${m.lastDay}`, tone: 'warning' } : { label: '代管中', tone: 'success' },
      returning: { label: '委託到期，還在交還', tone: 'warning' },
      done: { label: '已交還', tone: 'neutral' },
    } as const
  )[mandateStep(s, m)] as Status;
}

export function mandateActs(ui: Ui, m: Case) {
  const { s, act } = ui;
  const { id, who } = m;
  const where = label(s, m.units);
  const { net, how } = agentHolds(s, m);
  const got = (key: string, title: string, notice: string): Act => ({ label: `記下收到${title}`, ask: () => ({ title: `${who}把${title}交給你了？`, text: `日期會記成今天，${s.today}。`, ok: '記下來', go: () => act([{ type: 'back', id, key }], notice) }) });
  return {
    fill: { label: '填寫委託管理合約', href: termsPath(m) } as Act,
    edit: { label: '修改委託管理合約', href: termsPath(m) } as Act,
    drop: { label: '先不委託', ask: () => ({ title: '先不委託業者？', text: cj(`這件事會拿掉，填過的內容也會清掉。${where}仍由你自己管。`), ok: '先不委託', cancel: '繼續辦', go: () => act([{ type: 'drop', id }], cj(`${where}先不委託，由你自己管。`), PATH.house) }) } as Act,
    send: { label: '簽名並送出', ask: () => ({ title: `簽名，並把委託管理合約寄給${who}？`, text: '送出後，內容就不能直接改了。', lines: [...mandateLines(m), ...signLines(s, 'mandate')], ok: '簽名並送出', go: () => act([{ type: 'sendSign', id }], `你簽好了，已經寄給${who}。`) }) } as Act,
    pull: { label: '收回委託管理合約', ask: () => ({ title: `把寄給${who}的委託管理合約收回來？`, text: `收回後${who}就不能簽這一份。你可以改內容，再寄一次。`, ok: '收回委託管理合約', go: () => act([{ type: 'pullBack', id }], '委託管理合約收回來了，可以修改。') }) } as Act,
    deliver: {
      label: '記下業者交來租金',
      ask: () => ({ title: `記下${who}交來租金`, text: cj(`${how}，${net < 0 ? `你要補給${who} ${yuan(-net)}` : `要交給你 ${yuan(net)}`}。`), fields: [{ id: 'date', label: '哪一天收到', kind: 'date' }], init: { date: s.today }, check: dayCheck(s), ok: '記下來', go: (v) => act([{ type: 'deliver', id, date: v.date }], `記下${who}交來 ${yuan(net)}。`) }),
    } as Act,
    undeliver: { label: (m.delivered?.at(-1)?.amount ?? 0) < 0 ? '修正：還沒付代管費' : '修正：還沒收到租金', ask: () => ({ title: (m.delivered?.at(-1)?.amount ?? 0) < 0 ? '拿掉最近一次付代管費的紀錄？' : '拿掉最近一次收到租金的紀錄？', text: (m.delivered?.at(-1)?.amount ?? 0) < 0 ? `${m.delivered.at(-1).on} 記的付給${who} ${yuan(-m.delivered.at(-1).amount)}，會變回還沒付。` : `${m.delivered?.at(-1)?.on} 記的 ${yuan(m.delivered?.at(-1)?.amount ?? 0)}，會變回還在${who}那裡。`, ok: '拿掉紀錄', go: () => act([{ type: 'undeliver', id }], '最近一次的紀錄拿掉了。') }) } as Act,
    end: {
      label: '提早結束委託',
      ask: () => ({
        // 記過了再打開，就是改日期：帶著原本記的那一天
        title: m.lastDay ? `修正${who}做到哪一天` : `和${who}提早結束委託`,
        text: m.lastDay ? `現在記的是 ${m.lastDay}，合約原本到 ${m.to}。` : `原本到 ${m.to}。先和業者說好，再記下最後一天。`,
        fields: [{ id: 'date', label: '做到哪一天', kind: 'date' }],
        init: { date: m.lastDay ?? '' },
        check: (v): Record<string, string> => ({ date: v.date === m.lastDay ? '和現在記的一樣，不用改。' : v.date < s.today ? `不能早於今天 ${s.today}。` : v.date > m.to ? `委託本來就只到 ${m.to}。` : '' }),
        ok: '記下來',
        go: (v) => act([{ type: 'endMandate', id, lastDay: v.date }], `記下${who}做到 ${v.date}。`),
      }),
    } as Act,
    /* 代收的租金不夠扣代管費：你付給業者，付了才算進支出 */
    pay: {
      label: '記下付了代管費',
      ask: () => ({
        title: `付給${who} ${yuan(-net)}了？`,
        text: `${how}。代收的租金不夠扣，差的 ${yuan(-net)}要由你付給${who}。付了才算進支出。`,
        fields: [{ id: 'date', label: '哪一天付的', kind: 'date' }],
        init: { date: s.today },
        check: dayCheck(s),
        ok: '記下來',
        go: (v) => act([{ type: 'deliver', id, date: v.date }], `記下 ${v.date} 付給${who} ${yuan(-net)}。`),
      }),
    } as Act,
    unend: { label: '修正：照原本的日子結束', ask: () => ({ title: `改回管到 ${m.to}？`, text: `${who}會照合約繼續管，提早結束的那一天會拿掉。`, ok: `改回管到 ${m.to}`, go: () => act([{ type: 'unendMandate', id }], `${who}照原本的約定管到 ${m.to}。`) }) } as Act,
    docs: got('docs', '合約與點交文件', '合約與點交文件收到了。'),
    keys: got('keys', '鑰匙', '鑰匙收到了。'),
    notice: { label: '記下已通知承租人', ask: () => ({ title: '已經通知承租人改付給你？', text: `從 ${addDays(mandateEnd(m), 1)} 起，租金付給你，報修也找你。`, ok: '記下來', go: () => act([{ type: 'back', id, key: 'notice' }], '承租人通知好了。') }) } as Act,
    unback: (key: string, title: string): Act => ({
      label: '修正',
      name: `修正：${title}`,
      ask: () => ({
        title: `拿掉「${title}」的紀錄？`,
        text: '會變回還沒辦好。',
        ok: '拿掉紀錄',
        go: () => {
          if (key === 'money') return act([{ type: 'undeliver', id }], '最近一次的紀錄拿掉了。');
          const deps = key === 'deposit' ? R.deposits(s).filter((d: Case) => d.at === 'seller' && d.units.some((u: string) => m.units.includes(u)) && s.entries.some((e: Case) => e.dep === d.id && e.move === 'seller')) : [];
          return act([...deps.map((d: Case) => ({ type: 'toAgent', dep: d.id })), { type: 'unback', id, key }], `「${title}」變回還沒辦好。`);
        },
      }),
    }),
  };
}
export const mandateLines = (m: Case) => [`業者：${m.who}`, `期間：${m.from} 到 ${m.to}`, `每月代管費：${yuan(m.fee)}`, '做什麼：收租、修繕、點交', ...(m.email ? [`寄到：${m.email}`] : [])];

/** 交還清單每一項要按的按鈕。 */
export function backAct(ui: Ui, m: Case, item: ReturnType<typeof backItems>[number]): Act | null {
  const a = mandateActs(ui, m);
  if (item.done || item.waiting) return null;
  if (item.key === 'deposit') return depositBack(ui, item.deps![0], m);
  return { money: agentHolds(ui.s, m).net < 0 ? a.pay : a.deliver, docs: a.docs, keys: a.keys, notice: a.notice }[item.key] ?? null;
}

export function mandateNow(ui: Ui, m: Case): Now & { turn: boolean; late: boolean } {
  const { s } = ui;
  const a = mandateActs(ui, m);
  const who = m.who;
  const skip = mandateSkip(s, m);
  const paid = m.delivered?.length ? [a.undeliver] : [];
  const now = (headline: string, detail: string, rest: Partial<Now> = {}, turn = true, late = false) => ({ headline: cj(headline), detail: cj(detail), ...rest, turn, late });
  switch (mandateStep(s, m)) {
    case 'finding':
      return now('找到業者了嗎？', '談好期間和代管費之後，按「填寫委託管理合約」。還在找的話，可以先離開。', { main: a.fill, more: [a.drop] });
    case 'draft': {
      const seized = seizedNow(ui, a.edit, a.drop);
      if (seized) return { ...seized, turn: true, late: false };
      const ask = consentNow(ui, m, a.edit, a.drop);
      if (ask) return { ...ask, turn: !!ask.main, late: false };
      return now('委託管理合約寫好了，請你簽名', `先看過下面的內容。你簽名之後，會寄到 ${m.email}，請${who}簽。`, { main: a.send, second: [a.edit], more: [a.drop] });
    }
    case 'signing':
      return now(`你簽好了，等${who}簽名`, `已經寄到 ${m.email}。對方簽好後，這裡會自動變成下一步。`, { more: [a.pull], skip }, false);
    case 'waiting':
      return now(`等到 ${m.from}，${who}開始代管`, '在那之前，收租和修繕仍由你自己來。', { skip }, false);
    case 'running': {
      const { net, fee } = agentHolds(s, m);
      const month = s.today.slice(0, 7);
      const note = feeIn(s, m, month) ? `${month} 的代管費${who}記過了。` : `${month} 的代管費${who}還沒記。`;
      const skips = s.transfer ? [] : feeSkips(s, m);
      const until = m.lastDay && m.lastDay < m.to ? `做到 ${m.lastDay}。` : `約定到 ${m.to}。`;
      const end = s.transfer ? [] : m.lastDay ? [a.unend] : [a.end];
      if (net > 0) return now(`${who}代收了租金，還有 ${yuan(net)}沒交給你`, `${fee ? `已經減掉${who}記的代管費 ${yuan(fee)}。` : ''}收到之後記下來。${note}${until}`, { main: a.deliver, more: [...paid, ...end], skips });
      if (net < 0) return now(`還要付${who}代管費 ${yuan(-net)}`, `${who}記了代管費 ${yuan(fee)}，代收的租金不夠扣。付了之後記下來。還沒付以前，不算進你的支出。${until}`, { main: a.pay, more: [...paid, ...end], skips });
      return now(`${who}代管中`, `收租、修繕和點交由${who}做。${note}${until}`, { more: [...paid, ...end], skips }, false);
    }
    case 'returning': {
      const left = backItems(s, m).filter((i) => !i.done);
      const first = left.map((i) => backAct(ui, m, i)).find(Boolean) ?? null;
      const wait = !first && left.some((i) => i.waiting);
      return now(wait ? `等${who}通知承租人` : `委託在 ${mandateEnd(m)} 結束了，還有 ${left.length} 件沒交還`, wait ? '其他都交還了。' : '一件一件收回來，之後由你自己管。', { main: first, skip: wait ? noticeSkip(m) : null }, !!first, true);
    }
    default:
      return now('都交還給你了', cj(`${label(s, m.units)}現在由你自己管。`), {}, false);
  }
}
