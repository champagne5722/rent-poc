// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialFieldsFor } from '@/lib/contract-types';
import { blankLettingMandate } from '@/lib/letting-mandate';
import { buildDraftSpec } from '@/lib/contract-draft/spec';
import { initialDraftFields } from '@/lib/contract-draft/values';
import type { Contract } from '@/lib/types';
import DraftFormView from './DraftFields';

// 補上的選填欄位在畫面上能填、非草稿唯讀（#1122）。只排版，存檔流程在 draft-saver 與 lib/contract-draft。

const PROPERTY = { name: '大安區兩房', address: '某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;
const ROW = { movableId: '01JAAAAAAAAAAAAAAAAAAAAAAA', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '日立' };

function view(type: Contract['contract_type'], over: Record<string, unknown> = {}, disabled = false, reminderMessage: string | null = null) {
  const base =
    type === 'letting_mandate'
      ? { ...blankLettingMandate(), extra: '' }
      : initialFieldsFor(type, ['lease', 'master_lease', 'sublease'].includes(type) ? { property: PROPERTY } : {});
  const contract = { id: 'C1', contract_type: type, status: 'draft', fields: { ...base, ...over }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
  const fields = initialDraftFields(contract);
  return renderToStaticMarkup(
    createElement(DraftFormView, {
      spec: buildDraftSpec(contract, null),
      fields,
      contractType: type,
      missingIds: new Set<string>(),
      touchedIds: new Set<string>(),
      disabled,
      onChange: () => undefined,
      onTouch: () => undefined,
      review: { on: null, at: null, cleared: false, earliest: null, message: null, error: null, busy: false, today: '2026-12-21', now: new Date('2026-12-21T12:00:00+08:00'), method: 'online', onRecord: () => undefined, onEdit: () => undefined },
      mandatorReminder: { busy: false, message: reminderMessage, onRemind: () => undefined },
    }),
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('設備附件', () => {
  it('列出每一列，數量、修繕責任、備註可改', () => {
    const html = view('lease', { equipmentAnnex: [ROW] });
    expect(text(html)).toContain('冷氣');
    expect(html).toContain('aria-label="冷氣的數量"');
    expect(html).toContain('aria-label="冷氣的修繕責任"');
    expect(html).toContain('aria-label="冷氣的備註"');
    expect(html).toContain('aria-label="從附件移除冷氣"');
  });
  it('沒有列時寫「無附屬設備」', () => {
    expect(text(view('lease', { equipmentAnnex: [] }))).toContain('合約會寫「無附屬設備」');
  });
  it('非草稿時全部唯讀', () => {
    const html = view('lease', { equipmentAnnex: [ROW] }, true);
    expect(html).not.toMatch(/<input[^>]*aria-label="冷氣的數量"(?![^>]*disabled)/);
    expect(html).toMatch(/aria-label="從附件移除冷氣"[^>]*disabled|disabled[^>]*aria-label="從附件移除冷氣"/);
  });
});

describe('包租與轉租的租賃範圍', () => {
  it('選一部時顯示房間與位置', () => {
    expect(text(view('sublease', { terms: { scope: 'part' } }))).toContain('一部的房間與位置');
    expect(text(view('sublease', { terms: { scope: 'whole' } }))).not.toContain('一部的房間與位置');
  });
});

describe('委託管理', () => {
  it('有審閱日數與受託人的 2 個電子通知勾選；委託人的部分沒有勾選框（#1321）', () => {
    const html = view('management');
    const t = text(html);
    expect(t).toContain('審閱日數');
    expect(t).toContain('受託人同意以契約記載的電子郵件信箱作為書面通知');
    expect(t).toContain('受託人同意以平台站內通知作為書面通知');
    expect(t).not.toContain('委託人同意以契約記載的電子郵件信箱作為書面通知');
    expect(html).not.toContain('f-managementTerms-electronicNotice-mandator');
  });
  it('委託人的選擇是唯讀列：還沒選寫在等委託人；選了寫選擇與時間，不能改', () => {
    expect(text(view('management'))).toContain('尚未選擇，等委託人在自己的案件頁選');
    const chosen = view('management', { managementTerms: { electronicNotice: { mandator: { email: true, platform: false, textVersion: 1, partyId: '01JTESTMANDATOR00000000000', chosenAt: '2026-12-24T02:30:00.000Z' } } } });
    expect(text(chosen)).toContain('電子郵件信箱：同意；平台站內通知：不同意');
    expect(text(chosen)).toContain('委託人選擇的時間');
    // 走查用 region 名稱找這一區（#1321 修正輪）：section 帶 aria-label，選擇與時間各是一段完整的文字
    expect(chosen).toMatch(/<section aria-label="委託人填寫的資料">[\s\S]*電子郵件信箱：同意；平台站內通知：不同意[\s\S]*委託人選擇的時間[\s\S]*<\/section>/);
    expect(chosen).toMatch(/>電子郵件信箱：同意；平台站內通知：不同意</);
    expect(chosen).toMatch(/>委託人選擇的時間</);
    expect(chosen).toMatch(/2026[^<]*12[^<]*24/);
  });
  it('業者代勾的舊勾選不顯示成委託人的選擇', () => {
    expect(text(view('management', { managementTerms: { electronicNotice: { mandator: { email: true, platform: true } } } }))).toContain('尚未選擇，等委託人在自己的案件頁選');
  });
  it('受託人已同意的勾選顯示成已勾', () => {
    const html = view('management', { managementTerms: { electronicNotice: { mandatary: { email: true, platform: false } } } });
    expect(html).toMatch(/id="f-managementTerms-electronicNotice-mandatary-email"[^>]*aria-checked="true"|aria-checked="true"[^>]*id="f-managementTerms-electronicNotice-mandatary-email"/);
  });
});

describe('委託管理：再請委託人處理（#1321）', () => {
  const CHOSEN = { email: true, platform: false, textVersion: 1, partyId: '01JTESTMANDATOR00000000000', chosenAt: '2026-12-24T02:30:00.000Z' };
  const CONTACT = { registeredAddress: 'a', mailingAddress: 'b', phone: '0912' };
  it('委託人還沒填完或還沒選：委託人填寫的資料區有「通知委託人」', () => {
    expect(view('management')).toMatch(/<button[^>]*>通知委託人<\/button>/);
    expect(view('management', { mandatorContact: CONTACT })).toContain('通知委託人');
  });
  it('都處理完、代辦帳號、草稿以外：沒有這顆按鈕', () => {
    expect(view('management', { mandatorContact: CONTACT, managementTerms: { electronicNotice: { mandator: CHOSEN } } })).not.toContain('通知委託人');
    expect(view('management', { mandatorEmail: 'owner-01jtest@proxy.invalid' })).not.toContain('通知委託人');
    expect(view('management', {}, true)).not.toContain('通知委託人');
  });
  it('按下後的結果寫在按鈕旁的 role=status', () => {
    expect(view('management', {}, false, '已通知委託人')).toMatch(/role="status"[^>]*>已通知委託人</);
  });
});

describe('委託租賃', () => {
  it('沒車位時只有「有車位」勾選，勾了才出現車位細項', () => {
    expect(text(view('letting_mandate'))).not.toContain('車位位置');
    const parked = { parking: { position: 'under', access: null, accessLevel: '', kind: null, level: 'B1', number: '12' } };
    const t = text(view('letting_mandate', parked));
    expect(t).toContain('車位位置');
    expect(t).toContain('車位的使用範圍');
  });
  it('附屬設備可新增與移除', () => {
    const html = view('letting_mandate', { equipment: [{ name: '洗衣機', quantity: 1 }] });
    expect(html).toContain('aria-label="第 1 項設備的名稱"');
    expect(html).toContain('aria-label="移除第 1 項設備"');
    expect(text(html)).toContain('新增設備');
  });
});

// #1313：委託管理的標示欄位與現況確認書備註在畫面上能填。
describe('委託管理的標示與現況確認書（#1313）', () => {
  const ITEMS = [{ propertyId: 'P1', propertyName: '一號房', propertyAddress: '某路 1 號', scopes: [] }];
  function managementView(version: number, units: Record<string, unknown> = { P1: { hasEncumbrance: false, hasParking: true } }) {
    const base = initialFieldsFor('management', {});
    const contract = { id: 'C1', contract_type: 'management', status: 'draft', fields: { ...base, templateVersion: version, units }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
    return renderToStaticMarkup(
      createElement(DraftFormView, {
        spec: buildDraftSpec(contract, ITEMS),
        fields: initialDraftFields(contract),
        contractType: 'management',
        missingIds: new Set<string>(),
        touchedIds: new Set<string>(),
        disabled: false,
        onChange: () => undefined,
        onTouch: () => undefined,
        review: { on: null, at: null, cleared: false, earliest: null, message: null, error: null, busy: false, today: '2026-12-21', now: new Date('2026-12-21T12:00:00+08:00'), method: 'online', onRecord: () => undefined, onEdit: () => undefined },
      }),
    );
  }

  it('租賃單位區塊有地號、總面積、主建物、附屬建物、共有部分、車位有無與車位數', () => {
    const html = managementView(5);
    for (const id of ['f-units-P1-lotNo', 'f-units-P1-totalArea', 'f-units-P1-mainBuilding', 'f-units-P1-accessoryBuilding', 'f-units-P1-commonPart', 'f-units-P1-hasParking', 'f-units-P1-parkingCars', 'f-units-P1-parkingMotorcycles']) {
      expect(html, id).toContain(`id="${id}"`);
    }
    const t = text(html);
    expect(t).toContain('基地坐落地號');
    expect(t).toContain('專有部分面積共計');
    expect(t).toContain('汽車停車位數');
    expect(t).toContain('機車停車位數');
  });

  it('沒選有車位時不顯示車位數', () => {
    expect(managementView(5, { P1: { hasEncumbrance: false, hasParking: false } })).not.toContain('f-units-P1-parkingCars');
  });

  it('v5：現況確認書的備註上限 200 字，「已記載」的項目標必填；v4 維持 30 字', () => {
    const v5 = managementView(5);
    expect(v5).toContain('maxLength="200"');
    expect(v5).toContain('建物型態與現況格局的備註（選「已記載」時必填）');
    const v4 = managementView(4);
    expect(v4).toContain('maxLength="30"');
    expect(v4).not.toContain('maxLength="200"');
    expect(v4).not.toContain('時必填');
  });
});
