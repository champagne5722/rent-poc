// 屋主看到的「承租人確認」一段，和承租人從信裡打開的那一頁（示意）。承租人沒有帳號，也不用登入。
import { asksOf, howText, isHand, objected, slipsOf, waitOf, cj, label, type Case, type Confirm } from './store';
import { Grid, Part, Strong, Tag } from './content';
import { RIGHTS, askStatus, gaveAct, sentText, slipsLeft, verbOf, wordOf } from './confirm-acts';
import { ActButton, rentPath, tenantPath, useUi, type Act } from './ui';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { Button } from '@/components/reui/official/ui/button';

const List = ({ items }: { items: readonly string[] }) => (
  <ul className="flex flex-col gap-1">
    {items.map((x) => (
      <li key={x} className="wrap-anywhere tabular-nums">
        {cj(x)}
      </li>
    ))}
  </ul>
);
const Notes = ({ x, who, me }: { x: Confirm; who: string; me: 'tenant' | 'owner' }) => (x.notes.length ? <List items={x.notes.map((n) => `${n.on}，${n.who === me ? '你' : n.who === 'tenant' ? who : '出租人'}寫：「${n.text}」`)} /> : null);

/** 還在等的那一份：寄到哪、打開了沒、內容、對方寫了什麼。下面是以前確認過的。 */
export function AskPart({ c }: { c: Case }) {
  const ui = useUi();
  const { s, act } = ui;
  const x = waitOf(c);
  const past = asksOf(c).filter((y) => y !== x);
  if (!x && !past.length) return null;
  const see: Act = { label: '看承租人打開的畫面', run: () => void act([{ type: 'opened', id: c.id }], '', tenantPath(c.id)) };
  const note = (y: Confirm): Act => ({
    label: '加補充',
    name: `加補充：${y.on} ${wordOf(y)}`,
    ask: () => ({ title: '加一則補充紀錄', text: '確認過的內容不能改。有要說明的，寫在這裡，雙方都看得到。', fields: [{ id: 'text', label: '補充什麼', kind: 'text', placeholder: '例如：冷氣遙控器隔天補交' }], ok: '加上去', go: (v) => act([{ type: 'note', id: c.id, ask: y.id, text: v.text }], '補充紀錄加好了。') }),
  });
  const result = (y: Confirm) => (y.state === 'ok' ? howText(y) : y.state === 'no' ? (y.kind === 'sign' ? '對方說不是自己簽的' : '不同意') : (y.why ?? '收回了'));
  return (
    <Part title="承租人確認" tag={x ? askStatus(s, x) : undefined}>
      {x && (
        <>
          <p className="wrap-anywhere">
            {cj(x.sent ? sentText(x) : `沒有寄連結。${x.by ? `由${x.by}` : '由你'}當面或用紙本請對方${verbOf(x)}。`)}
            {x.times > 1 && ` 這是第 ${x.times} 次寄，前面的都不能用了。`}
          </p>
          <List items={x.lines} />
          <Notes x={x} who={c.who} me="owner" />
          {x.sent && s.today <= x.until && (
            <div>
              <ActButton act={see} />
            </div>
          )}
        </>
      )}
      {past.length > 0 && (
        <Grid
          head={['日期', '什麼事', '結果', '能做的事']}
          rows={[...past].reverse().map((y) => ({
            id: y.id,
            cells: [
              y.doneOn ?? y.on,
              <Strong key="k">{wordOf(y)}</Strong>,
              <div key="r" className="flex flex-col gap-1">
                <span>{cj(result(y))}</span>
                <Notes x={y} who={c.who} me="owner" />
              </div>,
              y.state === 'ok' && isHand(y) ? <ActButton key="a" act={note(y)} /> : null,
            ],
          }))}
        />
      )}
    </Part>
  );
}
/** 沒有 Email 的承租人，要印出來親手交的文件。 */
export function SlipPart({ c }: { c: Case }) {
  const ui = useUi();
  const all = slipsOf(c);
  if (!all.length) return null;
  return (
    <Part title="印出來交給承租人的" note="沒有對方的 Email，寄不出去">
      <Grid head={['日期', '文件', '交給對方了嗎']} rows={[...all].reverse().map((x) => ({ id: x.id, cells: [x.on, x.text, x.given ? `${x.given} 交了` : '還沒'] }))} />
      {slipsLeft(c).length > 0 && (
        <div>
          <ActButton act={{ ...gaveAct(ui, c), name: undefined }} />
        </div>
      )}
    </Part>
  );
}

