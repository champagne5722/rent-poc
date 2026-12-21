// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { annexAccountsFor, demoContractAnnex } from '@/lib/contract-annex/demo';
import type { AnnexKind } from '@/lib/contract-annex/view';
import { CONDITION_ANNEX_DEVIATIONS, CONDITION_ANNEX_ITEMS, blankConditionAnnex, conditionAnnexSigningDateLine } from '@/lib/master-lease-annex';
import { OFFICIAL_CONDITION_ITEMS } from '@/lib/master-lease-annex/official.fixture';
import { OFFICIAL_REPAIR } from '@/lib/master-lease-annex/repair-official.fixture';
import { REPAIR_ANNEX_ITEMS, blankRepairAnnex, renderRepairAnnex, repairAnnexSigningDateLine } from '@/lib/master-lease-annex/repair';
import { canonical, withDeviations } from '@/lib/official-forms/verbatim-kit';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import ConditionAnnexForm from './ConditionAnnexForm';
import ContractAnnexNext from './ContractAnnexNext';
import RepairAnnexForm, { contactOptionLabels } from './RepairAnnexForm';

// 附件一、附件三的畫面（#862）。資料在 lib/contract-annex/demo.test.ts，這裡檢查畫面有沒有把官方條文與欄位寫出來，以及送簽之後有沒有改寫的入口。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const open = (code: string, kind: AnnexKind) => demoContractAnnex(annexAccountsFor(code)[0].email, code, kind, '2026-12-17')!;
const render = (code: string, kind: AnnexKind) => {
  const view = open(code, kind);
  return renderToStaticMarkup(createElement(ContractAnnexNext, { view, demo: true }));
};
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
/** 只留文字：拿掉標籤、勾選框、底線與空白。 */
const plain = (html: string) => canonical(html.replace(/<[^>]+>/g, '').replace(/[□■]/g, ''));
/** Radix 的選單與勾選為了表單會多放隱藏的 input 與 select（aria-hidden），不算使用者看得到的控制項。 */
const VISIBLE_INPUT = /<input (?![^>]*aria-hidden)/g;
const VISIBLE_SELECT = /<select (?![^>]*aria-hidden)/g;
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;

describe('附件一：條文逐字等於範本', () => {
  const html = renderToStaticMarkup(createElement(ConditionAnnexForm, { annex: blankConditionAnnex(), editable: true, onChange: () => undefined }));
  const sections = html.split('<section aria-label="第 ').slice(1);

  it('12 項，項次照官方，每一項的內容與備註對得回官方原文', () => {
    expect(sections).toHaveLength(12);
    for (const official of OFFICIAL_CONDITION_ITEMS) {
      const section = sections[official.no - 1];
      const [content, remark = ''] = section.replace(/^[^>]*>/, '').split('<p class="mt-2');
      expect(plain(content.replace(/<h3[^>]*>.*?<\/h3>/, '')), `第 ${official.no} 項內容`).toBe(canonical(official.content.replace(/[□_＿]/g, '')));
      expect(plain(remark.replace(/^[^>]*>/, '')), `第 ${official.no} 項備註`).toBe(withDeviations(official.remark, `附件一第 ${official.no} 項備註`, CONDITION_ANNEX_DEVIATIONS));
    }
  });

  it('欄位和 PR 878 的定義一致：每個勾選有一個控制項，每個填寫處有一個輸入欄', () => {
    const all = CONDITION_ANNEX_ITEMS.map((i) => i.content).join('\n');
    const radios = [...all.matchAll(/\[([^\]=]+)=(?!on\])([^\]]+)\]/g)].length;
    const checks = [...all.matchAll(/\[[^\]=]+=on\]/g)].length;
    const inputs = [...all.matchAll(/\{[^}]+\}/g)].length;
    expect(radios).toBeGreaterThan(30);
    expect(count(html, /role="radio"/g)).toBe(radios);
    expect(count(html, /role="checkbox"/g)).toBe(checks);
    // 填寫處加上填表日期
    expect(count(html, VISIBLE_INPUT)).toBe(inputs + 1);
  });
});

