import { describe, expect, it } from 'vitest';
import { BUSINESS_DEFINITIONS, SPINE_STEP_LABELS } from '@/lib/case-model';
import type { DetailSection } from '@/components/reui/templates/DashboardDetailTemplate';
import type { Situations } from '@/components/reui/templates/PrototypeTemplate';
import {
  OWNER_VIEW_HREF,
  OWNER_VIEW_PHASES,
  OWNER_VIEW_SITUATIONS,
  ownerViewHref,
  ownerViewParams,
  ownerViewPrototype,
  OWNER_WAITING_NOTE,
  type OwnerViewParams,
} from './prototype-owner-view';

// 屋主看包租案件的原型（#1379）：同一件案件，比較「屋主看到什麼」的兩種做法。名稱與狀態取自系統現有的定義。
const raw = (p: Partial<OwnerViewParams>) => ownerViewParams(p);
const view = (p: Partial<OwnerViewParams>) => ownerViewPrototype(raw(p));
const detailOf = (p: Partial<OwnerViewParams>) => view(p).detail!;
const sectionsOf = (p: Partial<OwnerViewParams>): DetailSection[] => [...(detailOf(p).tabs?.items[0].sections ?? [])];
const section = (p: Partial<OwnerViewParams>, id: string) => sectionsOf(p).find((s) => s.id === id);
const itemsOf = (p: Partial<OwnerViewParams>, id: string) => {
  const block = section(p, id)?.block;
  if (block?.kind !== 'items') throw new Error(`${id} 不是項目列`);
  return block.items;
};
const groupsOf = (p: Partial<OwnerViewParams>) => {
  const s = view(p).situations;
  return (s === undefined ? [] : 'options' in s ? [s] : s) as readonly Situations[];
};
const labels = BUSINESS_DEFINITIONS.master_lease.documents.map((d) => d.title);
const [CO_OWNER, CONTRACT, SUBLEASE] = labels;

const OWNER1 = { who: 'owner', way: '1' } as const;
const OWNER2 = { who: 'owner', way: '2' } as const;
const HOST = { who: 'host' } as const;

describe('網址參數', () => {
  it('沒有參數時是業者、送簽之前、一般；不認得的值當成預設', () => {
    expect(raw({})).toEqual({ who: 'host', way: '1', phase: 'before', state: 'normal' });
    expect(ownerViewParams({ who: 'x', way: '9', phase: 'z', state: 'q' })).toEqual({ who: 'host', way: '1', phase: 'before', state: 'normal' });
    expect(ownerViewParams({ who: ['owner', 'host'], way: ['2'] })).toMatchObject({ who: 'owner', way: '2' });
  });

  it('業者只有一種做法與一般狀況：做法與狀況的參數不影響', () => {
    expect(raw({ who: 'host', way: '2', state: 'long' })).toEqual({ who: 'host', way: '1', phase: 'before', state: 'normal' });
  });

  it('每一種組合有自己的網址，網址解回同一種組合', () => {
    const all: OwnerViewParams[] = [];
    for (const phase of OWNER_VIEW_PHASES) {
      all.push({ who: 'host', way: '1', phase, state: 'normal' });
      for (const way of ['1', '2'] as const) for (const state of OWNER_VIEW_SITUATIONS) all.push({ who: 'owner', way, phase, state });
    }
    expect(all).toHaveLength(2 * (1 + 2 * 5));
    const hrefs = all.map(ownerViewHref);
    expect(new Set(hrefs).size).toBe(all.length);
    for (const [i, href] of hrefs.entries()) {
      expect(href.startsWith(`${OWNER_VIEW_HREF}?`), href).toBe(true);
      expect(ownerViewParams(Object.fromEntries(new URL(href, 'http://x').searchParams)), href).toEqual(all[i]);
    }
  });
});

