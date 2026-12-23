import { describe, expect, it } from 'vitest';
import { caseNextStep } from '@/lib/case-next-step';
import { statusPresentation, statusValues } from '@/lib/status-presentation';
import type { CaseState } from '@/lib/case-model';
import { CASES_PROTOTYPE_HREF, PROTOTYPE_CASES } from './prototype-cases';
import { CASE_DETAIL_SITUATIONS, STATE_SAMPLES, caseDetailPrototype, prototypeCaseDetail, prototypeDocument } from './prototype-case-detail';

// 案件詳情的原型（#1353）：假資料用正式的 CaseDetailView，名稱、狀態與下一步取自系統現有的定義。
const detailOf = (id: string, state?: string, tab?: string) => caseDetailPrototype(id, state, tab).detail!;
const section = (id: string, key: string, state?: string) => {
  const d = detailOf(id, state);
  const sections = d.tabs?.items.find((t) => t.key === 'overview')?.sections ?? d.sections ?? [];
  return sections.find((s) => s.id === key);
};

describe('案件詳情原型的假資料', () => {
  it('列表的每一列都開得到自己的詳情，標題是資產名稱', () => {
    for (const row of PROTOTYPE_CASES) {
      const view = caseDetailPrototype(row.id);
      expect(view.title, row.id).toBe(row.title);
      expect(view.detail?.state, row.id).toBeUndefined();
      expect(view.parent).toEqual({ label: '案件', href: CASES_PROTOTYPE_HREF });
    }
    // 列表「資料很多」的 200 件也開得到
    for (const id of ['long-1', 'long-200']) expect(caseDetailPrototype(id).detail?.state, id).toBeUndefined();
    expect(caseDetailPrototype('long-1').title).toContain('桃園市中壢區');
  });

  it('每一種案件狀態各有一筆；狀態標籤的名稱與色調取自狀態呈現表', () => {
    for (const state of statusValues('case') as CaseState[]) {
      const id = STATE_SAMPLES[state];
      const row = PROTOTYPE_CASES.find((r) => r.id === id)!;
      expect(row.state, state).toBe(state);
      expect(detailOf(id).status).toEqual(statusPresentation('case', state));
    }
  });

  it('下一步的文字取自 caseNextStep，隨狀態改變', () => {
    const headlines = new Set<string>();
    for (const state of statusValues('case') as CaseState[]) {
      const row = PROTOTYPE_CASES.find((r) => r.id === STATE_SAMPLES[state])!;
      const lead = detailOf(row.id).lead!;
      const expected = caseNextStep({ state, isHost: true, hasCurrentContract: true, caseKind: row.kind });
      expect(lead.headline, state).toBe(expected.headline);
      expect(lead.detail, state).toBe(expected.detail);
      headlines.add(lead.headline);
    }
    expect(headlines.size).toBeGreaterThan(5);
  });

  it('頁首寫案件種類與主辦；屬性取自正式的欄位', () => {
    const d = detailOf('case-1');
    expect(d.context).toBe('租賃案件，主辦：安心租賃管理');
    expect(d.facts?.map((f) => f.label)).toEqual(['狀態', '步驟', '案件種類', '物件', '主辦', '承租人', '期間', '到簽約的進度', '建立時間']);
  });

  it('有前提案件時看得到前提是否已生效，連到那一件的詳情', () => {
    const effective = section('case-1', 'prerequisites')!;
    expect(effective.block).toMatchObject({ kind: 'items', items: [{ title: '委託管理案件', meta: '已生效', href: `${CASES_PROTOTYPE_HREF}/case-2` }] });
    const waiting = section('case-4', 'prerequisites')!;
    expect(waiting.block).toMatchObject({ kind: 'items', items: [{ title: '包租案件', meta: '尚未生效', href: `${CASES_PROTOTYPE_HREF}/case-3` }] });
  });

  it('分區的順序照正式頁；到簽約的文件項目標題旁寫 n/m', () => {
    const ids = (id: string) => (detailOf(id).tabs?.items[0].sections ?? detailOf(id).sections ?? []).map((s) => s.id);
    expect(ids('case-23')).toEqual(['deadlines', 'signing', 'members', 'abandon']);
    expect(ids('case-1')).toEqual(['prerequisites', 'signing', 'members', 'abandon']);
    const view = prototypeCaseDetail('case-1')!;
    expect(section('case-1', 'signing')?.count).toBe(`${view.progress.done}/${view.progress.total}`);
  });

  it('草稿能送簽時，主要動作是送簽，要再次確認；確認後只顯示結果', () => {
    const action = detailOf('case-23').action!;
    expect(action).toMatchObject({ label: '送簽', variant: 'primary', dialog: { confirm: '確認送簽' } });
    expect(action.result).toContain('沒有寫入資料');
    expect(detailOf('case-1').action).toBeUndefined();
  });

  it('放棄案件要再次確認；還有文件在簽時按鈕停用並寫原因；生效後沒有', () => {
    expect(section('case-23', 'abandon')?.block).toMatchObject({ kind: 'confirm', action: { variant: 'danger', dialog: { confirm: '確認放棄' } } });
    expect(section('case-1', 'abandon')?.block).toMatchObject({ kind: 'confirm', action: { disabledReason: '請先撤回送簽，撤回後才能放棄案件。' } });
    expect(section('case-2', 'abandon')).toBeUndefined();
  });

  it('案件成員身分只能看：沒有主要動作與放棄案件，看不到 Email', () => {
    const d = detailOf('case-23', 'member');
    expect(d.action).toBeUndefined();
    expect(section('case-23', 'abandon', 'member')).toBeUndefined();
    expect(section('case-23', 'members', 'member')?.block).toMatchObject({ kind: 'table' });
    const block = section('case-23', 'members', 'member')!.block;
    if (block.kind === 'table') expect(block.columns.map((c) => c.key)).not.toContain('email');
    // 別家業者主辦的案件，本來就是成員身分
    expect(detailOf('case-17').action).toBeUndefined();
  });

  it('頁籤照 tabs.ts：只做概況，其他頁籤寫尚未製作；下一步指向的頁籤有入口', () => {
    const d = detailOf('case-10');
    expect(d.tabs?.items.map((t) => t.label)).toEqual(['概況', '帳務', '點交與修繕', '事件']);
    expect(d.tabs?.current).toBe('handover');
    expect(d.tabs?.items.find((t) => t.key === 'billing')?.pending).toContain('尚未製作');
    expect(d.lead?.link).toEqual({ label: '前往「點交與修繕」', href: `${CASES_PROTOTYPE_HREF}/case-10?tab=handover`, tab: 'handover' });
    expect(detailOf('case-10', undefined, 'overview').tabs?.current).toBe('overview');
  });

  it('有文件頁的項目連到寫明尚未製作的暫用頁', () => {
    const block = section('case-1', 'signing')!.block;
    const href = block.kind === 'items' ? block.items.find((i) => i.href)?.href : undefined;
    expect(href).toBeDefined();
    const page = prototypeDocument(href!.split('/').pop()!);
    expect(page.pending?.title).toBe('合約文件頁尚未製作');
    expect(page.parent?.href).toBe(`${CASES_PROTOTYPE_HREF}/case-1`);
  });
});

