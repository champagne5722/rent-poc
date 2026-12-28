// 原型的入口：依網址的 # 段選畫面。狀態只在記憶體，重新整理就回到起點。
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { Above } from '../../asset-screens/原始碼/breadcrumb';
import { go } from '../../asset-screens/原始碼/next-shim';
import { AssetPage } from './asset';
import { DocsPage, EntryPage, MattersPage, MoneyPage } from './content';
import { AskDialog, type Ask } from './form';
import { ExistingPage, LeaseTextPage, RentPage, TermsPage } from './lease';
import { MandatePage, MandateTermsPage } from './mandate';
import { AddPage, ListPage, ReviewPage, TodoPage, WhoPage } from './register';
import { SalePage } from './sale';
import { TenantPage } from './tenant';
import { TitlePage } from './title';
import { R, asksOf, caseOf, initial, waitOf, run, switchTo, type Case, type StartKey, type Store } from './store';
import { LIST, PATH, PrototypeBar, SCHEMES, UiContext, casePath, mandatePath, termsPath, viewPath, type Scheme, type Ui } from './ui';

/* R.useOf 是規則函式，不是 React Hook */
/* eslint-disable react-hooks/rules-of-hooks */
/** 一打開從哪個起點開始。樣本檔寫在 #root 的 data-start；走查腳本用 window.__START__ 改回從頭。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const FIRST: StartKey = (window as any).__START__ ?? (document.getElementById('root')!.dataset.start as StartKey | undefined) ?? 'begin';
/** 一打開用哪一套配色。樣本檔寫在 #root 的 data-scheme；截圖與檢查用 window.__SCHEME__ 指定。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asked = ((window as any).__SCHEME__ ?? document.getElementById('root')!.dataset.scheme) as Scheme | undefined;
const FIRST_SCHEME: Scheme = asked && asked in SCHEMES ? asked : 'bw';
// 畫第一個畫面以前就寫好，不會先閃一下黑白
document.documentElement.dataset.scheme = FIRST_SCHEME;
const read = () => window.location.hash.slice(1) || (FIRST === 'begin' ? PATH.list : PATH.house);

/** 網址指到現在開不了的畫面時（例如按瀏覽器的上一頁），改開走得到的那一頁。 */
function open(hash: string, { state: s, forms }: Store): { path: string; page: React.ReactNode; top?: boolean } {
  const stage = s.asset?.stage;
  if (hash === PATH.todo) return { path: hash, page: <TodoPage />, top: true };
  if (hash === PATH.add && (!stage || ['form', 'failed'].includes(stage))) return { path: hash, page: <AddPage />, top: true };
  if (hash === PATH.next && stage && stage !== 'form') return { path: hash, page: <AddPage key="next" next />, top: true };
  if (hash === PATH.list || !stage || stage === 'form') return { path: PATH.list, page: <ListPage />, top: true };
  if (['review', 'failed'].includes(stage)) return { path: PATH.house, page: <ReviewPage />, top: true };
  const unset = (u: string) => !s.transfer && R.useOf(s, u).kind === 'none';
  // 核對好之後第一次打開，先問每個單位誰在用；問過就不再擋路
  if (hash === PATH.house && !forms.asked && s.units.every((u: Case) => unset(u.id))) return { path: PATH.who, page: <WhoPage /> };
  const house = { path: PATH.house, page: <AssetPage />, top: true };
  if (hash === viewPath('matters')) return { path: hash, page: <MattersPage /> };
  if (hash === viewPath('money')) return { path: hash, page: <MoneyPage /> };
  if (hash === viewPath('docs')) return { path: hash, page: <DocsPage /> };
  if (hash === PATH.title) return { path: hash, page: <TitlePage /> };
  if (hash === PATH.sale) return { path: hash, page: <SalePage /> };
  if (hash === PATH.entry) return { path: hash, page: <EntryPage /> };
  if (hash === PATH.who && s.units.some((u: Case) => unset(u.id))) return { path: hash, page: <WhoPage /> };
  const unit = hash.match(/\/existing\/(\w+)$/)?.[1];
  if (unit && s.units.some((u: Case) => u.id === unit) && unset(unit)) return { path: hash, page: <ExistingPage key={unit} unit={unit} /> };
  const link = caseOf(s, hash.match(/\/rent\/([^/]+)\/tenant$/)?.[1] ?? '');
  const x = link && (waitOf(link) ?? asksOf(link).filter((y) => y.sent).at(-1));
  if (x?.sent) return { path: hash, page: <TenantPage key={x.id} c={link} x={x} /> };
  const [, id, form] = hash.match(/\/(?:rent|mandate)\/([^/]+)(\/terms|\/tenant|\/text)?$/) ?? [];
  const c = id && caseOf(s, id);
  if (!c || c.type === 'sale') return house;
  if (form === '/text' && c.type === 'lease' && c.from) return { path: hash, page: <LeaseTextPage key={id} id={id} /> };
  if (form === '/terms' && !s.transfer && ['recruit', 'draft'].includes(c.stage)) return { path: termsPath(c), page: c.type === 'lease' ? <TermsPage key={id} id={id} /> : <MandateTermsPage key={id} id={id} /> };
  return { path: casePath(c), page: c.type === 'lease' ? <RentPage key={id} id={id} /> : <MandatePage key={id} id={id} /> };
}
/** 跳到起點時停在哪一頁。 */
const LANDING: Record<StartKey, string> = { begin: PATH.list, fresh: PATH.who, renting: PATH.house, soon: PATH.house, managed: mandatePath('M3'), sale: PATH.sale, waiting: PATH.sale };

