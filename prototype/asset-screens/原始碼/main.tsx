// 原型的入口：依網址的 # 段選畫面。狀態只在記憶體，重新整理就回到起點。
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { AssetPage, ListPage } from './asset';
import { go } from './next-shim';
import { RentPage, TermsPage } from './rent';
import { initial, lastDemo, leaseOf, stepOf, type Store } from './store';
import { Above } from './breadcrumb';
import { LIST, PATH, PrototypeBar } from './ui';

const read = () => window.location.hash.slice(1) || PATH.asset;

/** 網址指到現在開不了的畫面時（例如按瀏覽器的上一頁），改開走得到的那一頁。 */
function allowed(path: string, store: Store): string {
  if (path === PATH.list || path === PATH.asset) return path;
  if (!leaseOf(store.state)) return PATH.asset;
  if (path === PATH.terms) return stepOf(store.state) === 'finding' ? path : PATH.rent;
  return path === PATH.rent ? path : PATH.asset;
}

function App() {
  const [store, setStore] = useState(initial);
  const [hash, setHash] = useState(read);
  useEffect(() => {
    const onHash = () => setHash(read());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const path = allowed(hash, store);
  useEffect(() => {
    if (path !== read()) go(path);
    document.title = `${path === PATH.list ? '不動產' : path === PATH.asset ? '四層透天' : path === PATH.rent ? '2 樓出租' : '填寫租約'}｜不動產資產管理平台`;
  }, [path]);
  const props = { store, onChange: setStore };
  return (
    <>
      {path === PATH.list && <ListPage store={store} />}
      {/* 重來時換 key：頁籤也回到第一個 */}
      {path === PATH.asset && <AssetPage key={lastDemo(store) ?? ''} {...props} />}
      <Above value={LIST}>
        {path === PATH.rent && <RentPage {...props} />}
        {path === PATH.terms && <TermsPage {...props} />}
      </Above>
      {/* 「2 樓出租」頁自己在主要按鈕的位置放快轉，下面這條就不重複 */}
      <PrototypeBar showForward={path !== PATH.rent} store={store} onChange={setStore} />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
