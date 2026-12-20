// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailMember, CaseDetailView } from '@/lib/case-detail/view';
import type { InspectionConfirmation, InspectionView } from '@/lib/inspection-records/types';
import { demoCaseDetail, detailAccountsFor } from '@/lib/demo-seed/mock-data/case-detail';
import { casePanes } from '../case-panes';
import { HandoverBody, type HandoverBodyProps, type HandoverLoad } from './CaseHandover';
import HandoverCertificate, { SignLinkRow, SigningProgress } from './HandoverCertificate';

// 新版案件詳情「點交與修繕」頁籤的點交部分（#1040）：畫什麼、誰能按什麼、不顯示網址。網路呼叫的形狀在 inspection-api.test.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const member = (over: Partial<CaseDetailMember>): CaseDetailMember => ({ id: 'M', relationLabel: '承租人', name: '李承租', email: 'lessee@example.com', partyId: 'P1', tenant: true, joinedOn: '2026-12-01', active: true, ...over });
const MEMBERS = [member({}), member({ id: 'M2', name: '張共同', relationLabel: '共同承租人', partyId: 'P2' }), member({ id: 'M3', name: '王出租', relationLabel: '出租人', partyId: 'P3', tenant: false })];
const conf = (over: Partial<InspectionConfirmation> = {}): InspectionConfirmation => ({ partyId: 'P1', partyName: '李承租', relation: 'lessee', confirmedAt: '2026-12-02T01:00:00Z', method: 'link', recordedByName: null, ...over });

function inspection(state: InspectionView['record']['state'], over: Partial<InspectionView> = {}, kind: 'move_in' | 'move_out' = 'move_in'): InspectionView {
  return {
    record: {
      id: `I-${kind}`, caseId: 'C1', kind, state, inspectedOn: '2026-12-01', meters: { electricity: 100, gas: 20, water: null },
      rows: [{ rowNo: 0, movableId: 'MV1', provider: 'lessor', name: '冷氣', quantity: 1, repair: 'lessor', condition: state === 'draft' ? '' : '正常', note: '' }],
      note: '', createdByPartyId: 'P3', createdAt: '2026-12-01T00:00:00Z', submittedAt: null, confirmedAt: null, deemedCompletedAt: null, deemedNoticeId: null,
    },
    photos: [], supplements: [], confirmations: [], progress: { requiredCount: 2, confirmedCount: 0 },
    demand: { notices: [], latestDeadlineOn: null, deadlinePassed: false, canDeemCompleted: false }, comparison: null, certificateExternalCompletion: null,
    ...over,
  } as InspectionView;
}

const ready = (views: InspectionView[], canWrite = true): HandoverLoad => ({ status: 'ready', views, canWrite });
const render = (over: Partial<HandoverBodyProps> & { load: HandoverLoad }) =>
  renderToStaticMarkup(
    createElement(HandoverBody, { caseId: 'C1', caseKind: 'lease', caseState: 'active', businessType: 'self_managed', members: MEMBERS, creating: null, createFailure: null, onCreate: () => undefined, onChanged: () => undefined, onChangedCase: () => undefined, ...over }),
  );

describe('點交頁籤的空狀態與建立', () => {
  it('讀取中與讀不到：寫狀態，不畫建立按鈕', () => {
    expect(text(render({ load: { status: 'loading' } }))).toContain(`正在讀取點交紀錄`);
    const t = text(render({ load: { status: 'unavailable' } }));
    expect(t).toContain('目前無法操作');
    expect(t).not.toContain('建立入住點交');
  });

  it('生效中、能寫入：入住點交有建立按鈕；沒有退租點交區', () => {
    const html = render({ load: ready([]) });
    expect(text(html)).toContain('還沒有入住點交');
    expect(html).toMatch(/<button[^>]*>建立入住點交<\/button>/);
    // 沒有退租點交的區；「發起退租」的入口是另一區（#1043）
    expect(html).not.toContain('aria-label="退租點交"');
  });

  it('不能寫入：只說明，沒有建立按鈕', () => {
    const html = render({ load: ready([], false) });
    expect(text(html)).toContain('出租人還沒有建立入住點交');
    expect(html).not.toContain('建立入住點交</button>');
  });

  it('退租中：入住與退租各一區，退租點交有建立按鈕', () => {
    const html = render({ caseState: 'move_out', load: ready([inspection('confirmed')]) });
    expect(html).toContain('aria-label="入住點交"');
    expect(html).toContain('aria-label="退租點交"');
    expect(html).toMatch(/<button[^>]*>建立退租點交<\/button>/);
  });

  it('委託管理案件沒有點交，不畫任何區', () => {
    expect(render({ caseKind: 'management', load: ready([]) })).toBe('');
  });
});

describe('草稿表單', () => {
  it('有點交日期、電表、瓦斯表、水表（選填）、每列設備的狀態與整體備註；送出是主要按鈕，儲存草稿是 outline', () => {
    const html = render({ load: ready([inspection('draft')]) });
    const t = text(html);
    for (const label of ['點交日期', '電表', '瓦斯表', '水表', '冷氣', '狀態', '整體備註']) expect(t).toContain(label);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>送出<\/button>/);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>儲存草稿<\/button>/);
    expect(html).toContain('type="date"');
  });

  it('不能寫入時草稿只寫「尚未送出」，沒有表單', () => {
    const html = render({ load: ready([inspection('draft')], false) });
    expect(text(html)).toContain('出租人還在填寫，尚未送出');
    expect(html).not.toContain('<form');
  });
});