describe('同一件包租案件', () => {
  it('業者主辦的包租案件，單位是共有：屬性寫案件種類、主辦與物件', () => {
    const d = detailOf(HOST);
    expect(view(HOST).title).toBe('民生東路二段 88 號 3 樓之 2');
    expect(d.context).toBe('包租案件，主辦：安心租賃管理');
    expect(d.facts?.map((f) => f.label)).toEqual(['狀態', '步驟', '案件種類', '物件', '主辦', '包租業', '期間', '到簽約的進度', '建立時間']);
  });

  it('文件項目用定義裡的名稱，共有人同意書是簽署中', () => {
    expect(labels).toEqual(['共有人同意書', '住宅包租契約書', '出租人同意轉租範圍、租賃期間及終止租約事由確認書']);
    const before = itemsOf(HOST, 'signing');
    expect(before.map((i) => [i.title, i.meta])).toEqual([[CO_OWNER, '簽署中'], [CONTRACT, '待準備'], [SUBLEASE, '待準備']]);
  });

  it('送簽之後狀態前進：共有人同意書已完成，契約與轉租同意確認書一起簽署中（兩份同一個動作送出，ADR-0112 決議 5）', () => {
    const after = itemsOf({ ...HOST, phase: 'after' }, 'signing');
    expect(after.map((i) => [i.title, i.meta])).toEqual([[CO_OWNER, '已完成'], [CONTRACT, '簽署中'], [SUBLEASE, '簽署中']]);
    expect(after.map((i) => i.tone)).toEqual(['done', 'current', 'current']);
  });

  it('送簽之前與之後合起來，已完成、簽署中、待準備三種狀態都看得到', () => {
    const metas = new Set(OWNER_VIEW_PHASES.flatMap((phase) => itemsOf({ ...HOST, phase }, 'signing').map((i) => i.meta)));
    expect([...metas].sort()).toEqual(['已完成', '待準備', '簽署中']);
  });

  it('案件狀態與下一步用正式頁的規則：送簽之前是草稿，之後是簽署中', () => {
    expect(detailOf(HOST).status?.label).toBe('草稿');
    expect(detailOf({ ...HOST, phase: 'after' }).status?.label).toBe('簽署中');
    expect(detailOf(HOST).lead?.headline).toBe(`${CO_OWNER}：等簽署完成`);
    expect(detailOf({ ...HOST, phase: 'after' }).lead?.headline).toBe(`${CONTRACT}：等簽署完成`);
  });
});

describe('業者（主辦）', () => {
  it('看得到進度數字、每一個文件項目與狀態、成員的 Email 與放棄案件', () => {
    expect(section(HOST, 'signing')?.count).toBe('0/3');
    expect(section({ ...HOST, phase: 'after' }, 'signing')?.count).toBe('1/3');
    expect(detailOf(HOST).facts?.find((f) => f.label === '到簽約的進度')?.value).toBe('0/3');
    const members = section(HOST, 'members')!.block;
    expect(members.kind === 'table' && members.columns.map((c) => c.key)).toContain('email');
    expect(section(HOST, 'abandon')?.block).toMatchObject({ kind: 'confirm', action: { variant: 'danger' } });
  });

  it('送簽之後還有文件在簽，放棄案件停用並寫原因', () => {
    expect(section({ ...HOST, phase: 'after' }, 'abandon')?.block).toMatchObject({ kind: 'confirm', action: { disabledReason: '請先撤回送簽，撤回後才能放棄案件。' } });
  });

  it('沒有輪到屋主的事，也沒有狀況切換', () => {
    expect(section(HOST, 'todo')).toBeUndefined();
    expect(groupsOf(HOST).map((g) => g.label)).toEqual(['誰在看', '案件走到哪']);
  });
});

