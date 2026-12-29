// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { CERTIFICATE_LAPSE_REASON_TEXT, CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import type { CertificateApiResult, CertificateCheckResult } from './certificate-api';
import { certificate } from '@/lib/inspection-certificates/certificate-fixtures';
import { certificateViewOf, checkStateOf, currentCertificateOf, showsCertificateSection, type CertificateViewInput, type CheckState } from './certificate-view';

// 點交證明區塊的判斷（MIL-138 畫面段）：由證明的狀態推出標籤、說明與按鈕，檢查結果轉畫面狀態。選單轉 API 的人選在 lib/case-detail/handover-practitioner.test.ts。

const view = (input: Partial<CertificateViewInput> = {}) => certificateViewOf({ certificate: null, kind: 'move_in', canWrite: true, caseState: 'active', ...input });
const ids = (input: Partial<CertificateViewInput>) => view(input).actions.map((a) => a.id);
const find = (input: Partial<CertificateViewInput>, id: string) => view(input).actions.find((a) => a.id === id);

const OK: CheckState = { status: 'ok', result: { ok: true, sendable: true, reasons: [], notices: [], signers: [{ role: 'party_b', title: '承租人', name: '王大同' }] } };
const BLOCKED: CheckState = { status: 'blocked', reasons: [{ code: 'practitioner_not_assigned', message: '尚未指派執業人員' }] };

describe('沒有證明', () => {
  it('能寫入且案件在生效中或退租中：只有「產出點交證明」，能按', () => {
    for (const caseState of ['active', 'move_out']) {
      expect(view({ caseState }).actions).toEqual([{ id: 'generate', label: CERTIFICATE_TEXT.generate, enabled: true, disabledReason: null }]);
    }
  });

  it('退租點交的說明寫完成後案件進入結算中，入住點交不寫', () => {
    expect(view({ kind: 'move_out' }).description).toBe(CERTIFICATE_TEXT.noneDetailMoveOut);
    expect(view({ kind: 'move_in' }).description).toBe(CERTIFICATE_TEXT.noneDetail);
  });

  it('案件已不在生效中或退租中：按鈕停用並寫原因', () => {
    expect(find({ caseState: 'settling' }, 'generate')).toMatchObject({ enabled: false, disabledReason: CERTIFICATE_TEXT.caseStateBlocked });
  });

  it('不能寫入：沒有按鈕', () => {
    expect(ids({ canWrite: false })).toEqual([]);
    expect(view({ canWrite: false }).state).toBeNull();
  });
});

describe('已產出（generated）：送簽、預覽 PDF、放棄', () => {
  const generated = certificate();
  it('三個按鈕，送簽由檢查的結果決定', () => {
    expect(ids({ certificate: generated })).toEqual(['send', 'preview', 'discard']);
    expect(find({ certificate: generated, check: OK }, 'send')).toMatchObject({ enabled: true, disabledReason: null });
  });

  it.each([
    ['檢查中', { status: 'checking' } as CheckState, CERTIFICATE_TEXT.checkPending],
    ['沒有檢查結果', undefined, CERTIFICATE_TEXT.checkPending],
    ['有原因', BLOCKED, CERTIFICATE_TEXT.checkBlocked],
    ['檢查失敗', { status: 'error', message: '連線失敗' } as CheckState, CERTIFICATE_TEXT.checkFailed],
  ])('%s：送簽停用，寫原因', (_name, check, reason) => {
    expect(find({ certificate: generated, check }, 'send')).toMatchObject({ enabled: false, disabledReason: reason });
  });

  it('內容與產出時不一致：送簽停用，即使檢查通過', () => {
    const view_ = view({ certificate: certificate({ contentIntact: false }), check: OK });
    expect(view_.notIntact).toBe(true);
    expect(view_.actions.find((a) => a.id === 'send')).toMatchObject({ enabled: false, disabledReason: CERTIFICATE_TEXT.intactBlocked });
  });

  it('預覽與放棄不看檢查結果；放棄在案件進入下一個狀態後仍能按', () => {
    const settled = view({ certificate: generated, caseState: 'settling', check: BLOCKED });
    expect(settled.actions.find((a) => a.id === 'preview')?.enabled).toBe(true);
    expect(settled.actions.find((a) => a.id === 'discard')?.enabled).toBe(true);
    expect(settled.actions.find((a) => a.id === 'send')).toMatchObject({ enabled: false, disabledReason: CERTIFICATE_TEXT.caseStateBlocked });
  });

  it('不能寫入：沒有按鈕，仍顯示狀態與產出時間', () => {
    const readOnly = view({ certificate: generated, canWrite: false });
    expect(readOnly.actions).toEqual([]);
    expect(readOnly.state).toBe('generated');
    expect(readOnly.time).toEqual({ label: CERTIFICATE_TEXT.generatedAt, at: generated.createdAt });
  });
});