describe('已送出的點交與現場確認（R6）', () => {
  const pending = inspection('pending_lessee_confirmation', { confirmations: [conf({ partyId: 'P2', partyName: '張共同', relation: 'co_lessee', method: 'on_site', recordedByName: '業務小明' })] });

  it('每位承租人一列；還沒確認的有「記錄現場確認」，已確認的寫確認方式與記錄人', () => {
    const html = render({ load: ready([pending]) });
    const t = text(html);
    expect(t).toContain('李承租');
    expect(t).toContain('尚未確認');
    expect(t).toContain('現場確認，記錄人：業務小明');
    expect(html.match(/記錄現場確認：/g)).toHaveLength(1);
    expect(html).toContain('aria-label="記錄現場確認：李承租"');
    expect(t).not.toContain('王出租');
  });

  it('不能寫入時沒有現場確認的按鈕', () => {
    expect(render({ load: ready([pending], false) })).not.toContain('記錄現場確認：');
  });

  it('承租人本人從連結確認的，寫承租人本人確認', () => {
    const html = render({ load: ready([inspection('pending_lessee_confirmation', { confirmations: [conf()] })]) });
    expect(text(html)).toContain('承租人本人確認');
  });

  it('退租點交確認完成（R11）：自管寫進入結算中；代管、包租、轉租寫等點交證明，並接點交證明區', () => {
    const done = inspection('confirmed', { confirmations: [conf(), conf({ partyId: 'P2', partyName: '張共同', relation: 'co_lessee' })] }, 'move_out');
    const self = render({ caseState: 'move_out', businessType: 'self_managed', load: ready([done]) });
    expect(text(self)).toContain('雙方已確認，案件進入結算中');
    expect(self).not.toContain('aria-label="點交證明"');
    const managed = render({ caseState: 'move_out', businessType: 'managed', load: ready([done]) });
    expect(text(managed)).toContain('點交證明完成簽章');
    expect(managed).toContain('aria-label="點交證明"');
    const sublease = render({ caseKind: 'sublease', caseState: 'move_out', businessType: null, load: ready([done]) });
    expect(sublease).toContain('aria-label="點交證明"');
  });
});

describe('退租點交的入住對照（#1100）', () => {
  const comparison = { baseline: 'move_in_record', moveInRecordId: 'I-in', comparison: { rows: [{ kind: 'unchanged', rowNo: 0, name: '冷氣', condition: '正常' }], meters: [], hasRowDifferences: false, counts: { unchanged: 1, changed: 0, added: 0, missing: 0 } } } as InspectionView['comparison'];
  it('退租點交（草稿與已確認）有對照；入住點交沒有', () => {
    for (const state of ['draft', 'confirmed'] as const) {
      expect(text(render({ caseState: 'move_out', load: ready([inspection('confirmed'), inspection(state, { comparison }, 'move_out')]) })), state).toContain('與入住點交對照');
    }
    expect(text(render({ load: ready([inspection('confirmed')]) }))).not.toContain('與入住點交對照');
  });
});

describe('點交證明的簽署進度與簽署連結（R5、R9）', () => {
  it('進度寫目前輪到誰與還有幾位，不寫 email', () => {
    const html = renderToStaticMarkup(createElement(SigningProgress, { info: { currentSigner: { role: 'party_b', name: '李承租' }, pendingCount: 2 } }));
    expect(text(html)).toContain('目前輪到：李承租');
    expect(text(html)).toContain('還有 2 位尚未簽署');
    expect(html).not.toContain('@');
  });

  it('按鈕寫「取得〈姓名〉的簽署連結」，回饋寫已複製誰的連結，畫面沒有網址', () => {
    const html = renderToStaticMarkup(createElement(SignLinkRow, { name: '李承租', busy: false, outcome: { kind: 'copied', name: '李承租', message: '已複製李承租的簽署連結' }, onGet: () => undefined }));
    expect(text(html)).toContain('取得李承租的簽署連結');
    expect(text(html)).toContain('已複製李承租的簽署連結');
    expect(text(html)).not.toMatch(/https?:\/\//);
  });

  it('複製被擋下時寫原因並用警示，仍沒有網址', () => {
    const html = renderToStaticMarkup(createElement(SignLinkRow, { name: '李承租', busy: false, outcome: { kind: 'copy_blocked', name: '李承租', cause: 'denied', title: '無法複製李承租的簽署連結', message: '瀏覽器不允許寫入剪貼簿。' }, onGet: () => undefined }));
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain('無法複製李承租的簽署連結');
  });

  it('證明區讀取中先寫狀態', () => {
    const html = renderToStaticMarkup(createElement(HandoverCertificate, { caseId: 'C1', inspectionId: 'I', kind: 'move_out', caseKind: 'lease', caseState: 'move_out', canWrite: true, onChangedCase: () => undefined }));
    expect(text(html)).toContain('正在讀取點交證明');
  });
});

describe('頁籤內容的掛載（#1046 的 panes）', () => {
  const base = demoCaseDetail(detailAccountsFor('L-04')[0].email, 'L-04', '2026-12-17')!;
  const view = (over: Partial<CaseDetailView>): CaseDetailView => ({ ...base, scope: 'host', ...over });

  it('主辦組織的租賃類案件有點交與修繕的內容', () => {
    for (const kind of ['lease', 'master_lease', 'sublease'] as const) expect(casePanes(view({ kind, state: 'active' })).handover, kind).toBeDefined();
  });
  it('委託類案件與別的組織的成員沒有', () => {
    expect(casePanes(view({ kind: 'management', state: 'active' })).handover).toBeUndefined();
    expect(casePanes(view({ kind: 'letting_mandate', state: 'active' })).handover).toBeUndefined();
    expect(casePanes(view({ kind: 'lease', state: 'active', scope: 'member' })).handover).toBeUndefined();
  });
});
