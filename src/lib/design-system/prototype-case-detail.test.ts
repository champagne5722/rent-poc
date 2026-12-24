import { describe, expect, it } from 'vitest';
import { statusPresentation, statusValues } from '@/lib/status-presentation';
import type { CaseState } from '@/lib/case-model';
import { CASE_MEMBER_RELATION_LABELS } from '@/lib/labels/case-labels';
import { CASES_PROTOTYPE_HREF, PROTOTYPE_CASES, casesPrototype, longCases } from './prototype-cases';
import { CASE_DETAIL_SITUATIONS, STATE_SAMPLES, caseDetailPrototype, prototypeCaseDetail, prototypeDocument, prototypeListRow } from './prototype-case-detail';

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

  // 下一步照正式頁（case-detail/next-step，和 load.ts 同一份規則）。標題是推導出來的，這裡寫算好的結果當作範例
  const HOST_HEADLINES: Record<CaseState, string> = {
    draft: '房屋委託租賃契約書：可以送簽',
    signing: '住宅租賃契約書：等簽署完成',
    active: '生效中，沒有待處理的項目',
    // 退租中與結算中還沒結案，寫還要做的事（#1394 留言 8038653305：原本寫「案件已結束」是寫錯，改用舊版的說法）
    move_out: '完成退租點交',
    settling: '在系統外完成結算後，到「系統外結算」記錄並結案',
    closed: '案件已結束',
    aborted: '案件已放棄',
    terminated: '委託已終止，案件已結束',
    expired: '委託已到期，案件已結束',
  };

  it('下一步照正式頁的規則，隨狀態改變；正式頁沒有的說明行與負責人不顯示', () => {
    for (const state of statusValues('case') as CaseState[]) {
      const lead = detailOf(STATE_SAMPLES[state]).lead!;
      expect(lead.headline, state).toBe(HOST_HEADLINES[state]);
      expect(lead.headline, state).toBe(prototypeCaseDetail(STATE_SAMPLES[state])!.nextStep.headline);
      expect(lead.owner ?? null, state).toBeNull();
      expect(lead.detail, state).toBeUndefined();
    }
  });

  it('被前提案件擋住的草稿，下一步寫等哪一件生效', () => {
    expect(detailOf('case-4').lead?.headline).toBe('等包租案件生效');
    expect(detailOf('case-6').lead?.headline).toBe('等委託管理案件生效');
  });

  it('案件成員身分的下一步與屬性照正式頁：寫案件狀態，屬性沒有步驟', () => {
    const d = detailOf('case-23', 'member');
    expect(d.lead?.headline).toBe('案件草稿，文件項目由主辦組織處理');
    expect(d.facts?.map((f) => f.label)).not.toContain('步驟');
    expect(detailOf('case-17').lead?.headline).toBe('案件生效中，文件項目由主辦組織處理');
  });

  it('頁首寫案件種類與主辦；屬性取自正式的欄位', () => {
    const d = detailOf('case-1');
    expect(d.context).toBe('租賃案件，主辦：安心租賃管理');
    expect(d.facts?.map((f) => f.label)).toEqual(['狀態', '步驟', '案件種類', '物件', '主辦', '承租人', '期間', '到簽約的進度', '建立時間']);
  });

  it('委託案件的屬性有「到期日」，規則和正式頁相同（#1394）；其他案件沒有這一列', () => {
    // 南京東路五段：委託租賃，生效中，迄日 2027-03-31；原型的今天是 2026-12-24
    const active = PROTOTYPE_CASES.find((r) => r.title.startsWith('南京東路五段'))!;
    const facts = detailOf(active.id).facts!;
    expect(facts.find((f) => f.label === '到期日')?.value).toBe('2027-03-31（還有 97 天）');
    expect(facts.findIndex((f) => f.label === '到期日')).toBe(facts.findIndex((f) => f.label === '期間') + 1);
    const expired = PROTOTYPE_CASES.find((r) => r.title.startsWith('基隆路二段'))!;
    expect(detailOf(expired.id).facts!.find((f) => f.label === '到期日')?.value).toBe('2026-06-30（已到期）');
    for (const row of PROTOTYPE_CASES.filter((r) => r.kind !== 'management' && r.kind !== 'letting_mandate')) {
      expect(detailOf(row.id).facts!.map((f) => f.label), row.id).not.toContain('到期日');
    }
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

  it('文件代號只解碼一次；解不開時當成找不到，不拋出例外', () => {
    // 網址上原樣的一段（~ 編成 %7E）解一次就對得到
    expect(prototypeDocument('case-1%7Elease.contract').parent?.href).toBe(`${CASES_PROTOTYPE_HREF}/case-1`);
    expect(prototypeDocument('case-1%7Elease.contract').pending?.back.label).toBe('返回案件詳情');
    // 編了兩次的代號只解一次，對不到案件
    expect(prototypeDocument('case-1%257Elease.contract').parent?.href).toBe(CASES_PROTOTYPE_HREF);
    for (const bad of ['%E0%A4%A', '%', 'case-1%7E%ZZ']) {
      expect(() => prototypeDocument(bad), bad).not.toThrow();
      expect(prototypeDocument(bad).parent?.href, bad).toBe(CASES_PROTOTYPE_HREF);
      // 回列表的動作寫「返回」加選單名稱（backoffice-ui 的名稱規則，不加「列表」）
      expect(prototypeDocument(bad).pending?.back.label, bad).toBe('返回案件');
    }
  });

  it('案件成員區的關係名稱與正式頁相同；每一列只有關係、姓名、Email 與加入日期', () => {
    const block = section('case-7', 'members')!.block;
    if (block.kind !== 'table') throw new Error('不是表格');
    expect(block.columns.map((c) => c.key)).toEqual(['relation', 'name', 'email', 'joinedOn']);
    const labels = new Set<string>(Object.values(CASE_MEMBER_RELATION_LABELS));
    for (const id of ['case-7', 'case-2', 'case-3', 'case-8']) {
      for (const member of prototypeCaseDetail(id, { long: true })!.members ?? []) expect(labels.has(member.relationLabel), `${id} ${member.relationLabel}`).toBe(true);
    }
  });

  it('屬性裡的成員照正式頁：有效的成員全部列出，不限人數', () => {
    // 很多位共同承租人不是席位，正式頁不列；委託管理多出來的委託人是席位，全部列出
    const lease = detailOf('case-1', 'long').facts!.map((f) => f.label);
    expect(lease).not.toContain('共同承租人');
    const management = prototypeCaseDetail('case-2', { long: true })!;
    // 改寫（#1394）：委託管理多了「到期日」一列，它不是席位，所以也排除
    const seatFacts = management.facts.filter((f) => !['狀態', '步驟', '案件種類', '物件', '主辦', '期間', '到期日', '到簽約的進度', '建立時間'].includes(f.label));
    expect(seatFacts.length).toBeGreaterThan(2);
    expect(seatFacts.length).toBe(management.members!.filter((m) => m.active && m.relationLabel !== '出租人').length);
  });
});

