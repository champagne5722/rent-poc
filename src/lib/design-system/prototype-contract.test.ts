import { describe, expect, it } from 'vitest';
import { statusPresentation } from '@/lib/status-presentation';
import { SIGN_LINK_TEXT } from '@/lib/sign-link/copy-sign-link';
import { SEND_TEXT } from '@/components/contract-doc/SendActions';
import { caseDetailBlocks, caseDetailPrototype, prototypeCaseDetail, prototypeListRow } from './prototype-case-detail';
import { PROTOTYPE_CASES, casesPrototype, casesPrototypeHref, viewerOfCase } from './prototype-cases';
import { contractCaseOf, contractDocHref } from './prototype-contract-case';
import { CONTRACT_DOC_SITUATIONS, CONTRACT_SAMPLES, contractDocPrototype } from './prototype-contract-doc';
import { CONTRACT_DRAFT_SITUATIONS, DEPOSIT_OVER_TEXT, REVIEW_MISSING_TEXT, TERM_SHORT_TEXT, contractDraftGroups, contractDraftPrototype, draftBlockers, missingValues, readyValues, termDays } from './prototype-contract-draft';

// 屋主自租簽約流程的原型（#1468）：合約文件頁與擬約頁。驗收清單在 docs/ui/prototype-prompts/contract-signing-acceptance.md。

const SEGMENT = 'case-11~lease.contract';
const c = contractCaseOf(SEGMENT)!;
const doc = (params: Record<string, string> = {}) => contractDocPrototype(SEGMENT, params);
const detail = (params: Record<string, string> = {}) => doc(params).detail!;
const draft = (params: Record<string, string> = {}) => contractDraftPrototype(SEGMENT, params).form!;
const texts = (items: readonly { text: string }[]) => items.map((i) => i.text);

describe('一條路徑：案件詳情到合約文件頁', () => {
  it('案件詳情的「住宅租賃契約書」連到合約文件頁；標題、案件與當事人和案件詳情同一個來源', () => {
    const view = prototypeCaseDetail('case-11')!;
    const blocks = caseDetailBlocks(view, undefined);
    const items = blocks.tabs!.items[0].sections!.flatMap((s) => (s.block.kind === 'items' ? s.block.items : []));
    const contract = items.find((i) => i.id === 'lease.contract')!;
    expect(contract.href).toBe(contractDocHref(SEGMENT));
    expect(c.documentName).toBe(contract.title);
    expect(doc().title).toBe(contract.title);
    expect(doc().parent).toEqual({ label: view.title, href: c.caseHref });
  });

  it('預設是草稿、送簽前還差幾項；不是租賃契約的文件項目不認', () => {
    expect(detail().status).toEqual(statusPresentation('contract', 'draft', { contractType: 'lease' }));
    expect(detail().lead?.items?.length).toBeGreaterThan(0);
    expect(contractCaseOf('case-11~lease.property_disclosure')).toBeNull();
    expect(contractCaseOf('case-2~management.contract')).toBeNull();
  });
});