describe('簽署中（signing）：撤回', () => {
  const signing = certificate({ state: 'signing', sentAt: '2026-11-29T02:00:00.000Z' });
  it('一直有撤回的按鈕，案件狀態不影響', () => {
    for (const caseState of ['active', 'move_out', 'settling', 'closed']) {
      expect(find({ certificate: signing, caseState }, 'withdraw')).toMatchObject({ label: CERTIFICATE_TEXT.withdraw, enabled: true });
    }
    expect(ids({ certificate: signing })).toEqual(['withdraw']);
  });

  it('只顯示狀態與送簽時間，不寫輪到誰', () => {
    const model = view({ certificate: signing });
    expect(model.time).toEqual({ label: CERTIFICATE_TEXT.sentAt, at: '2026-11-29T02:00:00.000Z' });
    expect(model.description).toBe(CERTIFICATE_TEXT.signingDetail);
    expect(model.description).not.toContain('輪到');
  });

  it('不能寫入：沒有撤回', () => {
    expect(ids({ certificate: signing, canWrite: false })).toEqual([]);
  });
});

describe('已完成（completed）：下載已簽 PDF', () => {
  const completed = certificate({ state: 'completed', completedAt: '2026-11-30T02:00:00.000Z' });
  it('案件進入結算中或結案之後仍然有下載；不能寫入的使用者也有', () => {
    for (const caseState of ['move_out', 'settling', 'closed']) {
      expect(find({ certificate: completed, caseState }, 'download')).toMatchObject({ label: CERTIFICATE_TEXT.download, enabled: true });
    }
    expect(ids({ certificate: completed, canWrite: false })).toEqual(['download']);
    expect(view({ certificate: completed }).time).toEqual({ label: CERTIFICATE_TEXT.completedAt, at: completed.completedAt });
  });

  it('內容與產出時不一致：下載停用', () => {
    expect(find({ certificate: certificate({ state: 'completed', contentIntact: false }) }, 'download')).toMatchObject({ enabled: false, disabledReason: CERTIFICATE_TEXT.intactBlocked });
  });
});

describe('已完成但讀的人不是這一份的簽署人（#1783）', () => {
  it('看得到狀態與完成時間，沒有下載', () => {
    const model = view({ certificate: certificate({ state: 'completed', completedAt: '2026-11-30T02:00:00.000Z', canDownload: false }), canWrite: false });
    expect(model.state).toBe('completed');
    expect(model.time?.at).toBe('2026-11-30T02:00:00.000Z');
    expect(model.actions).toEqual([]);
  });
});

describe('已失效（lapsed）：失效原因與重新產出', () => {
  it.each([
    ['declined', CERTIFICATE_LAPSE_REASON_TEXT.declined],
    ['voided', CERTIFICATE_LAPSE_REASON_TEXT.voided],
    ['discarded', CERTIFICATE_LAPSE_REASON_TEXT.discarded],
  ] as const)('原因 %s：寫出原因', (reason, text) => {
    const model = view({ certificate: certificate({ state: 'lapsed', lapseReason: reason, lapsedAt: '2026-11-29T05:00:00.000Z' }) });
    expect(model.lapseText).toBe(text);
    expect(model.time).toEqual({ label: CERTIFICATE_TEXT.lapsedAt, at: '2026-11-29T05:00:00.000Z' });
    expect(model.actions).toEqual([{ id: 'regenerate', label: CERTIFICATE_TEXT.regenerate, enabled: true, disabledReason: null }]);
  });

  it('案件已不在生效中或退租中：重新產出停用；不能寫入：沒有按鈕', () => {
    const lapsed = certificate({ state: 'lapsed', lapseReason: 'voided' });
    expect(find({ certificate: lapsed, caseState: 'settling' }, 'regenerate')).toMatchObject({ enabled: false, disabledReason: CERTIFICATE_TEXT.caseStateBlocked });
    expect(ids({ certificate: lapsed, canWrite: false })).toEqual([]);
  });
});

