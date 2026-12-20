// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import { REPAIR_ERROR_TEXT, REPAIR_FORWARDED_NOTE, REPAIR_TEXT, repairErrorText, REPAIR_UNAVAILABLE_ERROR } from '@/lib/labels/repair-labels';
import type { RepairInternalNote, RepairListMeta, RepairPhoto, RepairRecord, RepairView } from '@/lib/repairs/types';
import { RepairCancelBody, RepairCompleteBody, RepairConfirmStep, RepairStartBody } from './RepairCompleteModal';
import RepairCreateForm, { annexOptions, reporterOptions } from './RepairCreateForm';
import RepairDetail from './RepairDetail';
import RepairForwardForm from './RepairForwardForm';
import RepairList, { summarize, viewLabel } from './RepairList';
import RepairPhotoGrid, { photoAlt } from './RepairPhotoGrid';
import RepairProcessForm from './RepairProcessForm';
import { RepairPanelBody, type RepairPanelBodyProps, type RepairPanelLoad } from './CaseRepairPanel';

// 案件詳情的修繕紀錄區段（MIL-133 畫面段）：空狀態、列表、登錄表單、處理過程、三種狀態轉移與確認、內部備註、唯讀、代管範圍、錯誤碼。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。互動邏輯在 form-state.test.ts 與 repair-api.test.ts。
// 抽屜與對話框只在瀏覽器裡渲染，所以這裡直接渲染它們的內容元件。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

const CASE_ID = '01HZ0000000000000000000001';
const REPAIR_ID = '01HZ0000000000000000000020';

const members = [
  { partyId: 'P-LESSEE', displayName: '王承租', relation: 'lessee' as const, validUntil: null },
  { partyId: 'P-CO', displayName: '林共同', relation: 'co_lessee' as const, validUntil: null },
  { partyId: 'P-OLD', displayName: '舊承租', relation: 'lessee' as const, validUntil: '2026-01-01T00:00:00.000Z' },
  { partyId: 'P-LESSOR', displayName: '陳出租', relation: 'lessor' as const, validUntil: null },
];

