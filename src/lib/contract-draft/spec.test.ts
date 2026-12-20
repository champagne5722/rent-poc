// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blankLettingMandate } from '../letting-mandate';
import { initialFieldsFor, missingFieldsForSendOf } from '../contract-types';
import { ITEMS_HINT, UNIT_RANGE_NOTE_HINT } from '../labels/management-wizard-labels';
import type { MandateItem } from '../mandate-schedule';
import type { Contract } from '../types';
import { bannedHitsIn, glossaryAvoidWords, scanSourceCopy } from '../ui-copy/check';
import { annexKindOfBlocker, blockerAnchor, buildDraftSpec, buildDraftSteps, REVIEW_ANCHOR, SIGNATURE_ANCHOR, specFields, STEP_GROUPS, stepIndexOfAnchor } from './spec';

// 草稿續編的欄位清單（#949）。「必填欄位與舊版一致」的證明：送簽前檢核列出的每一項缺漏，
// 都要有一個能填的欄位，或是明列由平台帶入與委託人自己填的唯讀列；沒有欄位的缺漏項，使用者就送不出簽。

const PROPERTY = { name: '大安區兩房', address: '台北市大安區某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;
const ITEMS: MandateItem[] = [{ propertyId: 'P1', propertyName: '一號房', propertyAddress: '某路 1 號', scopes: [] }];

function draft(type: Contract['contract_type'], over: Record<string, unknown> = {}): Contract {
  const fields =
    type === 'letting_mandate'
      ? { ...blankLettingMandate(), extra: '' }
      : initialFieldsFor(type, type === 'lease' || type === 'master_lease' || type === 'sublease' ? { property: PROPERTY } : {});
  return { id: 'C1', contract_type: type, status: 'draft', fields: { ...fields, ...over }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
}

describe('草稿欄位清單', () => {
  it.each(['lease', 'master_lease', 'sublease', 'management', 'letting_mandate'] as const)('%s：送簽前每一項缺漏都有去處', (type) => {
    const contract = draft(type);
    const items = type === 'management' ? ITEMS : null;
    const missing = missingFieldsForSendOf(contract, items ? { mandateItems: items } : undefined);
    expect(missing.length).toBeGreaterThan(0);
    const unplaced = missing.filter((label) => blockerAnchor(contract, items, `${label}還沒填`) === null && annexKindOfBlocker(label) === null);
    expect(unplaced).toEqual([]);
  });

  it('租賃：租金、租期有可填的欄位，當事人是唯讀', () => {
    const spec = buildDraftSpec(draft('lease'), null);
    const ids = specFields(spec).map((f) => f.path.join('.'));
    expect(ids).toEqual(expect.arrayContaining(['rent', 'deposit', 'startDate', 'endDate', 'payDay', 'extra']));
    expect(ids).not.toContain('landlordName');
    expect(spec.readouts.flatMap((r) => r.rows.map((x) => x.label)).join('|')).toContain('承租人');
  });

  it('同一個缺漏項指到正確的欄位', () => {
    const c = draft('lease');
    expect(blockerAnchor(c, null, '月租金還沒填')).toBe('f-rent');
    expect(blockerAnchor(c, null, '租期迄日（不得早於起日）還沒填')).toBe('f-endDate');
  });

  it('一個缺漏項對到兩個欄位時，指到還空著的那一個', () => {
    const withStart = (start: string, end: string) => ({ ...draft('lease'), fields: { ...draft('lease').fields, startDate: start, endDate: end } }) as unknown as Contract;
    expect(blockerAnchor(withStart('', ''), null, '租期起迄還沒填')).toBe('f-startDate');
    expect(blockerAnchor(withStart('2027-01-01', ''), null, '租期起迄還沒填')).toBe('f-endDate');
    expect(blockerAnchor(withStart('', '2027-12-31'), null, '租期起迄還沒填')).toBe('f-startDate');
  });

  it('找不到對應欄位的項目回 null', () => {
    expect(blockerAnchor(draft('lease'), null, '簽署順序算不出來')).toBeNull();
  });

  it('委託管理：選了轉帳、代收與他項權利後多出來的缺漏項也有欄位', () => {
    const base = draft('management');
    const contract = {
      ...base,
      fields: {
        ...base.fields,
        managementTerms: { feePayMethods: ['transfer', 'other'], optionalItems: ['rent_collection', 'deposit_collection'] },
        units: { P1: { hasEncumbrance: true, range: 'part' } },
      },
    } as unknown as Contract;
    const missing = missingFieldsForSendOf(contract, { mandateItems: ITEMS });
    expect(missing.join('|')).toContain('報酬轉帳的帳號');
    const unplaced = missing.filter((label) => blockerAnchor(contract, ITEMS, `${label}還沒填`) === null);
    expect(unplaced).toEqual([]);
  });
});

// 步驟引導：續編頁一次只顯示一項。項目怎麼分組寫在 spec.ts 的 STEP_GROUPS，下面逐一釘住五種合約的項目。

const TYPES = ['lease', 'master_lease', 'sublease', 'management', 'letting_mandate'] as const;
const THREE_UNITS: MandateItem[] = ['P1', 'P2', 'P3'].map((id, i) => ({ propertyId: id, propertyName: `${i + 1} 號房`, propertyAddress: `某路 ${i + 1} 號`, scopes: [] }));
const itemsOf = (type: Contract['contract_type']) => (type === 'management' ? THREE_UNITS : null);
const stepsOf = (contract: Contract, items: MandateItem[] | null) => buildDraftSteps(contract, buildDraftSpec(contract, items));
/** 委託管理範本 v3 以上才有公告欄位的區塊；測試的草稿綁最新範本，並把會多出欄位的選項都選起來。 */
const fullManagement = (): Contract => {
  const base = draft('management');
  return {
    ...base,
    fields: {
      ...base.fields,
      managementTerms: { feePayMethods: ['transfer', 'other'], optionalItems: ['rent_collection', 'deposit_collection'] },
      units: Object.fromEntries(THREE_UNITS.map((u) => [u.propertyId, { hasEncumbrance: true, range: 'part' }])),
    },
  } as unknown as Contract;
};
/** 委託租賃：有現有承租人、收押租金、其他收取方式，條件式的必填欄位都出現。 */
const fullLetting = (kind: 'tenanted' | 'other'): Contract => {
  const base = draft('letting_mandate');
  const f = base.fields as unknown as Record<string, unknown>;
  return { ...base, fields: { ...f, condition: { ...(f.condition as object), kind }, paymentMethod: 'other', keyMoney: { amount: null, extraRent: null }, feeMonths: 1 } } as unknown as Contract;
};

describe('要完成的項目（步驟引導）', () => {
  it('五種合約各有幾項、叫什麼', () => {
    const titles = (type: Contract['contract_type'], contract = draft(type)) => stepsOf(contract, itemsOf(type)).map((step) => step.title);
    expect(titles('lease')).toEqual(['當事人與標的', '租賃期間', '租金與押金', '其他約定', '審閱期', '簽署方式與簽名框', '確認送簽']);
    expect(titles('master_lease')).toEqual(['當事人與標的', '租賃期間與立約日', '租金與押金', '其他約定', '合約附件', '審閱期', '簽署方式與簽名框', '確認送簽']);
    expect(titles('sublease')).toEqual(['當事人與標的', '租賃期間', '租金與押金', '承租人聯絡資料', '現況確認附件', '其他約定', '審閱期', '簽署方式與簽名框', '確認送簽']);
    expect(titles('management', fullManagement())).toEqual([
      '當事人與標的',
      '委託期間與報酬',
      '委託管理項目',
      '受託人與管理人員',
      '租賃單位的標示',
      '委託管理標的現況確認書',
      '其他約定',
      '審閱期',
      '簽署方式與簽名框',
      '確認送簽',
    ]);
    expect(titles('letting_mandate')).toEqual(['當事人', '委託人聯絡資料', '受託人與經紀人', '房屋標示', '使用範圍與房屋現況', '委託期間與租金條件', '服務報酬與其他約定', '審閱期', '簽署方式與簽名框', '確認送簽']);
  });

  it('委託管理：十一個以上的區塊併成七項，租賃單位再多也只有一項，清單不超過十項', () => {
    const contract = fullManagement();
    const spec = buildDraftSpec(contract, THREE_UNITS);
    expect(spec.sections.length).toBeGreaterThanOrEqual(11);
    const steps = buildDraftSteps(contract, spec);
    expect(steps).toHaveLength(10);
    const by = (key: string) => steps.find((step) => step.key === key)?.sectionIds;
    expect(by('term')).toEqual(['term', 'fee-payment']);
    expect(by('items')).toEqual(['items', 'delivery']);
    expect(by('units')).toEqual(['unit-P1', 'unit-P2', 'unit-P3']);
  });

  it.each(TYPES)('%s：每個區塊都歸到一項，而且只歸一項；沒有分組表以外的項目', (type) => {
    for (const contract of type === 'management' ? [draft(type), fullManagement()] : [draft(type)]) {
      const spec = buildDraftSpec(contract, itemsOf(type));
      const steps = buildDraftSteps(contract, spec);
      const placed = steps.flatMap((step) => step.sectionIds);
      expect([...placed].sort()).toEqual(spec.sections.map((s) => s.id).sort());
      const known = new Set([...STEP_GROUPS[type].map((g) => g.key), 'parties', 'annex', 'signature', 'confirm']);
      expect(steps.filter((step) => !known.has(step.key)).map((step) => step.key)).toEqual([]);
      expect(new Set(steps.map((step) => step.key)).size).toBe(steps.length);
      // 第一項是唯讀的當事人，最後兩項是簽署方式與簽名框、確認送簽
      expect(steps[0].kind).toBe('readout');
      expect(steps.slice(-2).map((step) => step.kind)).toEqual(['signature', 'confirm']);
    }
  });

  it('項目的名稱至多 12 個字，每一項有一句說明', () => {
    for (const type of TYPES) {
      for (const step of stepsOf(type === 'management' ? fullManagement() : draft(type), itemsOf(type))) {
        expect(step.title.length, step.title).toBeLessThanOrEqual(12);
        expect(step.intro.trim(), step.title).toMatch(/。$/);
      }
    }
  });

  it('送簽之後的合約沒有確認送簽這一項', () => {
    const sent = { ...draft('lease'), status: 'awaiting_tenant' } as unknown as Contract;
    expect(stepsOf(sent, null).map((step) => step.kind)).not.toContain('confirm');
  });

  it('錨點在第幾項：欄位、唯讀列、簽署區、複合欄位裡的控制項', () => {
    const contract = draft('lease');
    const spec = buildDraftSpec(contract, null);
    const steps = buildDraftSteps(contract, spec);
    const titleAt = (anchor: string) => steps[stepIndexOfAnchor(steps, spec, anchor)]?.title;
    expect(titleAt('f-rent')).toBe('租金與押金');
    expect(titleAt('f-endDate')).toBe('租賃期間');
    expect(titleAt(REVIEW_ANCHOR)).toBe('審閱期');
    expect(titleAt(SIGNATURE_ANCHOR)).toBe('簽署方式與簽名框');
    expect(titleAt('r-a-name')).toBe('當事人與標的');
    expect(stepIndexOfAnchor(steps, spec, 'f-nothing')).toBe(-1);
    const management = fullManagement();
    const mSpec = buildDraftSpec(management, THREE_UNITS);
    const mSteps = buildDraftSteps(management, mSpec);
    expect(mSteps[stepIndexOfAnchor(mSteps, mSpec, 'f-managementTerms-feePayMethods-transfer')].title).toBe('委託期間與報酬');
    expect(mSteps[stepIndexOfAnchor(mSteps, mSpec, 'f-units-P2-range')].title).toBe('租賃單位的標示');
  });
});

/** 步驟引導之前就有、從別的檔帶進來的說明（labels/management-wizard-labels.ts）。它們的用字不在這次的範圍，列在這裡；改掉時從這裡拿掉。 */
const KNOWN_HINT_ISSUES = new Set<string>([`${ITEMS_HINT.optional}${ITEMS_HINT.derivedScope}`, UNIT_RANGE_NOTE_HINT]);
/** 「簽署方式」是畫面既有的名稱（labels/paper-signing-labels.ts），不是 _Avoid_ 欄的「簽署方」。 */
const plain = (text: string) => text.replaceAll('簽署方式', '');

describe('每個欄位怎麼填的說明', () => {
  const cases: [string, Contract, MandateItem[] | null][] = [
    ['lease', draft('lease'), null],
    ['master_lease', draft('master_lease'), null],
    // 轉租合約必附現況確認附件
    ['sublease', draft('sublease'), null],
    ['management', fullManagement(), THREE_UNITS],
    ['letting_mandate（有承租人）', fullLetting('tenanted'), null],
    ['letting_mandate（其他現況）', fullLetting('other'), null],
  ];

  it.each(cases)('%s：每個必填欄位都有一行說明', (_name, contract, items) => {
    const required = specFields(buildDraftSpec(contract, items)).filter((f) => !f.optional);
    expect(required.length).toBeGreaterThan(0);
    expect(required.filter((f) => !f.hint?.trim()).map((f) => f.label)).toEqual([]);
  });

  it('條件式的必填欄位都在上面的資料裡出現過（轉帳、其他給付方式、他項權利、一部範圍、現有承租人、押租金）', () => {
    const labels = new Set(cases.flatMap(([, contract, items]) => specFields(buildDraftSpec(contract, items)).filter((f) => f.visible?.(contract.fields as never) ?? true).map((f) => f.label)));
    for (const label of ['轉帳的帳號', '其他給付方式', '他項權利的種類', '一部的範圍說明', '收取租金的交付方式', '現有承租人', '其他房屋現況', '其他收取方式', '是否另收租金']) expect(labels, label).toContain(label);
  });

  // 畫面文字的規則（用詞照 GLOSSARY.md、不寫解釋系統自己的句子）。這一頁的欄位太多，沒有進用詞登記表（src/lib/ui-copy/terms.json），
  // 改在這裡用同一組檢查函式擋：這個檔裡給使用者看的字串不得有禁用的詞與句型。
  it('spec.ts 與 steps.ts 的字串沒有禁用的詞與句型（banned.json）', () => {
    const hits = ['src/lib/contract-draft/spec.ts', 'src/lib/contract-draft/steps.ts'].flatMap((file) => scanSourceCopy(file, readFileSync(file, 'utf8')));
    expect(hits.map((h) => `${h.file}:${h.line}「${h.text}」用了「${h.match}」`)).toEqual([]);
  });

  it('項目的名稱與說明、欄位的說明不用 GLOSSARY.md _Avoid_ 欄的詞；欄位標籤與區塊名稱（法定文件的用字）已有的詞除外', () => {
    const avoid = glossaryAvoidWords(readFileSync('GLOSSARY.md', 'utf8'));
    const hits: string[] = [];
    for (const [name, contract, items] of cases) {
      const spec = buildDraftSpec(contract, items);
      for (const step of buildDraftSteps(contract, spec)) {
        const sections = spec.sections.filter((s) => step.sectionIds.includes(s.id));
        const official = sections.flatMap((s) => [s.title, ...s.fields.map((f) => f.label)]).join('|');
        for (const word of avoid) {
          if (official.includes(word)) continue;
          for (const text of [step.title, step.intro]) if (plain(text).includes(word)) hits.push(`${name}／${step.title}：「${text}」用了「${word}」`);
        }
        for (const f of sections.flatMap((s) => s.fields)) {
          if (!f.hint || KNOWN_HINT_ISSUES.has(f.hint)) continue;
          for (const word of avoid) if (f.hint.includes(word) && !official.includes(word)) hits.push(`${name}／${f.label}：「${f.hint}」用了「${word}」`);
          for (const hit of bannedHitsIn(f.hint)) hits.push(`${name}／${f.label}：「${f.hint}」用了「${hit.match}」`);
        }
      }
    }
    expect([...new Set(hits)]).toEqual([]);
  });
});