describe('案件列表與詳情是同一個來源', () => {
  const listValues = (cases: readonly { id: string }[], param?: string) =>
    new Map((casesPrototype(param, prototypeListRow).list?.tables?.[1].rows ?? []).filter((r) => cases.some((c) => c.id === r.id)).map((r) => [r.id, r.values]));

  it('每一筆假案件在列表顯示的進度與狀態標籤，等於它的詳情顯示的', () => {
    const check = (id: string, values: Record<string, unknown> | undefined) => {
      const d = detailOf(id);
      const fact = d.facts?.find((f) => f.label === '到簽約的進度')?.value;
      const expected = fact && fact.includes('/') ? `簽約 ${fact}` : undefined;
      expect(values?.progress, id).toBe(expected);
      expect(values?.state, id).toEqual(d.status);
    };
    const rows = listValues(PROTOTYPE_CASES);
    expect(rows.size).toBe(PROTOTYPE_CASES.length);
    for (const row of PROTOTYPE_CASES) check(row.id, rows.get(row.id));
    const long = listValues(longCases(), 'long');
    expect(long.size).toBe(200);
    for (const id of ['long-1', 'long-23', 'long-200']) check(id, long.get(id));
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

  it('欄位沒有值：主辦是空的；沒有成員時案件成員整區不顯示（和正式頁 CaseMembers 相同）', () => {
    const d = detailOf('case-1', 'empty');
    expect(d.facts?.find((f) => f.label === '主辦')?.value).toBe('');
    expect(prototypeCaseDetail('case-1', { empty: true })!.members).toEqual([]);
    expect(section('case-1', 'members', 'empty')).toBeUndefined();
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
