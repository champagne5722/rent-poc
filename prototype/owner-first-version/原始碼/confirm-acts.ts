// 等承租人確認的那一段：屋主看得到寄了沒、打開了沒、確認了沒，能重寄、改用當面或紙本、收回更正。
import type { FieldDef } from './form';
import type { Now } from './lease-acts';
import { NO_END, askSkips, askTurn, badDay, cj, isHand, label, objected, slipsOf, waitOf, type Case, type Confirm, type State } from './store';
import type { Act, Status, Ui } from './ui';

export const RIGHTS = '雙方同意的解除，不影響任何一方依契約或法律能主張的權利。';
const WORD: Record<Confirm['kind'], string> = { in: '入住點交', out: '搬走點交', rescind: '解除租約', stay: '不搬了', sign: '紙本租約' };
/** 點交和紙本租約要的是「確認」，解除和不搬了要的是「同意」。 */
export const verbOf = (x: Confirm) => (x.kind === 'rescind' || x.kind === 'stay' ? '同意' : '確認');
export const wordOf = (x: Confirm) => WORD[x.kind];
const said = (x: Confirm) => x.notes.filter((n) => n.who === 'tenant').at(-1)?.text ?? '';

export function askStatus(s: State, x: Confirm): Status {
  if (objected(x)) return { label: `承租人不同意${WORD[x.kind]}`, tone: 'error' };
  if (x.sent && s.today > x.until) return { label: '確認連結過期了', tone: 'warning' };
  return { label: `等承租人${verbOf(x)}${WORD[x.kind]}`, tone: x.sent || x.by ? 'progress' : 'warning' };
}

const HOW = (c: Case): FieldDef[] => [
  {
    id: 'how',
    label: '怎麼請承租人確認',
    kind: 'radio',
    options: [
      { value: 'link', label: '寄連結給對方確認', note: c.email ? `寄到 ${c.email}，30 天內都能按` : undefined, off: c.email ? undefined : '還沒有對方的 Email' },
      { value: 'onsite', label: '對方在現場，當面確認了', note: '由你自己記下來，馬上算數。沒有對方的簽名，之後有爭議時比較難證明' },
      { value: 'paper', label: '對方在紙本上簽名了', note: '放上簽好的那一張，馬上算數' },
    ],
  },
  { id: 'file', label: '簽好名的點交紀錄', kind: 'file', show: (v) => v.how === 'paper' },
  { id: 'proof', label: '佐證', kind: 'file', optional: true, hint: '例如現場合照、對方傳來的訊息。沒放也能記，紀錄會寫「沒有附佐證」。', show: (v) => v.how === 'onsite' },
];
/** 送出點交。again 是對方確認以前更正：舊的那一份作廢，重新寄。 */
export function handAct(ui: Ui, c: Case, kind: 'in' | 'out', again?: Confirm): Act {
  const { s, act } = ui;
  const { id, who } = c;
  const where = label(s, c.units);
  const word = kind === 'in' ? '入住' : '搬走';
  return {
    label: again ? '更正後重寄' : `記下${word}`,
    ask: () => ({
      title: cj(again ? `更正${word}點交，再請${who}確認` : kind === 'in' ? `和${who}點交，入住${where}` : `和${who}點交，搬走`),
      text: `${kind === 'in' ? '一起看過屋況、交了鑰匙之後再填。' : '一起看過屋況、收回鑰匙之後再填。押金下一步再退。'}${who}確認了才算${word}。確認之後不能改，也不能取消。`,
      fields: [
        { id: 'date', label: `哪一天${word}`, kind: 'date', half: true },
        { id: 'meter', label: '電表度數', kind: 'text', half: true, optional: true, placeholder: '例如：1204' },
        { id: 'photo', label: '屋況照片', kind: 'file', optional: true },
        ...HOW(c),
      ],
      init: { date: again?.day ?? s.today, meter: again?.meter ?? '', photo: again?.photo ?? '', how: c.email ? 'link' : 'onsite' },
      check: (v) => ({ date: kind === 'in' ? badDay.moveIn(s, c, v.date) : badDay.moveOut(s, c, v.date) }),
      ok: '送出',
      go: (v) =>
        act(
          [{ type: 'handSend', id, kind, date: v.date, meter: v.meter, photo: v.photo, again: !!again, direct: v.how !== 'link' }, ...(v.how === 'link' ? [] : [{ type: 'confirm', id, how: v.how, file: v.how === 'paper' ? v.file : v.proof }])],
          v.how === 'link' ? `${word}點交寄給${who}了，等對方確認。` : cj(kind === 'in' ? `${who} ${v.date} 住進${where}。` : `${who} ${v.date} 搬走，接著退押金。`),
        ),
    }),
  };
}

