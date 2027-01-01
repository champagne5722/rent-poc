'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { assetEntry, assetLink, assetPageAt, assetParams, assetPrototype, assetState, assetView, storeKeyOf, type AssetPage, type AssetParams } from '@/lib/design-system/prototype-asset/pages';
import { run, type Store } from '@/lib/design-system/prototype-asset/store';
import type { Act, Ask, Ui } from '@/lib/design-system/prototype-asset/ui';
import { HEAVY, undoLast } from '@/lib/design-system/prototype-asset/undo';
import AskDialog from './AskDialog';
import { HeadActs, MainBlocks, TabBlocks } from './Blocks';
import ResultNote from './ResultNote';
import { setStore, startOf, storeOf, subscribe } from './store';

// 資產這一組原型（#1709、#1834）：把規則檔算出來的內容放進詳情版型的插槽；記一筆放進表單版型。
// 主元件只呼叫這個函式並選版型；畫面在 Blocks、AskDialog、ResultNote，內容與數字在 lib/design-system/prototype-asset。

/** 剛才那一筆怎麼改回來。不給改回來的動作回 null，畫面就不放那顆按鈕。 */
function undoOf(ui: Ui): Act | null {
  const { store, s } = ui;
  const { last } = store;
  if (!last || last.undone) return null;
  const back = undoLast(last.before, last.actions);
  if (!back) return null;
  const go = (): string => {
    ui.set((now) => ({ ...now, state: back, notice: '改回來了，剛才那一筆不算。', last: { before: s, actions: [], n: last.n + 1, undone: true } }));
    return '';
  };
  const heavy = last.actions.some((a) => HEAVY.includes((a as { type: string }).type));
  return { label: '記錯了，改回來', ...(heavy ? { ask: (): Ask => ({ title: '把剛才那一筆改回來？', text: '會變回記之前的樣子。填過的日期、金額和證明要重新填。', ok: '改回來', go }) } : { run: () => void go() }) };
}

/** 還停在同一頁、同一份資料：開發模式會把掛載做兩次，這時不能把剛帶過來的結果拿掉。 */
const stillOn = (page: AssetPage, params: AssetParams) => assetPageAt(window.location.pathname) === page && storeKeyOf(assetParams(Object.fromEntries(new URLSearchParams(window.location.search)))) === storeKeyOf(params);

export function useAssetPrototype(page: AssetPage, params: AssetParams): PrototypeTemplateProps {
  const router = useRouter();
  const [ask, setAsk] = useState<Ask | null>(null);
  const store = useSyncExternalStore(
    subscribe,
    () => storeOf(params),
    () => startOf(params),
  );
  const set = (change: (now: Store) => Store) => setStore(params, change(storeOf(params)));
  const link = (href: string) => assetLink(href, params);
  const move = (href: string) => router.push(link(href));

  // 剛做完的結果只留在按下去的那一頁：離開之後就拿掉
  useEffect(
    () => () => {
      const now = storeOf(params);
      // 結果要到另一頁才看的（記一筆 → 現金帳），留給那一頁
      if (now.notice && (now.on ?? page) === page && !stillOn(page, params)) setStore(params, { ...now, notice: '', last: null, on: undefined });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在離開這一頁或換起點時做
    [page, params.start, params.state, params.later],
  );

  const record = (actions: object[], notice: string, on: AssetPage): string => {
    const now = storeOf(params);
    const r = run(now, actions, notice);
    if (r.blocked) return r.blocked;
    setStore(params, { ...r.store, on, last: { before: now.state, actions, n: (now.last?.n ?? 0) + 1 } });
    return '';
  };
  const ui: Ui = {
    store,
    s: store.state,
    set,
    act: (actions, notice, path) => {
      const why = record(actions, notice, page);
      if (!why && path) move(path);
      return why;
    },
    save: (actions, notice, path) => record(actions, notice, assetPageAt(path) ?? page),
    move,
    open: setAsk,
  };

  const base = assetPrototype(page, params, store.state.today, store.state.asset.name, () => setStore(params, null));
  const state = assetState(page, params);
  if (page === 'entry') {
    const { title, form } = assetEntry(ui, params);
    return state ? { ...base, title, detail: { state } } : { ...base, title, form };
  }
  const view = assetView(page, ui, params);
  if (state) return { ...base, title: view.title, detail: { state } };
  return {
    ...base,
    title: view.title,
    detail: {
      statuses: view.statuses,
      context: view.context,
      figure: view.figure,
      actionNode: view.primary || view.actions.length || view.menu.length ? <HeadActs primary={view.primary} ui={ui} link={link} acts={view.actions} menu={view.menu} /> : undefined,
      resultNode: (store.on ?? page) === page && <ResultNote ui={ui} changed={view.changed} undo={undoOf(ui)} />,
      main: (
        <>
          <MainBlocks ui={ui} link={link} blocks={view.main} />
          {ask && <AskDialog ask={ask} onClose={() => setAsk(null)} />}
        </>
      ),
      tabs: { label: '其他資料', current: params.tab ?? '', param: 'tab', items: view.tabs.map((tab) => ({ key: tab.key, label: tab.label, count: tab.count, content: <TabBlocks ui={ui} link={link} blocks={tab.blocks} /> })) },
    },
  };
}