describe('屋主，做法一：送簽之前只看步驟與輪到自己的事', () => {
  const p = { ...OWNER1, phase: 'before' } as const;

  it('沒有進度數字，沒有文件項目清單；用一句話說明其餘文件由主辦組織準備中', () => {
    expect(section(p, 'signing')).toBeUndefined();
    expect(detailOf(p).facts?.map((f) => f.label)).not.toContain('到簽約的進度');
    expect(section(p, 'documents')?.block).toEqual({ kind: 'text', text: '其餘文件由主辦組織準備中。' });
  });

  it('案件走到哪一步寫在屬性裡，名稱取自骨幹步驟', () => {
    expect(detailOf(p).facts?.find((f) => f.label === '步驟')?.value).toBe(`${SPINE_STEP_LABELS.parties}（第 2／6 步）`);
  });

  it('輪到自己的事（填聯絡資料、共有人同意）每一項都有可按的處理按鈕，要再次確認', () => {
    const todo = itemsOf(p, 'todo');
    expect(todo.map((i) => [i.title, i.note])).toEqual([[CO_OWNER, '填寫共有人的聯絡資料'], [CO_OWNER, '確認你對出租共有物的同意']]);
    for (const item of todo) {
      expect(item.action, item.note ?? '').toMatchObject({ variant: 'primary', dialog: { cancel: '取消' } });
      expect(item.action?.result).toContain('沒有寫入資料');
      expect(item.tone).toBe('current');
    }
    expect(detailOf(p).lead?.headline).toBe('輪到你：填寫共有人的聯絡資料');
  });

  it('沒有成員的 Email、沒有業者的動作、沒有文件頁的連結', () => {
    const members = section(p, 'members')!.block;
    expect(members.kind === 'table' && members.columns.map((c) => c.key)).not.toContain('email');
    expect(section(p, 'abandon')).toBeUndefined();
    expect(detailOf(p).action).toBeUndefined();
  });
});

describe('屋主，做法二：和業者相同的進度與文件狀態', () => {
  it('送簽之前就有進度數字與每一個文件項目的狀態，和業者相同', () => {
    expect(section(OWNER2, 'signing')?.count).toBe('0/3');
    // 項目、狀態與順序相同；說明改成屋主讀得懂的（下一節）
    const strip = (items: ReturnType<typeof itemsOf>) => items.map(({ id, title, meta, tone }) => ({ id, title, meta, tone }));
    expect(strip(itemsOf(OWNER2, 'signing'))).toEqual(strip(itemsOf(HOST, 'signing')));
    expect(detailOf(OWNER2).facts?.find((f) => f.label === '到簽約的進度')?.value).toBe('0/3');
  });

  it('只有狀態：沒有文件內容的連結、沒有下載、沒有業者的動作', () => {
    for (const item of itemsOf(OWNER2, 'signing')) {
      expect(item.href).toBeUndefined();
      expect(item.action).toBeUndefined();
    }
    expect(section(OWNER2, 'abandon')).toBeUndefined();
    expect(detailOf(OWNER2).action).toBeUndefined();
    expect(JSON.stringify(detailOf(OWNER2))).not.toMatch(/下載|送簽「/);
  });

  it('輪到自己的事照樣可以處理', () => {
    expect(itemsOf(OWNER2, 'todo').every((i) => i.action)).toBe(true);
  });
});

describe('屋主的文件項目說明不是業者的動作提示', () => {
  it('屋主的任何一種組合，文件項目的說明只有「等簽署完成」或「由主辦組織準備中」，不出現準備、送簽、交付日等業者的動作', () => {
    const OWNER_ACTIONS = /準備這份文件|可以送簽|先確認當事人|先填寫|重新準備|等前一步|等「/;
    for (const phase of OWNER_VIEW_PHASES) {
      for (const way of ['1', '2'] as const) {
        for (const state of OWNER_VIEW_SITUATIONS.filter((s) => s !== 'loading' && s !== 'error')) {
          const p = { who: 'owner', way, phase, state } as const;
          if (!section(p, 'signing')) continue;
          for (const item of itemsOf(p, 'signing')) {
            expect(item.note ?? '', `${JSON.stringify(p)} ${item.title}`).not.toMatch(OWNER_ACTIONS);
            expect([null, undefined, '等簽署完成', '由主辦組織準備中'], `${JSON.stringify(p)} ${item.title}`).toContain(item.note);
          }
        }
      }
    }
    // 送簽之前、做法二：還沒準備好的兩份由主辦組織準備中；業者的畫面維持原樣
    expect(itemsOf(OWNER2, 'signing').map((i) => i.note)).toEqual(['等簽署完成', OWNER_WAITING_NOTE, OWNER_WAITING_NOTE]);
    expect(itemsOf(HOST, 'signing').map((i) => i.note)).toEqual(['等簽署完成', '準備這份文件', '準備這份文件']);
  });
});