describe('案件詳情原型的狀況', () => {
  it('每種狀況都有自己的網址；不認得的值當成一般', () => {
    for (const id of CASE_DETAIL_SITUATIONS) expect(caseDetailPrototype('case-1', id).situations).toBeDefined();
    expect(detailOf('case-1', 'loading').state).toEqual({ kind: 'loading' });
    expect(detailOf('case-1', 'error').state).toMatchObject({ kind: 'error', retry: { href: `${CASES_PROTOTYPE_HREF}/case-1` } });
    expect(detailOf('case-1', 'missing').state).toMatchObject({ kind: 'unavailable', title: '找不到案件' });
    expect(detailOf('case-1', 'forbidden').state).toMatchObject({ kind: 'unavailable', text: '目前的身分沒有查看案件的權限。請從左上角切換身分。' });
    expect(detailOf('沒有這一件').state).toMatchObject({ kind: 'unavailable', title: '找不到案件' });
    expect(detailOf('case-1', 'x')).toEqual(detailOf('case-1'));
  });

  it('欄位沒有值：主辦是空的，沒有成員', () => {
    const d = detailOf('case-1', 'empty');
    expect(d.facts?.find((f) => f.label === '主辦')?.value).toBe('');
    expect(section('case-1', 'members', 'empty')?.block).toMatchObject({ kind: 'table', rows: [] });
  });

  it('資料很長：長地址、很多成員、更多文件項目', () => {
    const d = detailOf('case-1', 'long');
    expect(caseDetailPrototype('case-1', 'long').title.length).toBeGreaterThan(40);
    const members = section('case-1', 'members', 'long')!.block;
    expect(members.kind === 'table' && members.rows.length).toBeGreaterThanOrEqual(12);
    const signing = section('case-1', 'signing', 'long')!.block;
    const normal = section('case-1', 'signing')!.block;
    expect(signing.kind === 'items' && normal.kind === 'items' && signing.items.length > normal.items.length).toBe(true);
    expect(d.facts?.length).toBeGreaterThan(0);
  });
});