describe('附件三：條文逐字等於範本', () => {
  const view = open('P-03', 'repair');
  const doc = renderRepairAnnex(blankRepairAnnex(), { lessorName: '', operatorName: '', contractDate: null });
  const html = renderToStaticMarkup(createElement(RepairAnnexForm, { annex: blankRepairAnnex(), doc, editable: true, onChange: () => undefined }));

  it('本文、明細表標題、欄名與附註 1 到 4 對得回官方原文', () => {
    expect(view.title).toBe(OFFICIAL_REPAIR.title);
    expect(canonical(plain(html.slice(0, html.indexOf('</p>')))).replace('第十條第二項', '第條第項')).toBe(canonical(OFFICIAL_REPAIR.body.replace(/[＿]/g, '')));
    expect(html).toContain(OFFICIAL_REPAIR.scheduleTitle);
    for (const column of OFFICIAL_REPAIR.columns) expect(html).toContain(`>${column}</th>`);
    const notes = OFFICIAL_REPAIR.notes.map(canonical);
    for (const note of notes.slice(0, 3)) expect(canonical(plain(html))).toContain(note);
    const contact = contactOptionLabels(doc.notes[3]);
    expect(canonical(`4.修繕聯絡方式：${contact.clause}${contact.other}`).replace('第二十三條', '第條')).toBe(canonical(OFFICIAL_REPAIR.notes[3].replace(/[□＿]/g, '')));
  });

  it('每一個區域的設備與順序都和官方相同；每一列有點交狀態與兩組責任選單', () => {
    const items = REPAIR_ANNEX_ITEMS.flatMap(([area, list]) => list.map((item) => `${area}:${item}`));
    expect(items).toHaveLength(25);
    for (const [area, list] of Object.entries(OFFICIAL_REPAIR.items).filter(([area]) => area !== '其他')) {
      expect(REPAIR_ANNEX_ITEMS.find(([a]) => a === area)?.[1]).toEqual(list);
    }
    expect(count(html, VISIBLE_SELECT)).toBe(25 * 3);
    expect(html).toContain('新增設備或設施');
  });
});

describe('送簽之後不得改寫', () => {
  it.each([
    ['P-04', 'condition'],
    ['P-04', 'repair'],
    ['P-05', 'condition'],
    ['P-06', 'repair'],
  ] as const)('%s 的 %s：沒有輸入欄、選項與儲存，說明不能改寫，內容是送簽時的文字', (code, kind) => {
    const html = render(code, kind);
    expect(html).not.toMatch(/<textarea|role="radio"|role="checkbox"/);
    expect(count(html, VISIBLE_INPUT)).toBe(0);
    expect(html).not.toContain('>儲存<');
    expect(html).not.toContain('新增設備或設施');
    expect(count(html, VISIBLE_SELECT)).toBe(0);
    expect(text(html)).toContain('不能改寫');
    expect(text(html)).toContain('已完成' === open(code, kind).statusLabel ? '已完成' : '簽署中');
  });

  it('唯讀的內容印實心勾選與填的字', () => {
    expect(text(render('P-04', 'condition'))).toContain('建物型態：華廈');
    expect(text(render('P-04', 'condition'))).toContain('■有□無隔間');
    expect(text(render('P-04', 'repair'))).toContain('■現狀');
    expect(text(render('P-04', 'repair'))).toContain('大門×1');
  });

  it('草稿可以填：有儲存、輸入欄，並列出還差的項目', () => {
    const html = render('P-03', 'condition');
    expect(html).toContain('>儲存<');
    expect(count(html, VISIBLE_INPUT)).toBeGreaterThan(50);
    expect(text(html)).toMatch(/還差 \d+ 項才能隨契約書送簽/);
    expect(text(html)).toContain('現況確認書第 4 項請選有無其他消防設施');
    expect(html).toMatch(/aria-live="polite"[^>]*>還沒有變更</);
  });
});