describe('送簽之後，兩種做法看到的一樣', () => {
  it('做法一與做法二的內容完全相同，也和業者的進度與文件狀態相同', () => {
    const one = sectionsOf({ ...OWNER1, phase: 'after' });
    expect(one).toEqual(sectionsOf({ ...OWNER2, phase: 'after' }));
    expect(itemsOf({ ...OWNER1, phase: 'after' }, 'signing')).toEqual(itemsOf({ ...HOST, phase: 'after' }, 'signing'));
  });

  it('輪到自己的事換成簽署合約與確認書（兩份都只有屋主這位出租人簽）', () => {
    const todo = itemsOf({ ...OWNER1, phase: 'after' }, 'todo');
    expect(todo.map((i) => [i.title, i.note])).toEqual([[CONTRACT, '簽署合約'], [SUBLEASE, '簽署同意轉租確認書']]);
    expect(detailOf({ ...OWNER1, phase: 'after' }).lead?.headline).toBe('輪到你：簽署合約');
  });

  it('每一顆輪到自己的按鈕名稱都不同，也不和頁首的主要動作同名：讀螢幕的人只聽按鈕名稱也分得出是哪一件事（PR 1430 的 CI 兩顆都叫「簽署」）', () => {
    expect(itemsOf({ ...OWNER1, phase: 'after' }, 'todo').map((i) => i.action?.label)).toEqual(['簽署合約', '簽署確認書']);
    for (const phase of OWNER_VIEW_PHASES) {
      for (const p of [{ ...OWNER1, phase }, { ...OWNER2, phase }]) {
        const todo = section(p, 'todo')?.block;
        const names = todo?.kind === 'items' ? todo.items.map((i) => i.action?.label).filter(Boolean) : [];
        const main = detailOf(p).action?.label;
        expect(new Set(names).size, JSON.stringify(p)).toBe(names.length);
        if (main) expect(names, JSON.stringify(p)).not.toContain(main);
      }
    }
  });
});

describe('固定骨架：每一種組合的分區順序一致', () => {
  it('依序是輪到你的事、文件項目、案件成員、放棄案件；缺的只是沒有那一項', () => {
    const order = ['todo', 'signing', 'documents', 'members', 'abandon'];
    for (const phase of OWNER_VIEW_PHASES) {
      for (const p of [{ ...HOST, phase }, { ...OWNER1, phase }, { ...OWNER2, phase }]) {
        const ids = sectionsOf(p).map((s) => s.id);
        expect(ids, JSON.stringify(p)).toEqual(order.filter((id) => ids.includes(id)));
        expect(new Set(ids.filter((id) => id === 'signing' || id === 'documents')).size).toBe(1);
      }
    }
  });
});

describe('屋主的狀況', () => {
  it('沒有任何輪到自己的事：區塊還在，寫一句話；下一步也這麼寫；進度與文件照做法', () => {
    for (const p of [OWNER1, OWNER2]) {
      expect(section({ ...p, state: 'no-todo' }, 'todo')?.block).toEqual({ kind: 'text', text: '目前沒有輪到你處理的事。' });
      expect(detailOf({ ...p, state: 'no-todo' }).lead?.headline).toBe('目前沒有輪到你的事');
    }
    expect(section({ ...OWNER2, state: 'no-todo' }, 'signing')?.count).toBe('0/3');
    expect(section({ ...OWNER1, state: 'no-todo' }, 'signing')).toBeUndefined();
  });

  it('資料很長：地址、主辦與成員姓名很長，屬性與成員都還在', () => {
    for (const p of [OWNER1, OWNER2]) {
      const long = view({ ...p, state: 'long' });
      expect(long.title.length).toBeGreaterThan(40);
      expect(long.detail?.context?.length).toBeGreaterThan(30);
      const block = section({ ...p, state: 'long' }, 'members')!.block;
      expect(block.kind === 'table' && block.rows.some((r) => r.cells.name.length > 20)).toBe(true);
    }
  });

  it('載入中與載入失敗：失敗可以重新載入，回到同一種組合的網址', () => {
    expect(detailOf({ ...OWNER2, state: 'loading' }).state).toEqual({ kind: 'loading' });
    const error = detailOf({ ...OWNER1, phase: 'after', state: 'error' }).state;
    expect(error).toMatchObject({ kind: 'error', retry: { label: '重新載入', href: ownerViewHref({ who: 'owner', way: '1', phase: 'after', state: 'normal' }) } });
  });
});