describe('其他純函式', () => {
  it('區塊的顯示條件：點交紀錄已確認而且案件有點交證明，其他都不顯示', () => {
    expect(showsCertificateSection('confirmed', true)).toBe(true);
    expect(showsCertificateSection('confirmed', false)).toBe(false);
    for (const state of ['draft', 'pending_lessee_confirmation', 'deemed_completed']) expect(showsCertificateSection(state, true)).toBe(false);
  });

  it('畫面顯示最新的一列證明；沒有證明是 null', () => {
    const newer = certificate({ id: 'NEW', state: 'generated' });
    const older = certificate({ id: 'OLD', state: 'lapsed' });
    expect(currentCertificateOf([newer, older])).toBe(newer);
    expect(currentCertificateOf([])).toBeNull();
  });

  describe('檢查的回應轉畫面狀態', () => {
    const data = (extra: Partial<CertificateCheckResult>): CertificateApiResult<CertificateCheckResult> => ({
      ok: true,
      data: { ok: true, sendable: true, reasons: [], notices: [], signers: [], ...extra },
    });
    it('通過、有原因、伺服器回原因清單、其他錯誤', () => {
      expect(checkStateOf(data({})).status).toBe('ok');
      expect(checkStateOf(data({ ok: false, reasons: BLOCKED.status === 'blocked' ? BLOCKED.reasons : [] }))).toEqual(BLOCKED);
      expect(checkStateOf({ ok: false, status: 400, code: null, message: 'x', reasons: [{ code: 'a', message: 'b' }] })).toEqual({ status: 'blocked', reasons: [{ code: 'a', message: 'b' }] });
      expect(checkStateOf({ ok: false, status: 409, code: 'wrong_state', message: '狀態已改變', reasons: [] })).toEqual({ status: 'error', message: '狀態已改變' });
    });
  });
});

describe('用字：尚未送簽用「放棄」，不用「撤回」也不用「作廢」（GLOSSARY，MIL-138 留下的修正）', () => {
  it('按鈕、確認視窗、成功訊息與失效原因都寫「放棄」', () => {
    expect(CERTIFICATE_TEXT.discard).toBe('放棄這份證明');
    expect(CERTIFICATE_TEXT.discardConfirmTitle).toBe('放棄點交證明');
    expect(CERTIFICATE_TEXT.discardConfirmBody).toContain('放棄後');
    expect(CERTIFICATE_TEXT.discardConfirmOk).toBe('放棄');
    expect(CERTIFICATE_TEXT.discardDone).toBe('已放棄點交證明');
    expect(CERTIFICATE_LAPSE_REASON_TEXT.discarded).toBe('送簽前已放棄');
  });

  it('證明的文字常數沒有「作廢」，簽署中的「撤回」不變', () => {
    expect(JSON.stringify(CERTIFICATE_TEXT)).not.toContain('作廢');
    expect(JSON.stringify(CERTIFICATE_LAPSE_REASON_TEXT)).not.toContain('作廢');
    expect(CERTIFICATE_TEXT.withdraw).toBe('撤回');
    expect(CERTIFICATE_LAPSE_REASON_TEXT.voided).toBe('簽署已撤回');
  });

  it('已產出的證明：按鈕標籤是「放棄這份證明」', () => {
    expect(find({ certificate: certificate({ state: 'generated' }) }, 'discard')?.label).toBe('放棄這份證明');
  });
});