describe('合約文件頁', () => {
  it('七種合約狀態各一筆，狀態標籤取自狀態呈現表，下一步與主要動作隨狀態改變', () => {
    const statuses = { 'draft-missing': 'draft', 'draft-ready': 'draft', 'awaiting-tenant': 'awaiting_tenant', 'awaiting-landlord': 'awaiting_landlord', completed: 'completed', declined: 'declined', voided: 'voided' } as const;
    expect(CONTRACT_SAMPLES).toEqual(Object.keys(statuses));
    const headlines = new Set<string>();
    for (const [contract, status] of Object.entries(statuses)) {
      const d = detail({ contract });
      expect(d.status, contract).toEqual(statusPresentation('contract', status, { contractType: 'lease' }));
      headlines.add(`${d.lead?.headline}|${d.lead?.detail}`);
    }
    // 待承租人簽與待出租人簽的下一步同一句（等簽署完成，不寫輪到誰），其餘各不相同
    expect(headlines.size).toBe(6);
    expect(detail({ contract: 'awaiting-tenant' }).lead?.headline).toBe('等簽署完成');
    expect(detail({ contract: 'draft-ready' }).action?.label).toBe('送簽');
    expect(detail({ contract: 'awaiting-tenant' }).action).toBeUndefined();
    expect(detail({ contract: 'completed' }).action).toBeUndefined();
    expect(detail({ contract: 'declined' }).action?.label).toBe('複製為新草稿');
    expect(detail({ contract: 'voided' }).action?.label).toBe('複製為新草稿');
  });

  it('草稿還差項目：按送簽被擋下，結果寫原因與項數；每一項列在「下一步」一次，連到擬約頁的那一欄', () => {
    const d = detail();
    expect(d.action!.blocked!.title).toBe('還不能送簽：送簽前還差 3 項，清單在「下一步」。');
    const items = d.lead!.items!;
    expect(texts(items)).toEqual(['選簽署方式', '出租人聯絡電話還沒填', '室內裝修的返還方式還沒填']);
    expect(items[1].href).toMatch(/\/documents\/case-11~lease\.contract\/edit\?contract=draft-missing#contract-draft-landlordPhone$/);
  });

  it('下一步只寫要做什麼，不寫負責人（ADR-0119 決議 8）', () => {
    for (const contract of CONTRACT_SAMPLES) expect(detail({ contract }).lead?.owner, contract).toBeUndefined();
  });

  it('送簽的確認對話框寫明簽署人、順序、簽署方式與送簽後內容不能再改；確認後換到待承租人簽', () => {
    const action = detail({ contract: 'draft-ready' }).action!;
    expect(action.blocked).toBeUndefined();
    expect(action.dialog?.description).toBe(SEND_TEXT.warning);
    expect(action.dialog!.pairs).toEqual([
      { label: '合約', value: c.documentName },
      { label: '簽署方式', value: SEND_TEXT.methodOnline },
      { label: '簽署順序', value: [`1. 承租人 ${c.tenant}`, `2. 出租人 ${c.landlord}`] },
    ]);
    expect(action.href).toContain('contract=awaiting-tenant');
    expect(detail({ contract: 'awaiting-tenant', sent: '1' }).status?.label).toBe('待承租人簽');
  });

  it('等待簽名：每一位的狀態與簽署日看得到；取得簽署連結是複製動作，回饋寫明是哪一位', () => {
    const signers = (contract: string) => detail({ contract }).tabs!.items.find((t) => t.key === 'signing')!.sections![0];
    const tenantTurn = signers('awaiting-tenant').block;
    if (tenantTurn.kind !== 'items') throw new Error('簽署人是項目列');
    expect(tenantTurn.items.map((i) => i.meta)).toEqual(['輪到簽署', '等待前面的人']);
    expect(tenantTurn.items[0].copy).toEqual({ label: SIGN_LINK_TEXT.button(c.tenant), text: expect.any(String), result: SIGN_LINK_TEXT.copied(c.tenant) });
    const landlordTurn = signers('awaiting-landlord').block;
    if (landlordTurn.kind !== 'items') throw new Error('簽署人是項目列');
    expect(landlordTurn.items.map((i) => [i.meta, i.note])).toEqual([['已簽署', '2026-12-21 簽署'], ['輪到簽署', null]]);
    expect(landlordTurn.items[1].copy?.result).toBe(SIGN_LINK_TEXT.copied(c.landlord));
  });

  it('已完成：寫明契約生效，能回案件詳情', () => {
    const lead = detail({ contract: 'completed' }).lead!;
    expect(lead.detail).toContain('契約生效');
    expect(lead.link).toEqual({ label: '返回案件詳情', href: c.caseHref });
  });

  it('屬性是租期、月租金、押金、簽署方式、交付日；欄位沒有值時是空的', () => {
    expect(detail({ contract: 'draft-ready' }).facts).toEqual([
      { label: '租期', value: '2027-02-01 至 2028-01-31（365 日）', wide: true },
      { label: '月租金', value: 'NT$ 32,000' },
      { label: '押金', value: 'NT$ 64,000' },
      { label: '簽署方式', value: '線上簽署' },
      { label: '交付日', value: '2026-12-18' },
    ]);
    expect(detail({ state: 'empty' }).facts!.every((f) => f.value === '')).toBe(true);
  });

  it('沒有權限、找不到、載入中、載入失敗各有自己的畫面', () => {
    expect(CONTRACT_DOC_SITUATIONS).toEqual(['normal', 'empty', 'long', 'forbidden', 'missing', 'loading', 'error']);
    expect(detail({ state: 'forbidden' }).state?.kind).toBe('unavailable');
    expect(detail({ state: 'missing' }).state?.kind).toBe('unavailable');
    expect(detail({ state: 'loading' }).state?.kind).toBe('loading');
    expect(detail({ state: 'error' }).state?.kind).toBe('error');
    expect(contractDocPrototype('case-999~lease.contract').detail?.state?.kind).toBe('unavailable');
  });
});

describe('擬約頁', () => {
  const groups = contractDraftGroups();
  it('第一個可操作的項目是選簽署方式；欄位涵蓋每一組', () => {
    expect(groups[0].rows[0][0].name).toBe('signingMethod');
    expect(groups.map((g) => g.title)).toEqual(['簽署方式與交付日', '出租人', '承租人', '租賃標的', '租賃期間', '租金與押金', '費用與稅費', '雙方約定事項', '附屬設備', '附件一　租賃標的現況確認書', '附件三　承租人負責修繕項目及範圍確認書', '其他約定']);
  });

  it('還沒選、線上簽署、紙本簽署的「送簽前還差」各不相同；改選不清掉已填的內容', () => {
    const values = missingValues(c);
    const none = texts(draftBlockers(groups, values));
    const online = texts(draftBlockers(groups, { ...values, signingMethod: 'online' }));
    const paper = texts(draftBlockers(groups, { ...values, signingMethod: 'paper' }));
    expect(none).toEqual(['選簽署方式', '出租人聯絡電話還沒填', '室內裝修的返還方式還沒填']);
    expect(online).toEqual([REVIEW_MISSING_TEXT, '出租人聯絡電話還沒填', '室內裝修的返還方式還沒填']);
    expect(paper).toEqual(['出租人聯絡電話還沒填', '室內裝修的返還方式還沒填']);
    const switched = draft({ method: 'paper' }).initialValues;
    expect(switched.signingMethod).toBe('paper');
    expect(switched.tenantName).toBe(values.tenantName);
  });

  it('押金超過二個月租金、租期少於三十日：欄位旁寫原因，送簽前還差列出來', () => {
    expect(termDays('2027-02-01', '2027-02-20')).toBe(20);
    const deposit = draft({ state: 'deposit' });
    expect(texts(deposit.checklist!(deposit.initialValues).items)).toContain(DEPOSIT_OVER_TEXT);
    expect(deposit.start?.showErrors).toBe(true);
    const short = draft({ state: 'short' });
    expect(texts(short.checklist!(short.initialValues).items)).toContain(TERM_SHORT_TEXT);
  });

  it('填齊時沒有缺項，回合約文件頁是「草稿可以送簽」；還差時是「草稿還差幾項」', () => {
    expect(draftBlockers(groups, readyValues(c))).toEqual([]);
    const form = draft({ contract: 'draft-ready' });
    expect(form.done?.href(form.initialValues)).toContain('contract=draft-ready');
    expect(draft().done?.href(draft().initialValues)).toContain('contract=draft-missing');
    expect(form.submit).toBeUndefined();
  });

  it('附件三可以留空；改成承租人修的設備自動列進附件三', () => {
    const annex3 = groups.find((g) => g.id === 'annex3')!;
    const describe = annex3.description as (v: Record<string, string>) => string;
    expect(describe({})).toContain('全部由出租人修繕');
    expect(describe({ 'repair.1': 'tenant' })).toContain('冰箱');
    expect(texts(draftBlockers(groups, { ...readyValues(c), 'repair.3': 'landlord' }))).toEqual([]);
  });

  it('狀況：一般、欄位沒有值、資料很長、欄位錯誤、存檔失敗、離開前有未存的內容、沒有權限、找不到、載入中、載入失敗都有', () => {
    for (const s of ['normal', 'empty', 'long', 'invalid', 'save-failed', 'unsaved', 'forbidden', 'missing', 'loading', 'error']) expect(CONTRACT_DRAFT_SITUATIONS).toContain(s);
    expect(draft({ state: 'save-failed' }).autosave?.startFailed).toBe(true);
    expect(draft({ state: 'unsaved' }).initialValues).not.toEqual(draft({ state: 'unsaved' }).pristineValues);
    expect(draft({ state: 'forbidden' }).unavailable).toBeTruthy();
    expect(draft({ state: 'loading' }).state).toEqual({ kind: 'loading' });
  });
});

describe('屋主自租：外框的身分、假資料與附件前後一致', () => {
  const OWNER = '黃國華';
  const ownerShell = (shell: { org?: string; user?: { name: string; org: string }; menu?: { groups: readonly { items: readonly { key: string; href?: string }[] }[] } } | undefined) => {
    expect(shell?.org).toBe(OWNER);
    expect(shell?.user).toEqual({ name: OWNER, org: OWNER });
    // 屋主的選單有資產總覽；「案件」連回屋主看的列表
    const items = shell!.menu!.groups.flatMap((g) => g.items);
    expect(items.map((i) => i.key)).toContain('owner-overview');
    expect(items.find((i) => i.key === 'cases')?.href).toBe(casesPrototypeHref('owner'));
  };

  it('這一件由屋主本人主辦：案件詳情、合約文件頁、擬約頁的外框都是屋主，不是業者', () => {
    expect(viewerOfCase('case-11')).toBe('owner');
    expect(viewerOfCase('case-1')).toBe('practice');
    const view = prototypeCaseDetail('case-11')!;
    expect(view.host).toBe(OWNER);
    const page = caseDetailPrototype('case-11');
    ownerShell(page.shell);
    expect(page.parent?.href).toBe(casesPrototypeHref('owner'));
    // 各狀態的樣本是業者的案件，屋主這一件不列「切換案件狀態」
    const groups = Array.isArray(page.situations) ? page.situations : [page.situations!];
    expect(groups.map((g) => g.label)).toEqual(['切換要看的狀況']);
    ownerShell(doc().shell);
    ownerShell(contractDraftPrototype(SEGMENT, {}).shell);
    // 業者的案件照舊
    expect(caseDetailPrototype('case-1').shell?.user?.name).toBe('陳建宏');
  });

  it('案件列表：業者看不到屋主自己主辦的案件；屋主的列表只有他主辦的案件，沒有「資料很多」', () => {
    const ids = (viewer: 'practice' | 'owner') => casesPrototype(undefined, prototypeListRow, undefined, viewer).list!.tables![1].rows.map((r) => r.id);
    expect(ids('practice')).not.toContain('case-11');
    expect(ids('practice')).toHaveLength(PROTOTYPE_CASES.length - 1);
    expect(ids('owner')).toEqual(['case-11']);
    const owner = casesPrototype(undefined, prototypeListRow, undefined, 'owner');
    ownerShell(owner.shell);
    const groups = owner.situations as readonly { label: string; current: string; options: readonly { id: string; href: string }[] }[];
    expect(groups[0]).toMatchObject({ label: '誰在看', current: 'owner' });
    expect(groups[1].options.map((o) => o.id)).toEqual(['normal', 'empty', 'loading', 'error']);
    expect(groups[1].options[1].href).toBe(`${casesPrototypeHref('owner')}&state=empty`);
    expect(casesPrototype(undefined, prototypeListRow).shell?.user?.name).toBe('陳建宏');
  });

  it('案件還沒送簽，和契約草稿一致；門牌、地段與車位是同一間房子', () => {
    expect(prototypeCaseDetail('case-11')!.state).toBe('draft');
    const values = readyValues(c);
    expect(values.propertyAddress).toContain('桃園市中壢區');
    expect(values.propertyAddress).toContain('車位');
    expect(values.landSection).toBe('興南段');
    expect(values).toMatchObject({ parking: 'yes', carCount: '1' });
    const property = detail({ contract: 'completed' }).tabs!.items[0].sections!.find((s) => s.id === 'property')!;
    const pairs = property.block.kind === 'pairs' ? property.block.groups.flatMap((g) => g.pairs) : [];
    expect(pairs.find((p) => p.label === '車位')?.value).toBe('有，汽車停車位 1 個');
    expect(pairs.find((p) => p.label === '基地坐落')?.value).toBe('興南段 123-4 地號');
  });

  it('附件一與附件三的圖示跟著契約的狀態：草稿是還沒簽，簽署中是簽署中，已完成是已簽章', () => {
    const annex = (contract: string) => {
      const section = detail({ contract }).tabs!.items[0].sections!.find((s) => s.id === 'annexes')!;
      return section.block.kind === 'items' ? section.block.items.map((i) => `${i.tone}|${i.meta}`) : [];
    };
    expect(new Set(annex('draft-missing'))).toEqual(new Set(['todo|送簽後由出租人與承租人簽章']));
    expect(new Set(annex('awaiting-tenant'))).toEqual(new Set(['current|簽署中']));
    expect(new Set(annex('awaiting-landlord'))).toEqual(new Set(['current|簽署中']));
    expect(new Set(annex('completed'))).toEqual(new Set(['done|出租人與承租人已簽章']));
    expect(new Set(annex('declined'))).toEqual(new Set(['todo|沒有簽完']));
    expect(annex('completed')).toHaveLength(2);
  });

  it('摘要區五項：租期佔兩欄，第一列是租期、月租金、押金，第二列是簽署方式、交付日', () => {
    const facts = detail({ contract: 'completed' }).facts!;
    expect(facts.map((f) => f.label)).toEqual(['租期', '月租金', '押金', '簽署方式', '交付日']);
    expect(facts.map((f) => Boolean(f.wide))).toEqual([true, false, false, false, false]);
  });
});