describe('切換標明是原型用的', () => {
  it('標示列寫明切換是原型用的、正式頁沒有；每一組切換都顯示名稱', () => {
    expect(view(HOST).mark.note).toContain('切換是原型用的，正式頁沒有');
    for (const p of [HOST, OWNER1, OWNER2]) for (const g of groupsOf(p)) expect(g.showLabel, g.label).toBe(true);
  });

  it('屋主才有「做法」與「狀況」兩組；每一組選項都連到自己的網址，目前的選項是現在這一種', () => {
    expect(groupsOf(OWNER2).map((g) => g.label)).toEqual(['誰在看', '屋主看到的做法', '案件走到哪', '狀況']);
    const g = groupsOf({ ...OWNER2, phase: 'after' });
    expect(g.map((x) => x.current)).toEqual(['owner', '2', 'after', 'normal']);
    expect(g[0].options.map((o) => o.label)).toEqual(['業者（主辦）', '屋主（案件成員）']);
    expect(g[1].options.map((o) => o.label)).toEqual(['做法一：只看步驟與輪到自己的事', '做法二：和業者相同的進度與文件狀態']);
    expect(g[2].options.map((o) => o.label)).toEqual(['送簽之前', '送簽之後']);
    expect(g[1].options[0].href).toBe(ownerViewHref({ who: 'owner', way: '1', phase: 'after', state: 'normal' }));
    // 換成業者時，做法與狀況不再有意義
    expect(g[0].options[0].href).toBe(ownerViewHref({ who: 'host', way: '1', phase: 'after', state: 'normal' }));
  });
});

describe('原型外框：登入的人跟著「誰在看」換', () => {
  const keysOf = (p: Partial<OwnerViewParams>) => view(p).shell.menu.groups.flatMap((g) => g.items.map((i) => i.key));

  it('業者：外框是業者的人與組織，不變', () => {
    const shell = view(HOST).shell;
    expect(shell.org).toBe('安心租賃管理');
    expect(shell.user).toEqual({ name: '陳建宏', org: '安心租賃管理' });
  });

  it('屋主：外框是出租人自己，組織與帳號都不出現業者的人與組織', () => {
    for (const p of [OWNER1, OWNER2, { ...OWNER1, phase: 'after' } as const, { ...OWNER1, state: 'no-todo' } as const]) {
      const shell = view(p).shell;
      expect(shell.org, JSON.stringify(p)).toBe('陳美玲');
      expect(shell.user, JSON.stringify(p)).toEqual({ name: '陳美玲', org: '陳美玲' });
      expect(JSON.stringify(shell.user)).not.toMatch(/陳建宏|安心租賃管理/);
      expect(shell.org).not.toBe('安心租賃管理');
    }
  });

  it('屋主的選單是屋主身分的選單，選到的「案件」連回原型自己', () => {
    const keys = keysOf(OWNER1);
    expect(keys).toContain('cases');
    expect(view(OWNER1).shell.selected).toBe('cases');
    const cases = view(OWNER1).shell.menu.groups.flatMap((g) => g.items).find((i) => i.key === 'cases');
    expect(cases?.href).toBe('/settings/design-system/prototypes/cases');
  });

  it('載入中與載入失敗時，屋主的外框也是屋主', () => {
    for (const state of ['loading', 'error'] as const) {
      expect(view({ ...OWNER1, state }).shell.user).toEqual({ name: '陳美玲', org: '陳美玲' });
    }
  });

  it('資料很長：屋主的帳號用長姓名，業者的外框不用', () => {
    const owner = view({ ...OWNER1, state: 'long' }).shell;
    expect(owner.user?.name.length).toBeGreaterThan(20);
    expect(owner.user?.name.startsWith('歐陽志明')).toBe(true);
    expect(owner.org).toBe(owner.user?.name);
    expect(JSON.stringify(owner.user)).not.toMatch(/陳建宏|安心租賃管理/);
  });

  it('頁面內容的案件事實不變：屋主看到的主辦仍是業者', () => {
    expect(detailOf(OWNER1).context).toBe('包租案件，主辦：安心租賃管理');
  });
});