function App() {
  const [store, set] = useState(() => initial(FIRST));
  const [hash, setHash] = useState(read);
  const [at, setAt] = useState<StartKey>(FIRST);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [scheme, setScheme] = useState<Scheme>(FIRST_SCHEME);
  // 配色寫在最外層：選單與對話框掛在 body，也要跟著換
  useEffect(() => {
    document.documentElement.dataset.scheme = scheme;
  }, [scheme]);
  // 換頁時，上一頁的結果只留到剛到的那一頁
  const fresh = useRef(false);
  useEffect(() => {
    const onHash = () => {
      // 列表上點了另一棟：換成那一棟，再打開它的頁面
      const past = read().match(/^\/properties\/past\/(\d+)$/)?.[1];
      if (past) {
        set((now) => switchTo(now, Number(past)));
        window.history.replaceState(null, '', `#${PATH.house}`);
      }
      setHash(read());
      if (!fresh.current) set((now) => (now.notice || now.last ? { ...now, notice: '', last: null } : now));
      fresh.current = false;
      document.querySelector('[data-scroll-region]')?.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const s = store.state;
  const { path, page, top } = open(hash, store);
  useEffect(() => {
    if (path !== hash) {
      fresh.current = true;
      go(path);
    }
    document.title = `${document.querySelector('h1')?.textContent ?? LIST.label}｜不動產資產管理平台`;
  }, [path, hash, s]);
  // 換頁和換狀態要在同一次畫面更新裡，否則會用舊網址配新狀態，被帶去別頁
  const move = (to: string) => {
    if (to === read()) return;
    fresh.current = true;
    go(to);
    setHash(to);
  };
  /** 第幾次記東西：同一列連續變兩次時，兩次都要看得到它變了。 */
  const count = useRef(0);
  const ui: Ui = {
    store,
    s,
    set,
    act: (actions, notice, to) => {
      const r = run(store, actions, notice);
      if (r.blocked) return r.blocked;
      set({ ...r.store, last: { before: store.state, actions, n: ++count.current } });
      if (to) move(to);
      return '';
    },
    move,
    open: setAsk,
  };
  return (
    <UiContext value={ui}>
      <Above value={top ? null : LIST}>{page}</Above>
      {ask && <AskDialog ask={ask} onClose={() => setAsk(null)} />}
      <PrototypeBar
        scheme={scheme}
        onScheme={setScheme}
        at={at}
        onStart={(key) => {
          setAt(key);
          set({ ...initial(key), rewind: { label: '回到剛才', store, path: read() } });
          move(LANDING[key]);
        }}
      />
    </UiContext>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
