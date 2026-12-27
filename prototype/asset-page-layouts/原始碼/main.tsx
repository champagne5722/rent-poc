// 原型的入口：依網址的 # 段選畫面。狀態只在記憶體，重新整理就回到起點。
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { Above } from '../../asset-screens/原始碼/breadcrumb';
import { go } from '../../asset-screens/原始碼/next-shim';
import { AssetPage, ListPage, WHOLE } from './asset';
import { RentPage, TermsPage } from './rent';
import { StartDialog } from './start';
import { caseName, caseOf, initial, stepOf, type Store } from './store';
import { LIST, PATH, PrototypeBar, VIEWS, rentPath, viewPath, type Layout, type View } from './ui';
import { UiContext, type Ask } from './unit';

const read = () => window.location.hash.slice(1) || PATH.asset;

/** 網址指到現在開不了的畫面時（例如按瀏覽器的上一頁），改開走得到的那一頁。 */
function open(hash: string, store: Store): { path: string; view?: View; rent?: string; terms?: string } {
  if (hash === PATH.list) return { path: hash };
  const view = (Object.keys(VIEWS) as View[]).find((v) => viewPath(v) === hash);
  if (view) return { path: hash, view };
  const [, id, form] = hash.match(/\/rent\/([^/]+)(\/terms)?$/) ?? [];
  const lease = id && caseOf(store.state, id);
  if (!lease) return { path: PATH.asset, view: 'units' };
  return form && stepOf(store.state, lease) === 'finding' ? { path: hash, terms: id } : { path: rentPath(id), rent: id };
}

function App() {
  const [store, setStore] = useState(initial);
  const [hash, setHash] = useState(read);
  const [layout, setLayout] = useState<Layout>('A');
  const [picked, setPicked] = useState(WHOLE);
  const [what, ask] = useState<Ask | null>(null);
  useEffect(() => {
    const onHash = () => setHash(read());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const at = open(hash, store);
  const s = store.state;
  const id = at.rent ?? at.terms;
  const lease = id ? caseOf(s, id) : undefined;
  // 辦哪一層，回到資產頁就停在那一層（排法 B）
  const place = lease && (lease.units.length === 1 ? lease.units[0] : WHOLE);
  if (place && place !== picked) setPicked(place);
  const title = at.terms ? '填寫租約' : lease ? caseName(s, lease) : at.view && at.view !== 'units' ? VIEWS[at.view] : at.view ? s.asset.name : LIST.label;
  useEffect(() => {
    if (at.path !== read()) go(at.path);
    document.title = `${title}｜不動產資產管理平台`;
  }, [at.path, title]);
  const props = { store, onChange: setStore };
  return (
    <UiContext value={{ ...props, ask }}>
      {at.path === PATH.list && <ListPage />}
      <Above value={lease || (layout === 'A' && at.view && at.view !== 'units') ? LIST : null}>
        {at.view && <AssetPage layout={layout} view={at.view} picked={picked} onPick={setPicked} />}
        {at.rent && <RentPage key={at.rent} id={at.rent} {...props} />}
        {at.terms && <TermsPage key={at.terms} id={at.terms} {...props} />}
      </Above>
      {what && <StartDialog what={what} onClose={() => ask(null)} />}
      <PrototypeBar
        layout={layout}
        onLayout={setLayout}
        store={store}
        onChange={(next) => {
          setStore(next);
          if (next.rewind?.label === '取消重來') {
            setPicked(WHOLE);
            go(PATH.asset);
          }
        }}
      />
    </UiContext>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