/** 示意的網址：這份原型不連網，真的連結由平台產生。 */
const linkOf = (x: Confirm) => `https://rent.example/confirm/${x.id}-${x.times}`;
export function askActs(ui: Ui, c: Case, x: Confirm) {
  const { s, act } = ui;
  const { id, who } = c;
  const word = WORD[x.kind];
  const back: Record<Confirm['kind'], [string, string, string, string]> = {
    in: ['更正：還沒入住', '收回入住點交？', `${who}還沒確認，所以能收回。收回後連結就不能用，變回還沒入住。`, '入住點交收回了，變回還沒入住。'],
    out: ['更正：還沒搬走', '收回搬走點交？', `${who}還沒確認，所以能收回。收回後連結就不能用，變回還住著。`, '搬走點交收回了，變回還住著。'],
    rescind: ['收回，租約照舊', '收回解除？', `${who}就不用回覆了，租約照舊。要改金額，也是先收回再重新送。`, '收回了，租約照舊。'],
    stay: ['不用問了，照原本搬', '收回「不搬了」？', `照原本的日子，住到 ${c.leaveDate}。`, `照原本的日子，住到 ${c.leaveDate}。`],
    sign: ['收回上傳的租約', '收回上傳的紙本？', '連結會失效，可以重新上傳。', '上傳的紙本收回了。'],
  };
  const [label_, title, text, done] = back[x.kind];
  return {
    resend: {
      label: x.kind === 'sign' ? '重新產生連結' : x.sent ? '重寄連結' : '改寄連結給對方',
      ask: () => ({
        title: x.kind === 'sign' ? '重新產生確認連結？' : `把確認連結寄給${who}`,
        text: `${x.sent ? '新的寄出之後，舊的連結就不能用了。' : ''}${isHand(x) ? '從今天起 30 天內都能按。' : x.kind === 'sign' ? `7 天內有效。由你自己交給${who}，平台不寄信。` : `期限不變，到 ${x.until}。`}`,
        fields: x.kind === 'sign' ? [] : [{ id: 'email', label: '承租人 Email', kind: 'email', placeholder: '例如：name@example.com' }],
        init: { email: c.email ?? '' },
        ok: x.kind === 'sign' ? '重新產生' : '寄出',
        go: (v) => act([{ type: 'resend', id, email: v.email }], x.kind === 'sign' ? `新的連結做好了，請交給${who}。` : `連結寄到 ${v.email} 了。`),
      }),
    } as Act,
    onsite: {
      label: x.sent ? '改用當面或紙本確認' : '記下當面或紙本確認',
      ask: () => ({
        title: `${who}當面確認${word}了？`,
        text: '對方要看過點交的內容，也同意。紀錄會寫明是你自己記的、有沒有附佐證。確認之後不能改，也不能取消。',
        fields: [{ ...HOW(c)[0], options: HOW(c)[0].options!.slice(1) }, ...HOW(c).slice(1)],
        init: { how: 'onsite' },
        ok: '記下確認',
        go: (v) => act([{ type: 'confirm', id, how: v.how, file: v.how === 'paper' ? v.file : v.proof }], cj(x.kind === 'in' ? `${who} ${x.day} 住進${label(s, c.units)}。` : `${who} ${x.day} 搬走，接著退押金。`)),
      }),
    } as Act,
    link: {
      label: '複製確認連結',
      ask: () => ({
        title: `把確認連結交給${who}`,
        text: `用 LINE 或簡訊傳給對方，或當面給他看。${x.until} 以前有效，${who}確認是自己簽的，租約才生效。`,
        lines: [linkOf(x)],
        ok: '複製連結',
        go: () => {
          void navigator.clipboard?.writeText(linkOf(x)).catch(() => undefined);
          return act([], `連結複製好了，請交給${who}。`);
        },
      }),
    } as Act,
    paper: {
      label: x.sent ? '改用紙本' : '上傳雙方簽好的紙本',
      ask: () => ({
        title: '上傳雙方簽好的紙本',
        text: `內容要和這一份相同，雙方在同一張紙上簽名。上傳就算${who}同意了，不能復原。之後把同一份交給${who}，對方有意見可以提出來。`,
        lines: x.lines,
        fields: [{ id: 'file', label: '雙方簽好的紙本', kind: 'file' }],
        ok: '上傳，記下同意',
        go: (v) => act([{ type: 'confirm', id, how: 'paper', file: v.file }], x.kind === 'rescind' ? '雙方簽好了，租約解除。' : `雙方簽好了，${who}照原本的租約${c.to === NO_END ? '繼續住' : `住到 ${c.to}`}。`),
      }),
    } as Act,
    urge: {
      label: '承租人沒有來點交',
      ask: () => ({
        title: `${who}沒有來點交，或不肯確認`,
        text: '先催告，也就是用寫得出日期的方式通知對方來辦，例如存證信函。催了還是沒來，再記在這裡，就能往下退押金。這裡只記錄，不判斷誰對誰錯。',
        fields: [{ id: 'date', label: '哪一天催告的', kind: 'date' }],
        check: (v): Record<string, string> => ({ date: v.date > s.today ? `今天是 ${s.today}，還沒到這一天。` : '' }),
        ok: '記下來，往下結清',
        go: (v) => act([{ type: 'confirm', id, how: 'urge', urged: v.date }], `記下 ${v.date} 催告過，接著退押金。`),
      }),
    } as Act,
    back: { label: label_, ask: () => ({ title, text, ok: label_.replace('更正：', '').startsWith('還沒') ? '收回點交' : '收回', go: () => act([{ type: 'withdraw', id }], done) }) } as Act,
  };
}