const annexRows = [
  { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host' as const, name: '冷氣', quantity: 2, repair: 'landlord' as const, note: '' },
  { rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host' as const, name: '冰箱', quantity: 1, repair: 'tenant' as const, note: '二手' },
];

function record(extra: Partial<RepairRecord> = {}): RepairRecord {
  return {
    id: REPAIR_ID,
    caseId: CASE_ID,
    kind: 'repair',
    relatedRecordId: null,
    rentalUnitId: null,
    state: 'reported',
    reporterPartyId: 'P-LESSEE',
    reporterName: '王承租',
    reporterRelation: 'lessee',
    reportChannel: 'phone',
    reportedOn: '2026-11-20',
    location: '浴室',
    description: '浴室水龍頭漏水，已經滴了三天',
    annexRow: null,
    liabilityBasis: null,
    lessorNotifiedOn: null,
    lessorNotifiedVia: null,
    demandOn: null,
    demandVia: null,
    demandDeadline: null,
    lessorRespondedOn: null,
    lessorResponse: '',
    entryNoticeOn: null,
    impactScope: '',
    impactFrom: null,
    impactTo: null,
    lesseeTerminatedOn: null,
    handlerPartyId: null,
    handlerName: null,
    startedAt: null,
    completedOn: null,
    repairedBy: '',
    cost: null,
    payer: null,
    advancedBy: null,
    settlementMethod: null,
    settlementOn: null,
    completedAt: null,
    cancelReason: '',
    cancelledAt: null,
    createdByPartyId: 'P-LESSOR',
    createdAt: '2026-11-20T01:00:00.000Z',
    updatedAt: null,
    ...extra,
  };
}

const note = (id: string, body: string): RepairInternalNote => ({ id, recordId: REPAIR_ID, authorName: '業務小張', body, createdAt: '2026-11-21T01:00:00.000Z' });
const photo = (id: string, caption = ''): RepairPhoto => ({ id, recordId: REPAIR_ID, caption, fileName: `${id}.jpg`, contentType: 'image/jpeg', byteSize: 1000, createdAt: '2026-11-20T02:00:00.000Z' });
const view = (extra: Partial<RepairRecord> = {}, rest: Partial<RepairView> = {}): RepairView => ({ record: record(extra), photos: [], internalNotes: [], ...rest });

const MANAGE: RepairListMeta = { canManage: true, canForward: false, canOwnerHandle: false };
const READ_ONLY: RepairListMeta = { canManage: false, canForward: false, canOwnerHandle: false };
const FORWARD_ONLY: RepairListMeta = { canManage: false, canForward: true, canOwnerHandle: false };
const OWNER_HANDLE: RepairListMeta = { canManage: false, canForward: false, canOwnerHandle: true };

const app = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(AntApp, null, child));

function renderPanel(load: RepairPanelLoad, props: Partial<RepairPanelBodyProps> = {}): string {
  const base: RepairPanelBodyProps = {
    caseId: CASE_ID,
    caseState: 'active',
    readOnly: false,
    members,
    load,
    selectedId: null,
    createOpen: false,
    forwardOpen: false,
    onSelect: () => undefined,
    onCreateOpen: () => undefined,
    onForwardOpen: () => undefined,
    onReload: async () => undefined,
  };
  return app(createElement(RepairPanelBody, { ...base, ...props }));
}

const ready = (views: RepairView[], meta: RepairListMeta = MANAGE): RepairPanelLoad => ({ status: 'ready', views, annexRows, meta });

function renderDetail(v: RepairView, meta: RepairListMeta = MANAGE, readOnly = false): string {
  return app(createElement(RepairDetail, { caseId: CASE_ID, view: v, meta, readOnly, onChanged: async () => undefined }));
}

/** 標記裡有沒有這個文字的按鈕。antd 會在兩個中文字的按鈕文字中間加空白，例如「完 成」。 */
function hasButton(html: string, text: string): boolean {
  const spaced = text.length === 2 ? `${text[0]} ?${text[1]}` : text;
  return new RegExp(`<button[^>]*><span>${spaced}</span></button>`).test(html);
}

describe('載入與無法操作', () => {
  it('載入中用 progress，不用 live region', () => {
    const html = renderPanel({ status: 'loading' });
    expect(html).toContain('<progress');
    expect(html).toContain(`aria-label="${REPAIR_TEXT.loading}"`);
    expect(html).not.toContain('aria-live');
  });

  it('讀不到時（權限、轉租案件的屋主）一律顯示「目前無法操作」，沒有任何按鈕', () => {
    const html = renderPanel({ status: 'unavailable' });
    expect(html).toContain(REPAIR_TEXT.unavailable);
    expect(hasButton(html, REPAIR_TEXT.createButton)).toBe(false);
    expect(hasButton(html, REPAIR_TEXT.forwardButton)).toBe(false);
  });
});

describe('空狀態', () => {
  it('有寫入權限：說明承租人報修後或代為登錄後會列在這裡，有「登錄修繕」按鈕', () => {
    const html = renderPanel(ready([]));
    expect(html).toContain('還沒有修繕紀錄');
    expect(html).toContain('承租人報修後，或你代為登錄後，會列在這裡。');
    expect(hasButton(html, REPAIR_TEXT.createButton)).toBe(true);
  });

  it('沒有寫入權限（viewer）：只說承租人報修後會列在這裡，沒有按鈕', () => {
    const html = renderPanel(ready([], READ_ONLY));
    expect(html).toContain(REPAIR_TEXT.readOnlyEmpty);
    expect(hasButton(html, REPAIR_TEXT.createButton)).toBe(false);
    expect(html).toContain(REPAIR_TEXT.readOnlyNotice);
  });

  it('屋主的唯讀版本：即使伺服器說能寫，也沒有按鈕', () => {
    const html = renderPanel(ready([], MANAGE), { readOnly: true });
    expect(hasButton(html, REPAIR_TEXT.createButton)).toBe(false);
  });

  it('案件已結案：沒有按鈕，說明紀錄只能查看', () => {
    const html = renderPanel(ready([view()], READ_ONLY), { caseState: 'closed' });
    expect(hasButton(html, REPAIR_TEXT.createButton)).toBe(false);
    expect(html).toContain(REPAIR_TEXT.closedNotice);
  });
});

describe('代管業者：委託範圍不含修繕', () => {
  it('不顯示「登錄修繕」，顯示「記錄已轉知屋主」與說明', () => {
    const html = renderPanel(ready([], FORWARD_ONLY));
    expect(hasButton(html, REPAIR_TEXT.createButton)).toBe(false);
    expect(hasButton(html, REPAIR_TEXT.forwardButton)).toBe(true);
    expect(html).toContain(REPAIR_TEXT.forwardHint);
  });

  it('範圍含修繕（canManage 與 canForward 都是真）：與自管相同，只有「登錄修繕」', () => {
    const html = renderPanel(ready([], { canManage: true, canForward: true, canOwnerHandle: false }));
    expect(hasButton(html, REPAIR_TEXT.createButton)).toBe(true);
    expect(hasButton(html, REPAIR_TEXT.forwardButton)).toBe(false);
  });
});

describe('列表', () => {
  const forwarded = view({ id: '01HZ0000000000000000000021', kind: 'forwarded_to_owner', description: '電梯故障，已轉知屋主', location: '' });
  const html = renderPanel(ready([view({ state: 'in_progress' }), forwarded]));

  it('每筆顯示報修日、報修人、部位、內容摘要與狀態標籤', () => {
    expect(html).toContain('2026-11-20');
    expect(html).toContain('王承租（承租人）');
    expect(html).toContain('浴室');
    expect(html).toContain('浴室水龍頭漏水');
    expect(html).toContain('處理中');
  });

  it('「已轉知屋主」的紀錄用不同的標籤，並寫「業者只轉知，不處理修繕」', () => {
    expect(html).toContain('已轉知屋主');
    expect(html).toContain(REPAIR_FORWARDED_NOTE);
    expect(html).toContain(REPAIR_TEXT.noLocation);
  });

  it('桌面表格與窄螢幕卡片用同一份資料，都有「查看」按鈕，名稱帶對象', () => {
    expect(html).toContain('tableView');
    expect(html).toContain('cardView');
    expect(html).toContain(`aria-label="${viewLabel(view({ state: 'in_progress' }))}"`);
    expect(viewLabel(view())).toContain('查看');
    expect(viewLabel(view())).toContain('浴室水龍頭漏水');
  });

  it('摘要過長時截斷並加刪節號', () => {
    expect(summarize('一二三四五六七八九十', 5)).toBe('一二三四五…');
    expect(summarize('短', 5)).toBe('短');
  });

  it('列表單獨渲染：沒有資料時顯示傳入的空狀態', () => {
    const empty = app(createElement(RepairList, { views: [], emptyNode: createElement('p', null, '沒有東西'), onView: () => undefined }));
    expect(empty).toContain('沒有東西');
  });

  it('自己寫的檔不用 inline style，CSS 不寫死色碼（antd 自己輸出的 style 屬性不算）', () => {
    const dir = fileURLToPath(new URL('.', import.meta.url));
    for (const name of readdirSync(dir).filter((n) => /\.(tsx|css)$/.test(n))) {
      const text = readFileSync(join(dir, name), 'utf8');
      expect(text, name).not.toMatch(/\bstyle=/);
      expect(text, name).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});

describe('登錄表單', () => {
  const html = app(createElement(RepairCreateForm, { caseId: CASE_ID, annexRows, members, onDone: () => undefined, onCancel: () => undefined }));

  it('報修內容與報修管道必填，每個欄位有 label', () => {
    expect(html).toContain(REPAIR_TEXT.fieldDescription);
    expect(html).toContain(`${REPAIR_TEXT.fieldChannel}（必填）`);
    expect(html).toContain('<label');
    expect(html).toContain('name="description"');
  });

  it('有部位、報修日、報修人、對應設備與照片選擇', () => {
    expect(html).toContain(REPAIR_TEXT.fieldLocation);
    expect(html).toContain(REPAIR_TEXT.fieldReportedOn);
    expect(html).toContain(REPAIR_TEXT.fieldReporter);
    expect(html).toContain(REPAIR_TEXT.annexRowLabel);
    expect(html).toContain('type="file"');
    expect(html).toContain('accept="image/jpeg,image/png"');
    expect(html).toContain(REPAIR_TEXT.photoRule);
  });

  it('用原生的送出按鈕', () => {
    expect(html).toContain('<form');
    expect(html).toContain('type="submit"');
  });

  it('報修人選項：目前有效的承租人與共同承租人，不含出租人與已結束的成員', () => {
    expect(reporterOptions(members)).toEqual([
      { value: 'P-LESSEE', label: '王承租（承租人）' },
      { value: 'P-CO', label: '林共同（共同承租人）' },
    ]);
  });

  it('設備選項帶名稱、數量與修繕責任，只顯示資料，不推論誰該付費', () => {
    expect(annexOptions(annexRows)).toEqual([
      { value: '0', label: '冷氣，數量 2，修繕責任：出租人' },
      { value: '1', label: '冰箱，數量 1，修繕責任：承租人' },
    ]);
    expect(html).toContain(REPAIR_TEXT.annexRowDataNote);
  });

  it('合約沒有完成的設備附件（annexRows 是空陣列）時，不顯示對應設備欄位', () => {
    const none = app(createElement(RepairCreateForm, { caseId: CASE_ID, annexRows: [], members, onDone: () => undefined, onCancel: () => undefined }));
    expect(none).not.toContain(REPAIR_TEXT.annexRowLabel);
  });
});

describe('詳情：報修內容與設備附件列', () => {
  it('顯示報修內容、報修人、管道、部位，設備列帶名稱、數量與修繕責任', () => {
    const html = renderDetail(view({ annexRow: { rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host' as const, name: '冰箱', quantity: 1, repair: 'tenant', note: '' } }));
    expect(html).toContain('浴室水龍頭漏水，已經滴了三天');
    expect(html).toContain('王承租（承租人）');
    expect(html).toContain('電話');
    expect(html).toContain('冰箱，數量 1，修繕責任：承租人');
    expect(html).toContain(REPAIR_TEXT.annexRowDataNote);
  });

  it('主辦組織代為登錄時，報修人寫出登錄的人', () => {
    const html = renderDetail(view({ reporterRelation: 'host', reporterName: '業務小張' }));
    expect(html).toContain('主辦組織代為登錄（業務小張）');
  });

  it('處理過程旁寫「平台只記錄，不判斷期限是否相當」，沒有預設天數與逾期的說法', () => {
    const html = renderDetail(view({ demandOn: '2026-11-21', demandDeadline: '2026-11-25' }), READ_ONLY);
    expect(html).toContain(REPAIR_TEXT.recordOnlyNote);
    expect(html).toContain('2026-11-25');
    expect(html).not.toMatch(/逾期|超過期限|違約/);
  });
});

describe('詳情：處理過程', () => {
  it('未完成且能寫入：顯示處理過程表單（催告、所定期限、出租人回應、影響居住、入內修繕、終止租約、責任依據）', () => {
    const html = renderDetail(view());
    for (const label of [
      REPAIR_TEXT.fieldLiabilityBasis,
      REPAIR_TEXT.fieldLessorNotifiedOn,
      REPAIR_TEXT.fieldDemandOn,
      REPAIR_TEXT.fieldDemandDeadline,
      REPAIR_TEXT.fieldLessorResponse,
      REPAIR_TEXT.fieldEntryNoticeOn,
      REPAIR_TEXT.fieldImpactScope,
      REPAIR_TEXT.fieldLesseeTerminatedOn,
    ]) {
      expect(html).toContain(label);
    }
    expect(hasButton(html, REPAIR_TEXT.processSave)).toBe(true);
  });

  it('處理過程表單單獨渲染：帶入已填的值，所定期限旁寫平台不判斷', () => {
    const html = app(createElement(RepairProcessForm, { caseId: CASE_ID, record: record({ demandOn: '2026-11-21', demandDeadline: '2026-11-28', lessorResponse: '下週處理' }), onSaved: async () => undefined }));
    expect(html).toContain('value="2026-11-21"');
    expect(html).toContain('value="2026-11-28"');
    expect(html).toContain('下週處理');
    expect(html).toContain('平台不判斷期限是否相當');
  });

  it('唯讀：只列有填的欄位，沒有表單', () => {
    const html = renderDetail(view({ demandOn: '2026-11-21', lessorResponse: '下週處理' }), READ_ONLY);
    expect(html).toContain('下週處理');
    expect(html).toContain(REPAIR_TEXT.fieldDemandOn);
    expect(html).not.toContain(REPAIR_TEXT.fieldDemandDeadline);
    expect(hasButton(html, REPAIR_TEXT.processSave)).toBe(false);
  });

  it('唯讀而且沒填任何處理過程：顯示「還沒有記錄」', () => {
    expect(renderDetail(view(), READ_ONLY)).toContain(REPAIR_TEXT.processEmpty);
  });
});

describe('詳情：狀態轉移的入口', () => {
  it('已報修：有「開始處理」「完成」「取消這筆紀錄」', () => {
    const html = renderDetail(view());
    expect(hasButton(html, REPAIR_TEXT.startButton)).toBe(true);
    expect(hasButton(html, REPAIR_TEXT.completeButton)).toBe(true);
    expect(hasButton(html, REPAIR_TEXT.cancelRecordButton)).toBe(true);
  });

  it('處理中：沒有「開始處理」，仍能完成與取消', () => {
    const html = renderDetail(view({ state: 'in_progress' }));
    expect(hasButton(html, REPAIR_TEXT.startButton)).toBe(false);
    expect(hasButton(html, REPAIR_TEXT.completeButton)).toBe(true);
    expect(hasButton(html, REPAIR_TEXT.cancelRecordButton)).toBe(true);
  });

  it('已完成：沒有任何修改入口，寫「已完成或已取消的紀錄不能修改」，費用與付款方照實顯示', () => {
    const html = renderDetail(view({ state: 'completed', completedOn: '2026-11-25', repairedBy: '王師傅水電行', cost: 3200, payer: 'lessor', advancedBy: 'lessee', settlementMethod: 'rent_deduction', settlementOn: '2026-12-05' }));
    expect(hasButton(html, REPAIR_TEXT.startButton)).toBe(false);
    expect(hasButton(html, REPAIR_TEXT.completeButton)).toBe(false);
    expect(hasButton(html, REPAIR_TEXT.cancelRecordButton)).toBe(false);
    expect(hasButton(html, REPAIR_TEXT.processSave)).toBe(false);
    expect(html).toContain(REPAIR_TEXT.immutableNotice);
    expect(html).toContain('新台幣 3,200 元');
    expect(html).toContain('王師傅水電行');
    expect(html).toContain('從租金扣除');
    expect(html).not.toContain('type="file"');
  });

  it('已完成而且費用被伺服器濾掉（cost 是 null）：不顯示費用、付款方，也不顯示空欄位', () => {
    const html = renderDetail(view({ state: 'completed', completedOn: '2026-11-25', cost: null, payer: null }), READ_ONLY);
    expect(html).not.toContain('費用');
    expect(html).not.toContain('付款方');
  });

  it('已取消：顯示取消原因，沒有修改入口', () => {
    const html = renderDetail(view({ state: 'cancelled', cancelReason: '承租人自行修好了' }));
    expect(html).toContain('承租人自行修好了');
    expect(hasButton(html, REPAIR_TEXT.completeButton)).toBe(false);
    expect(html).toContain(REPAIR_TEXT.immutableNotice);
  });

  it('費用是 0 也照實顯示', () => {
    expect(renderDetail(view({ state: 'completed', cost: 0, payer: 'owner' }), READ_ONLY)).toContain('新台幣 0 元');
  });
});

describe('詳情：唯讀', () => {
  it('viewer（canManage 是 false）沒有任何寫入控制項', () => {
    const html = renderDetail(view({}, { internalNotes: [note('N1', '內部記事')] }), READ_ONLY);
    for (const text of [REPAIR_TEXT.startButton, REPAIR_TEXT.completeButton, REPAIR_TEXT.cancelRecordButton, REPAIR_TEXT.processSave, REPAIR_TEXT.noteSubmit]) {
      expect(hasButton(html, text)).toBe(false);
    }
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain('<form');
  });

  it('屋主的唯讀版本（readOnly）：即使 canManage 是 true 也沒有任何寫入控制項', () => {
    const html = renderDetail(view(), MANAGE, true);
    expect(hasButton(html, REPAIR_TEXT.completeButton)).toBe(false);
    expect(html).not.toContain('<form');
  });

  it('屋主收到的 internalNotes 是 null：沒有內部備註區塊', () => {
    const html = renderDetail(view({}, { internalNotes: null }), READ_ONLY, true);
    expect(html).not.toContain(REPAIR_TEXT.notesTitle);
    expect(html).not.toContain(REPAIR_TEXT.notesHint);
  });

  it('「已轉知屋主」的紀錄：寫「業者只轉知，不處理修繕」，沒有照片區塊與任何寫入入口', () => {
    const html = renderDetail(view({ kind: 'forwarded_to_owner', lessorNotifiedOn: '2026-11-22', lessorNotifiedVia: 'email' }), FORWARD_ONLY);
    expect(html).toContain(REPAIR_FORWARDED_NOTE);
    expect(html).toContain('2026-11-22');
    expect(html).toContain(REPAIR_TEXT.forwardDataTitle);
    expect(html).toContain('轉知日');
    expect(html).not.toContain(REPAIR_TEXT.fieldLessorNotifiedOn);
    expect(html).not.toContain(REPAIR_TEXT.photosTitle);
    expect(hasButton(html, REPAIR_TEXT.completeButton)).toBe(false);
  });
});

describe('內部備註', () => {
  it('主辦組織：看得到備註，有「只有你的組織看得到」的說明與新增表單', () => {
    const html = renderDetail(view({}, { internalNotes: [note('N1', '先請水電師傅估價')] }));
    expect(html).toContain(REPAIR_TEXT.notesTitle);
    expect(html).toContain('只有你的組織看得到');
    expect(html).toContain('先請水電師傅估價');
    expect(html).toContain('業務小張');
    expect(hasButton(html, REPAIR_TEXT.noteSubmit)).toBe(true);
  });

  it('完成之後仍能新增備註', () => {
    const html = renderDetail(view({ state: 'completed', cost: 0, payer: 'lessor' }, { internalNotes: [] }));
    expect(hasButton(html, REPAIR_TEXT.noteSubmit)).toBe(true);
    expect(html).toContain(REPAIR_TEXT.notesEmpty);
  });
});

describe('照片', () => {
  it('縮圖有替代文字：有說明用說明，沒有說明用「修繕照片」加序號', () => {
    expect(photoAlt({ caption: '漏水的接頭' }, 0)).toBe('漏水的接頭');
    expect(photoAlt({ caption: ' ' }, 2)).toBe('修繕照片 3');
    const html = app(createElement(RepairPhotoGrid, { caseId: CASE_ID, repairId: REPAIR_ID, photos: [photo('PH1', '漏水的接頭'), photo('PH2')] }));
    expect(html).toContain('alt="漏水的接頭"');
    expect(html).toContain('alt="修繕照片 2"');
    expect(html).toContain(`/api/cases/${CASE_ID}/repairs/${REPAIR_ID}/photos/PH1`);
    expect(html).toContain('width=');
    expect(html).toContain('height=');
  });

  it('沒有照片時顯示說明', () => {
    expect(app(createElement(RepairPhotoGrid, { caseId: CASE_ID, repairId: REPAIR_ID, photos: [] }))).toContain(REPAIR_TEXT.photosEmpty);
  });

  it('未完成且能寫入：有照片上傳，說明規則；完成後沒有', () => {
    const editable = renderDetail(view({}, { photos: [photo('PH1')] }));
    expect(editable).toContain('type="file"');
    expect(editable).toContain(REPAIR_TEXT.photoRule);
    expect(renderDetail(view({ state: 'completed', cost: 0, payer: 'lessor' }, { photos: [photo('PH1')] }))).not.toContain('type="file"');
  });
});

describe('完成與取消：確認視窗', () => {
  it('完成的對話框：必填費用與付款方，選填完成日、完成人、墊付人、償還方式與日期，寫明「完成後不能再修改」', () => {
    const html = app(createElement(RepairCompleteBody, { caseId: CASE_ID, record: record(), onDone: async () => undefined, onClose: () => undefined }));
    expect(html).toContain(`${REPAIR_TEXT.fieldCost}（必填）`);
    expect(html).toContain(`${REPAIR_TEXT.fieldPayer}（必填）`);
    for (const label of [REPAIR_TEXT.fieldCompletedOn, REPAIR_TEXT.fieldRepairedBy, REPAIR_TEXT.fieldAdvancedBy, REPAIR_TEXT.fieldSettlementMethod, REPAIR_TEXT.fieldSettlementOn]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('完成後不能再修改');
    expect(html).toContain('inputMode="numeric"');
    expect(html).not.toContain('type="number"');
  });

  it('取消的對話框：原因選填，寫明取消後不能再修改', () => {
    const html = app(createElement(RepairCancelBody, { caseId: CASE_ID, record: record(), onDone: async () => undefined, onClose: () => undefined }));
    expect(html).toContain(REPAIR_TEXT.fieldCancelReason);
    expect(html).toContain('取消後不能再修改');
  });

  it('確認步驟：完成的確認文字寫明「完成後不能再修改」，有確認與返回兩個按鈕', () => {
    expect(REPAIR_TEXT.completeConfirmBody).toBe('完成後不能再修改。');
    const html = app(
      createElement(RepairConfirmStep, {
        title: REPAIR_TEXT.completeConfirmTitle,
        body: REPAIR_TEXT.completeConfirmBody,
        okText: REPAIR_TEXT.completeConfirmOk,
        backText: REPAIR_TEXT.completeConfirmBack,
        busy: false,
        onOk: () => undefined,
        onBack: () => undefined,
      }),
    );
    expect(html).toContain('完成後不能再修改');
    expect(html).toContain(REPAIR_TEXT.completeConfirmOk);
    expect(html).toContain(REPAIR_TEXT.completeConfirmBack);
  });

  it('取消的確認文字寫明取消後不能再修改', () => {
    expect(REPAIR_TEXT.cancelConfirmBody).toContain('不能再修改');
    expect(REPAIR_TEXT.cancelConfirmOk).toBe('確認取消');
  });
});

describe('記錄已轉知屋主的表單', () => {
  const html = app(createElement(RepairForwardForm, { caseId: CASE_ID, members, relatable: [view()], onDone: () => undefined, onCancel: () => undefined }));

  it('說明委託範圍不含修繕，業者只轉知', () => {
    expect(html).toContain(REPAIR_TEXT.forwardHint);
    expect(html).toContain(`${REPAIR_TEXT.fieldForwardDescription}（必填）`);
  });

  it('有轉知日、轉知方式、屋主回覆日與屋主回覆，沒有費用與狀態', () => {
    expect(html).toContain(REPAIR_TEXT.fieldLessorNotifiedOnForward);
    expect(html).toContain(REPAIR_TEXT.fieldLessorNotifiedViaForward);
    expect(html).toContain(REPAIR_TEXT.fieldForwardRespondedOn);
    expect(html).toContain(REPAIR_TEXT.fieldForwardResponse);
    expect(html).not.toContain(REPAIR_TEXT.fieldCost);
    expect(html).toContain(REPAIR_TEXT.fieldForwardRelated);
  });
});

describe('錯誤碼對照', () => {
  it('immutable 顯示「已完成或已取消的修繕紀錄不能修改」', () => {
    expect(REPAIR_ERROR_TEXT.immutable).toBe('已完成或已取消的修繕紀錄不能修改。');
  });

  it('伺服器會回的碼都有對照文字', () => {
    for (const code of [
      'not_applicable',
      'no_completed_contract',
      'unknown_annex_row',
      'unknown_reporter',
      'unknown_related',
      'too_many_photos',
      'too_many',
      'not_a_repair',
      'immutable',
      'inconsistent_dates',
      'invalid_transition',
      'cost_required',
      'invalid_cost',
      'payer_required',
      'invalid_payer',
      'completed_before_reported',
    ]) {
      expect(REPAIR_ERROR_TEXT[code], code).toBeTruthy();
    }
  });
});

// 屋主處理修繕（#1083）：業者不能代為處理時，屋主在自己的案件頁（readOnly 版本）推進同一筆紀錄。
// 顯示條件只看 meta.canOwnerHandle。「不能代為處理」的三種原因（範圍不含修繕、委託無效、業者不符代操作條件）由伺服器判斷，
// 三種都回同一個 meta，所以畫面對三種的反應相同，下面逐一列出。
describe('屋主處理修繕：入口', () => {
  const CAUSES: Array<[string, RepairListMeta]> = [
    ['委託範圍不含修繕', OWNER_HANDLE],
    ['委託已經無效', OWNER_HANDLE],
    ['業者不符代為操作的條件', OWNER_HANDLE],
  ];

  it.each(CAUSES)('%s：meta.canOwnerHandle 為真，已報修的紀錄有開始處理、完成、取消', (_cause, meta) => {
    const html = renderDetail(view(), meta, true);
    expect(hasButton(html, REPAIR_TEXT.startButton)).toBe(true);
    expect(hasButton(html, REPAIR_TEXT.completeButton)).toBe(true);
    expect(hasButton(html, REPAIR_TEXT.cancelRecordButton)).toBe(true);
    // 屋主只推進狀態：沒有處理過程表單、照片上傳
    expect(html).not.toContain('<form');
    expect(html).not.toContain('type="file"');
  });

  it('業者能代為處理（canOwnerHandle 為假）：屋主頁沒有任何處理按鈕', () => {
    const html = renderDetail(view(), READ_ONLY, true);
    expect(hasButton(html, REPAIR_TEXT.startButton)).toBe(false);
    expect(hasButton(html, REPAIR_TEXT.completeButton)).toBe(false);
    expect(hasButton(html, REPAIR_TEXT.cancelRecordButton)).toBe(false);
  });

  it('只列目前狀態允許的下一步：處理中沒有開始處理；已完成、已取消、已轉知屋主都沒有按鈕', () => {
    const inProgress = renderDetail(view({ state: 'in_progress' }), OWNER_HANDLE, true);
    expect(hasButton(inProgress, REPAIR_TEXT.startButton)).toBe(false);
    expect(hasButton(inProgress, REPAIR_TEXT.completeButton)).toBe(true);
    for (const rec of [{ state: 'completed' as const }, { state: 'cancelled' as const }, { kind: 'forwarded_to_owner' as const }]) {
      const html = renderDetail(view(rec), OWNER_HANDLE, true);
      expect(hasButton(html, REPAIR_TEXT.startButton)).toBe(false);
      expect(hasButton(html, REPAIR_TEXT.completeButton)).toBe(false);
      expect(hasButton(html, REPAIR_TEXT.cancelRecordButton)).toBe(false);
    }
  });

  it('列表上方的說明寫明由屋主處理，且沒有「登錄修繕」', () => {
    const html = renderPanel(ready([view()], OWNER_HANDLE), { readOnly: true });
    expect(html).toContain(REPAIR_TEXT.ownerHandleNotice);
    expect(html).not.toContain(REPAIR_TEXT.readOnlyNotice);
    expect(hasButton(html, REPAIR_TEXT.createButton)).toBe(false);
  });

  it('canOwnerHandle 為假時說明維持「你只能查看修繕紀錄」', () => {
    const html = renderPanel(ready([view()], READ_ONLY), { readOnly: true });
    expect(html).toContain(REPAIR_TEXT.readOnlyNotice);
    expect(html).not.toContain(REPAIR_TEXT.ownerHandleNotice);
  });
});

describe('屋主處理修繕：推進前再次確認', () => {
  it('開始處理：先出現確認步驟，寫明狀態會改成處理中', () => {
    const html = app(createElement(RepairStartBody, { caseId: CASE_ID, record: record(), asOwner: true, onDone: async () => undefined, onClose: () => undefined }));
    expect(html).toContain(REPAIR_TEXT.startConfirmTitle);
    expect(html).toContain(REPAIR_TEXT.startConfirmBody);
    expect(html).toContain(REPAIR_TEXT.startConfirmOk);
    expect(html).toContain(REPAIR_TEXT.startConfirmBack);
  });

  it('完成與取消照舊先填再確認，帶 asOwner 時也能渲染', () => {
    const complete = app(createElement(RepairCompleteBody, { caseId: CASE_ID, record: record(), asOwner: true, onDone: async () => undefined, onClose: () => undefined }));
    expect(complete).toContain(`${REPAIR_TEXT.fieldCost}（必填）`);
    const cancel = app(createElement(RepairCancelBody, { caseId: CASE_ID, record: record(), asOwner: true, onDone: async () => undefined, onClose: () => undefined }));
    expect(cancel).toContain('取消後不能再修改');
  });

  it('API 擋下時寫出原因：狀態不能這樣轉、完成缺費用、不能處理各有文字', () => {
    expect(repairErrorText('invalid_transition', null, 409)).toBe(REPAIR_ERROR_TEXT.invalid_transition);
    expect(repairErrorText('cost_required', null, 422)).toBe(REPAIR_ERROR_TEXT.cost_required);
    expect(repairErrorText(null, null, 404)).toBe(REPAIR_UNAVAILABLE_ERROR);
  });
});