const TITLE: Record<Confirm['kind'], string> = { in: '確認入住點交', out: '確認搬走點交', rescind: '要不要同意解除租約', stay: '要不要同意繼續住', sign: '確認這是你簽的租約' };
const YES: Record<Confirm['kind'], string> = { in: '內容沒錯，確認', out: '內容沒錯，確認', rescind: '同意解除', stay: '同意', sign: '是我簽的' };
const NO: Record<Confirm['kind'], string> = { in: '有地方不同意', out: '有地方不同意', rescind: '不同意', stay: '不同意', sign: '不是我簽的' };
const LEAD: Record<Confirm['kind'], string> = {
  in: '出租人記下你們一起看過的屋況。內容沒錯就按確認，確認之後雙方都不能改。',
  out: '出租人記下你搬走時的屋況。內容沒錯就按確認，確認之後雙方都不能改，接著退還押金。',
  rescind: '租期還沒開始，出租人想和你解除租約。你同意才算數；不同意，租約照舊。',
  stay: '出租人說你們改成不搬了。你同意才算數；不同意，照原本說好的日子搬。',
  sign: '出租人上傳了紙本租約。上面是不是你簽的名？你確認了，租約才生效。',
};
const DONE = { ok: { in: '你確認了入住點交。', out: '你確認了搬走點交。', rescind: '你同意了，租約解除。', stay: '你同意了，照原本的租約住。', sign: '你確認了，租約生效。' }, no: { in: '', out: '', rescind: '你不同意，租約照舊。', stay: '你不同意，照原本說好的日子搬。', sign: '你說這不是你簽的，出租人會看到。' } };

/** 承租人那一頁。只是示意，讓流程按得過去。 */
export function TenantPage({ c, x }: { c: Case; x: Confirm }) {
  const ui = useUi();
  const { s, act } = ui;
  const open = x.state === 'wait' && s.today <= x.until;
  const hand = isHand(x);
  const yes = () => act([{ type: 'confirm', id: c.id, how: 'link' }], '');
  const no: Act = {
    label: NO[x.kind],
    ask: () => ({
      title: hand ? '哪裡不同意？' : `${NO[x.kind]}？`,
      text: hand ? '寫下來，出租人會看到。這不算確認，之後還是可以按確認。' : '送出之後，這一份就結束，連結也不能再用。',
      fields: [{ id: 'text', label: hand ? '寫明哪裡不同意' : '想說的話', kind: 'text', optional: !hand, placeholder: '例如：牆上的洞入住前就有' }],
      ok: '送出',
      go: (v) => act([{ type: 'object', id: c.id, text: v.text }], ''),
    }),
  };
  const more: Act = { label: '加補充', ask: () => ({ title: '加一則補充紀錄', text: '確認過的內容不會改，補充會寫在後面，出租人也看得到。', fields: [{ id: 'text', label: '補充什麼', kind: 'text' }], ok: '加上去', go: (v) => act([{ type: 'note', id: c.id, ask: x.id, who: 'tenant', text: v.text }], '') }) };
  return (
    <ReuiRoot data-ds="linear" data-theme="reui" data-official="" data-template="tenant">
      <div data-scroll-region className="h-svh overflow-y-auto pb-16">
        <main className="mx-auto flex max-w-xl flex-col gap-6 p-6 text-sm">
          <aside aria-label="原型示意" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-muted-foreground bg-muted py-2 pr-2 pl-4">
            <span>原型示意：{c.who}從連結打開的畫面，不用登入</span>
            <ActButton act={{ label: '回到屋主的畫面', href: rentPath(c.id) }} />
          </aside>
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{TITLE[x.kind]}</h1>
            <p className="text-muted-foreground">{cj(`${s.asset.address}，${label(s, c.units)}`)}</p>
          </div>
          {open && <p>{LEAD[x.kind]}</p>}
          <Part title="內容">
            <List items={x.lines} />
          </Part>
          {x.notes.length > 0 && (
            <Part title="補充紀錄">
              <Notes x={x} who={c.who} me="tenant" />
            </Part>
          )}
          {x.kind === 'rescind' && <p className="text-muted-foreground">{RIGHTS}</p>}
          {open ? (
            <div className="flex flex-col gap-3">
              {objected(x) && <p>你寫的已經送給出租人了。談好之後，仍可以在這裡確認。</p>}
              <div className="flex flex-wrap gap-2">
                {hand || x.kind === 'sign' ? <Button onClick={yes}>{YES[x.kind]}</Button> : <ActButton primary act={{ label: YES[x.kind], ask: () => ({ title: `確定${YES[x.kind]}？`, text: '同意之後不能復原。', lines: x.lines, ok: '確定同意', go: yes }) }} />}
                <ActButton act={no} />
              </div>
              <p className="text-muted-foreground">
                {x.until} 以前都能按。{x.kind !== 'sign' && `這是電子文件；想改用紙本，直接告訴${x.by ?? '出租人'}，對方會請你在紙上簽名。`}
              </p>
            </div>
          ) : x.state === 'ok' ? (
            <div className="flex flex-col gap-3">
              <Tag status={{ label: DONE.ok[x.kind], tone: 'success' }} />
              {hand && s.today <= x.until && (
                <div>
                  <ActButton act={more} />
                </div>
              )}
            </div>
          ) : (
            <p>{x.state === 'no' ? DONE.no[x.kind] : x.state === 'off' ? '出租人收回或換了一份新的，這個連結不能用了。' : '這個連結過期了，請出租人重寄。'}</p>
          )}
        </main>
      </div>
    </ReuiRoot>
  );
}