/** 寄了沒、打開了沒、到哪天，一句話。 */
export function sentText(x: Confirm): string {
  if (x.kind === 'sign') return `連結 ${x.sent} 做好，由你交給對方，${x.opened ? `${x.opened} 打開過` : '還沒打開'}。${x.until} 以前都能確認。`;
  return x.sent ? `${x.sent} 寄到 ${x.email}，${x.opened ? `${x.opened} 打開過，${objected(x) ? '寫了不同意' : '還沒回覆'}` : '還沒打開'}。${x.until} 以前都能${verbOf(x)}。` : '';
}
/** 等確認的時候，這一件現在怎樣、能做什麼。 */
export function askNow(ui: Ui, c: Case, x: Confirm): Now {
  const { s } = ui;
  const a = askActs(ui, c, x);
  const who = c.who;
  const word = WORD[x.kind];
  const hand = isHand(x);
  const bad = objected(x);
  const late = s.today > x.until;
  const skips = askSkips(s, c, x);
  const out = (headline: string, detail: string, rest: Partial<Now> = {}): Now => ({ headline: cj(headline), detail: cj(detail), skips, ...rest });
  const after = { in: '確認了才算入住', out: '確認了才算搬走，接著退押金', rescind: `${x.until} 以前沒有回覆，租約就照舊`, stay: `${x.until} 以前沒有回覆，就照原本的日子，住到 ${c.leaveDate}`, sign: '確認了，租約才生效' }[x.kind];
  if (x.by) return out(bad ? `${who}不同意${word}` : `等${who}確認${word}`, bad ? `對方寫：「${said(x)}」。由${x.by}和對方談好，再更正重寄。` : !x.sent ? `沒有對方的 Email，由${x.by}當面請對方確認。` : late ? `連結 ${x.until} 過期了，由${x.by}重寄。` : `點交由${x.by}辦。${sentText(x)}`);
  const other = hand ? a.onsite : a.paper;
  const urge = x.kind === 'out' ? [a.urge] : [];
  if (bad) return out(`${who}不同意${word}`, `對方寫：「${said(x)}」。和對方談好，再更正重寄；雙方當面看過，也可以直接記下。`, { main: handAct(ui, c, x.kind as 'in' | 'out', x), second: [other], more: [a.back, ...urge] });
  if (x.kind === 'sign') return out(late ? '確認連結過期了' : `等${who}確認這是自己簽的`, late ? `${x.until} 以前沒有確認。重新產生一個，再交給${who}。` : `${sentText(x)}${after}。`, late ? { main: a.resend, more: [a.back] } : { main: a.link, second: [a.resend], more: [a.back] });
  if (!x.sent) return out(hand ? `請${who}當面確認${word}` : `請${who}在紙本上簽名`, hand ? `還沒有對方的 Email。${after}。` : `沒有對方的 Email，要雙方在同一張紙上簽名。${after}。`, { main: other, second: [a.resend], more: [a.back, ...urge] });
  if (late) return out(`${who}沒有在期限內確認${word}`, `連結 ${x.until} 過期了。重寄一次，或當面確認。`, { main: a.resend, second: [other], more: [handAct(ui, c, x.kind as 'in' | 'out', x), a.back, ...urge] });
  return out(`等${who}${verbOf(x)}${word}`, `${sentText(x)}${after}。`, { second: [a.resend, other], more: [...(hand ? [handAct(ui, c, x.kind as 'in' | 'out', x)] : []), a.back, ...urge] });
}
export { askTurn, waitOf };

/** 沒有 Email 的承租人：文件印出來交給對方，記下哪天交的。 */
export const slipsLeft = (c: Case) => slipsOf(c).filter((x) => !x.given);
export const gaveAct = ({ s, act }: Ui, c: Case): Act => ({
  label: '記下交給對方了',
  name: cj(`記下交給${c.who}了：${label(s, c.units)}${c.renewOf ? '續約' : ''}`),
  ask: () => ({
    title: `印出來交給${c.who}了？`,
    text: '沒有對方的 Email，寄不出去，所以要印出來親手交。',
    lines: slipsLeft(c).map((x) => x.text),
    fields: [{ id: 'date', label: '哪一天交的', kind: 'date' }],
    init: { date: s.today },
    check: (v) => ({ date: v.date > s.today ? `今天是 ${s.today}，還沒到這一天。` : '' }),
    ok: '記下來',
    go: (v) => act([{ type: 'gave', id: c.id, date: v.date }], `記下 ${v.date} 交給${c.who}。`),
  }),
});