describe('簽章欄的日期句', () => {
  const html = (kind: AnnexKind, signingMethod: 'online' | 'paper') =>
    text(renderToStaticMarkup(createElement(ContractAnnexNext, { view: { ...open('P-03', kind), signingMethod }, demo: false })));

  it('日期句取自 lib，依合約的簽署方式：電子簽署以完成日為準，紙本簽署印空白日期', () => {
    expect(html('condition', 'online')).toContain(conditionAnnexSigningDateLine('online'));
    expect(html('condition', 'paper')).toContain('簽章日期：＿年＿月＿日');
    expect(html('condition', 'paper')).not.toContain('電子簽署完成日');
    expect(html('repair', 'online')).toContain(repairAnnexSigningDateLine('online'));
    expect(html('repair', 'paper')).toContain('中華民國＿年＿月＿日');
    expect(html('repair', 'paper')).not.toContain('電子簽署完成日');
  });

  it('示範資料預設電子簽署', () => {
    expect(open('P-03', 'condition').signingMethod).toBe('online');
  });

  it('畫面不自己寫日期句', () => {
    expect(readRepoFile('src/components/contract-annex/ContractAnnexNext.tsx')).not.toContain('電子簽署完成日');
  });
});

describe('版型與連結', () => {
  it('麵包屑是「案件 › 案件名稱 › 法定文件名」，標題是附件名，沒有示範資料標示，屬性欄寫簽章人', () => {
    const html = render('P-04', 'condition');
    expect(html).toMatch(/<a[^>]*href="\/contracts\/P-04"/);
    expect(html).toContain('>附件一　租賃標的現況確認書</h1>');
    expect(text(html)).not.toContain('示範資料');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).not.toContain('account=');
    const aside = text(html.slice(html.indexOf('<aside')));
    expect(aside).toContain('出租人、包租業、租賃住宅管理人員');
    expect(text(render('P-04', 'repair'))).toContain('簽章：出租人。');
  });

  it('兩份附件互相連得到，目前這份不是連結', () => {
    const html = render('P-03', 'condition');
    expect(html).toMatch(/<a[^>]*href="\/contracts\/P-03\/attachments\/repair/);
    expect(html).not.toMatch(/<a[^>]*href="\/contracts\/P-03\/attachments\/condition[^>]*>附件一/);
  });

  it('畫面不寫死官方文字：條文只來自 lib/master-lease-annex', () => {
    for (const file of ['ConditionAnnexForm', 'RepairAnnexForm', 'ContractAnnexNext']) {
      const src = readRepoFile(`src/components/contract-annex/${file}.tsx`);
      expect(src, file).not.toMatch(/滲漏水|火災警報器|海砂屋|輻射/);
    }
  });

  it('漏傳 demo 時不當成示範：沒有示範標示與帳號切換，連結不帶 account，儲存走合約欄位（#981）', () => {
    const view = open('P-03', 'condition');
    const html = renderToStaticMarkup(createElement(ContractAnnexNext, { view }));
    expect(text(html)).not.toContain('示範資料');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).not.toContain('account=');
    expect(html).toMatch(/<a[^>]*href="\/contracts\/P-03"/);
    expect(html).toMatch(/aria-live="polite"[^>]*>還沒有變更</);
  });
});

describe('唯讀成員與法務審閱標示（#1195）', () => {
  const NOTICE = '住宅包租契約書範本 v4 未經法務審閱，不得用於正式簽約';
  const readOnly = (kind: AnnexKind) => ({ ...open('P-03', kind), editable: false, lockedReason: '你沒有編輯草稿的權限，只能查看內容。', legalNotice: NOTICE });

  it.each(['condition', 'repair'] as const)('草稿但沒有編輯權限的成員看附件%s：沒有輸入欄、選項與儲存，說明原因', (kind) => {
    const html = renderToStaticMarkup(createElement(ContractAnnexNext, { view: readOnly(kind) }));
    expect(html).not.toContain('>儲存<');
    expect(count(html, VISIBLE_INPUT)).toBe(0);
    expect(count(html, VISIBLE_SELECT)).toBe(0);
    expect(html).not.toContain('<textarea');
    expect(text(html)).toContain('你沒有編輯草稿的權限，只能查看內容。');
  });

  it('有 legalNotice 時畫面顯示同一句；沒有時不顯示', () => {
    expect(text(renderToStaticMarkup(createElement(ContractAnnexNext, { view: readOnly('condition') })))).toContain(NOTICE);
    const none = renderToStaticMarkup(createElement(ContractAnnexNext, { view: { ...open('P-03', 'condition'), legalNotice: null } }));
    expect(text(none)).not.toContain('未經法務審閱');
  });

  it('示範資料的附件頁也顯示標示（示範站與正式站相同）', () => {
    expect(text(render('P-03', 'condition'))).toContain('未經法務審閱，不得用於正式簽約');
  });
});
