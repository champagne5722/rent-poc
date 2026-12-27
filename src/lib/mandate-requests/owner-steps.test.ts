import { describe, expect, it } from 'vitest';
import { OWNER_REQUEST_STEPS, type OwnerMandateRequest, type OwnerRequestStep, type PropertyGroup, type UnitOptionState } from '@/lib/types';
import {
  canPickUnit,
  linkExpiredText,
  ownerEffectiveStep,
  ownerPendingNextStep,
  ownerRequestReminders,
  ownerRequestScreen,
  ownerSteps,
  ownerSubmitState,
  propertyIdOfUnit,
  REVIEW_TARGET_TEXT,
  showsOwnerSteps,
  showsTranscriptStep,
  SUBMIT_PICK_UNIT_HINT,
  submitBlockedText,
  unitChoices,
} from './owner-steps';
import { PRINCIPAL_NOTICE_REQUIRED_MESSAGE } from './messages';
import type { SubmitNoticePhase } from './principal-notice';

// 物件成立才能送出申請的畫面判斷（MIL-224 畫面段）。純函式，沒有 I/O。

const ownerRequest = (extra: Partial<OwnerMandateRequest> = {}): OwnerMandateRequest => ({
  id: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
  kind: 'management',
  kind_label: '委託管理申請',
  status: 'pending_owner',
  created_at: '2026-11-10T02:00:00.000Z',
  deadline: null,
  submitted_at: null,
  withdrawn_at: null,
  accepted_at: null,
  closed_at: null,
  closed_by: null,
  practice: { name: '北辰租賃', tax_id: '24680135', verified_kinds: ['management'] },
  draft: { name: '大安區兩房', address: '台北市大安區和平東路二段 100 號' },
  has_transcript: false,
  confirmed_unit_id: null,
  unit_ids: [],
  consent_notice: null,
  progress: 'not_confirmed',
  principal_notice: { recorded: false, is_submitter: null },
  ...extra,
});

const unit = (id: string, propertyId = `P-${id}`) =>
  ({
    id: propertyId,
    rental_unit_id: id,
    name: `物件 ${id}`,
    archived_at: null,
    unit: { suffix: '0000', label: null, floor: null, unit_type: 'whole', status: 'active', display_code: 'F18-7K3QZP' },
  }) as unknown as PropertyGroup['units'][number];

const groups = [{ id: 'G1', address: '台北市大安區和平東路二段 100 號', units: [unit('U1'), unit('U2'), unit('U3'), unit('U4')] }] as unknown as PropertyGroup[];

describe('三個步驟與目前的位置', () => {
  const expected: Record<OwnerRequestStep, { states: string[] }> = {
    not_confirmed: { states: ['process', 'wait', 'wait'] },
    confirmed_awaiting_transcript: { states: ['process', 'wait', 'wait'] },
    under_review: { states: ['finish', 'process', 'wait'] },
    not_passed: { states: ['finish', 'error', 'wait'] },
    ready_to_submit: { states: ['finish', 'finish', 'process'] },
    submitted: { states: ['finish', 'finish', 'finish'] },
  };

  it.each(OWNER_REQUEST_STEPS)('%s：三步的狀態依資料段的 progress', (progress) => {
    const view = ownerSteps(ownerRequest({ progress }), null);
    expect(view?.step).toBe(progress);
    expect(view?.items.map((item) => item.title)).toEqual(['登錄物件並交謄本', '平台核對', '送出申請']);
    expect(view?.items.map((item) => item.state)).toEqual(expected[progress].states);
  });

  it('連結已失效（progress 是 null）時沒有步驟', () => {
    expect(ownerSteps(ownerRequest({ progress: null }), null)).toBeNull();
  });

  it('核對中寫出目標時間是 1 個工作日', () => {
    const view = ownerSteps(ownerRequest({ progress: 'under_review' }), null);
    expect(view?.items[1].note).toContain(REVIEW_TARGET_TEXT);
    expect(REVIEW_TARGET_TEXT).toContain('1 個工作日');
  });

  it('未通過寫出固定的下一步，不寫任何原因', () => {
    const view = ownerSteps(ownerRequest({ progress: 'not_passed' }), null);
    expect(view?.items[1].note).toBe('核對沒通過。請修正後重新送出謄本。');
  });

  it('核對中、被個案擋住與未成立的步驟文字相同（ADR-0028 決議 1）', () => {
    const a = ownerSteps(ownerRequest({ progress: 'under_review' }), { U1: 'in_review' });
    const b = ownerSteps(ownerRequest({ progress: 'under_review' }), { U1: 'in_review', U2: 'in_review' });
    expect(a).toEqual(b);
  });
});

describe('沒有代填資料的申請', () => {
  const noDraft = (progress: OwnerRequestStep | null = 'not_confirmed') => ownerRequest({ draft: null, progress });
  const states = (value: Record<string, UnitOptionState>) => value;

  it('選單有能送出的租賃單位時，位置是送出申請', () => {
    expect(ownerEffectiveStep(noDraft(), states({ U1: 'submittable', U2: 'in_review' }))).toBe('ready_to_submit');
  });

  it('沒有能送出的，取最接近送出的一步', () => {
    expect(ownerEffectiveStep(noDraft(), states({ U1: 'in_review', U2: 'not_passed' }))).toBe('under_review');
    expect(ownerEffectiveStep(noDraft(), states({ U1: 'not_passed', U2: 'no_transcript' }))).toBe('not_passed');
    expect(ownerEffectiveStep(noDraft(), states({ U1: 'no_transcript' }))).toBe('confirmed_awaiting_transcript');
    expect(ownerEffectiveStep(noDraft(), states({}))).toBe('not_confirmed');
  });

  it('選單還沒載入時維持資料段的值', () => {
    expect(ownerEffectiveStep(noDraft(), null)).toBe('not_confirmed');
  });

  it('有代填資料時永遠用資料段的值，不看選單', () => {
    expect(ownerEffectiveStep(ownerRequest({ progress: 'not_confirmed' }), states({ U1: 'submittable' }))).toBe('not_confirmed');
  });

  it('連結失效時是 null，不看選單', () => {
    expect(ownerEffectiveStep(noDraft(null), states({ U1: 'submittable' }))).toBeNull();
  });
});

describe('送出申請的說明與下一步', () => {
  it('核對中停用，說明要等核對通過並寫出目標時間', () => {
    expect(submitBlockedText('under_review')).toBe(`平台核對通過後，才能送出申請。${REVIEW_TARGET_TEXT}。`);
  });

  it('能送出與已送出時沒有說明', () => {
    expect(submitBlockedText('ready_to_submit')).toBeNull();
    expect(submitBlockedText('submitted')).toBeNull();
    expect(submitBlockedText(null)).toBeNull();
  });

  it('其餘每一步都有說明', () => {
    for (const step of ['not_confirmed', 'confirmed_awaiting_transcript', 'not_passed'] as const) {
      expect(submitBlockedText(step)).toContain('才能送出申請');
    }
  });

  it('待屋主確認的下一步依步驟，每一步都有標題與負責人', () => {
    for (const step of [...OWNER_REQUEST_STEPS, null]) {
      const next = ownerPendingNextStep(step);
      expect(next.headline.length).toBeGreaterThan(0);
      expect(next.owner.length).toBeGreaterThan(0);
    }
    expect(ownerPendingNextStep('under_review').owner).toBe('平台');
    expect(ownerPendingNextStep('ready_to_submit').headline).toBe('選租賃單位並送出申請');
  });
});

describe('選單的每個租賃單位', () => {
  const states: Record<string, UnitOptionState> = { U1: 'submittable', U2: 'in_review', U3: 'not_passed', U4: 'no_transcript' };

  it('只有 submittable 能選，其餘各有一句說明', () => {
    const choices = unitChoices(groups, states);
    expect(choices.map((c) => [c.unitId, canPickUnit(c)])).toEqual([
      ['U1', true],
      ['U2', false],
      ['U3', false],
      ['U4', false],
    ]);
    expect(choices[0].reason).toBeNull();
    expect(choices[1].reason).toBe(`平台核對中，通過後才能選。${REVIEW_TARGET_TEXT}。`);
    expect(choices[2].reason).toBe('核對沒通過。請修正後重新送出謄本。');
    expect(choices[3].reason).toBe('還沒交謄本。請先上傳謄本。');
  });

  it('只有沒通過與沒交謄本需要屋主動手，核對中只能等', () => {
    const choices = unitChoices(groups, states);
    expect(choices.map((c) => c.needsAction)).toEqual([false, false, true, true]);
  });

  it('帶物件列 ID，登錄申請頁的網址用它', () => {
    expect(unitChoices(groups, states)[2].propertyId).toBe('P-U3');
  });

  it('選單沒有狀態的租賃單位當作不能選', () => {
    const [choice] = unitChoices(groups, {});
    expect(choice.state).toBeNull();
    expect(canPickUnit(choice)).toBe(false);
  });

  it('用租賃單位 ID 找物件列 ID', () => {
    expect(propertyIdOfUnit(groups, 'U2')).toBe('P-U2');
    expect(propertyIdOfUnit(groups, 'NOPE')).toBeNull();
    expect(propertyIdOfUnit(groups, null)).toBeNull();
  });
});

describe('連結已過期的說明', () => {
  it('屋主有物件或登錄申請時，說明它們都還在並請業者給新連結', () => {
    const text = linkExpiredText(true);
    expect(text.title).toBe('申請連結已過期');
    expect(text.description).toBe('你登錄的物件與登錄申請都還在。請向業者再要一個新的連結。');
  });

  it('什麼都沒登錄時，不說它們還在', () => {
    expect(linkExpiredText(false).description).toBe('請向業者再要一個新的連結。');
  });
});

describe('工作台的申請提示', () => {
  it('物件已成立而且能送出：提示文字是「物件已成立，能送出申請了」', () => {
    const [reminder] = ownerRequestReminders([ownerRequest({ progress: 'ready_to_submit' })]);
    expect(reminder).toMatchObject({ requestId: '01HZZZZZZZZZZZZZZZZZZZZZZZ', ready: true, headline: '物件已成立，能送出申請了' });
  });

  it('還沒成立：提示申請還沒送出，並寫出為什麼不能送', () => {
    const [reminder] = ownerRequestReminders([ownerRequest({ progress: 'under_review' })]);
    expect(reminder.ready).toBe(false);
    expect(reminder.headline).toBe('「北辰租賃」的委託管理申請還沒送出');
    expect(reminder.detail).toBe(`平台核對通過後，才能送出申請。${REVIEW_TARGET_TEXT}。`);
  });

  it('只提示待屋主確認的申請，已送出、已收回與已失效的不提示', () => {
    const statuses = ['pending_practice', 'accepted', 'declined', 'withdrawn', 'ended', 'completed', 'expired'] as const;
    expect(ownerRequestReminders(statuses.map((status) => ownerRequest({ status, progress: null })))).toEqual([]);
  });

  it('一份提示一個連結目標，順序照輸入', () => {
    const list = ownerRequestReminders([ownerRequest({ id: 'A1' }), ownerRequest({ id: 'B2', progress: 'ready_to_submit' })]);
    expect(list.map((r) => r.requestId)).toEqual(['A1', 'B2']);
  });
});

describe('送出申請的按鈕與告知', () => {
  const state = (extra: Partial<Parameters<typeof ownerSubmitState>[0]> = {}) => ownerSubmitState({ step: 'ready_to_submit', pickedCount: 1, noticePhase: 'agreed', ...extra });

  it('選了租賃單位而且同意告知：能送出，沒有說明', () => {
    expect(state()).toEqual({ showNotice: true, disabled: false, hint: null });
  });

  it('沒選租賃單位：不能送出，已同意告知也一樣，說明是要先選租賃單位（#1699）', () => {
    expect(SUBMIT_PICK_UNIT_HINT).toBe('請先選擇至少一個租賃單位，才能送出申請。');
    expect(state({ pickedCount: 0 })).toEqual({ showNotice: true, disabled: true, hint: SUBMIT_PICK_UNIT_HINT });
  });

  it('租賃單位清單還在載入：不寫沒選的原因，仍然停用；載入後才寫', () => {
    expect(state({ pickedCount: 0, optionsLoading: true })).toEqual({ showNotice: true, disabled: true, hint: null });
    expect(state({ pickedCount: 0, optionsLoading: false })).toEqual({ showNotice: true, disabled: true, hint: SUBMIT_PICK_UNIT_HINT });
  });

  it('到了送出那一步，沒選也沒同意：說明是告知的階段', () => {
    expect(state({ pickedCount: 0, noticePhase: 'ask' })).toEqual({ showNotice: true, disabled: true, hint: PRINCIPAL_NOTICE_REQUIRED_MESSAGE });
  });

  it('選了但還沒同意告知：不能送出，說明是告知的階段', () => {
    expect(state({ noticePhase: 'ask' })).toEqual({ showNotice: true, disabled: true, hint: PRINCIPAL_NOTICE_REQUIRED_MESSAGE });
    expect(state({ noticePhase: 'objected' })).toEqual({ showNotice: true, disabled: true, hint: '你不同意時，本平台不會送出你的申請。要送出時，請改按「同意」。' });
    for (const noticePhase of ['viewer', 'loading', 'failed'] as const) expect(state({ noticePhase }).disabled, noticePhase).toBe(true);
  });

  it('還沒到送出那一步、也沒選：不顯示告知，說明是這一步為什麼不能送', () => {
    expect(state({ step: 'under_review', pickedCount: 0, noticePhase: 'ask' })).toEqual({
      showNotice: false,
      disabled: true,
      hint: '平台核對通過後，才能送出申請。核對的目標時間是 1 個工作日。',
    });
  });

  it('已選能送出的租賃單位時，步驟不在送出那一步也要顯示告知並同意', () => {
    expect(state({ step: 'under_review', noticePhase: 'ask' })).toEqual({ showNotice: true, disabled: true, hint: PRINCIPAL_NOTICE_REQUIRED_MESSAGE });
    expect(state({ step: 'under_review' })).toEqual({ showNotice: true, disabled: false, hint: null });
  });
});

describe('送出申請的所有組合：步驟 7 種 × 告知 6 種 × 已選 0 或 1 個，共 84 組（#1699）', () => {
  // 期望的文字照抄在這裡，不呼叫被測的函式：既有的停用原因一個字都不能變
  const STEP_TEXT: Record<OwnerRequestStep, string | null> = {
    not_confirmed: '請先確認資料並上傳謄本。平台核對通過後，才能送出申請。',
    confirmed_awaiting_transcript: '請先上傳謄本。平台核對通過後，才能送出申請。',
    under_review: '平台核對通過後，才能送出申請。核對的目標時間是 1 個工作日。',
    not_passed: '核對沒通過。請修正後重新送出謄本。核對通過後，才能送出申請。',
    ready_to_submit: null,
    submitted: null,
  };
  const NOTICE_TEXT: Record<SubmitNoticePhase, string | null> = {
    viewer: '你的身分只能查看，不能對這份告知表態。請由組織的管理員或成員閱讀並同意後再送出。',
    loading: '載入告知中',
    failed: '讀不到告知。請重新整理頁面後再試。',
    ask: '送出申請前，請先閱讀並同意「申請送出者資料告知」',
    agreed: null,
    objected: '你不同意時，本平台不會送出你的申請。要送出時，請改按「同意」。',
  };
  const steps = [...OWNER_REQUEST_STEPS, null];
  const phases = Object.keys(NOTICE_TEXT) as SubmitNoticePhase[];
  const rows = steps.flatMap((step) => phases.flatMap((noticePhase) => [0, 1].map((pickedCount) => ({ step, noticePhase, pickedCount }))));

  it('組合齊全：84 組，沒有重複', () => {
    expect(steps).toHaveLength(7);
    expect(phases).toHaveLength(6);
    expect(new Set(rows.map((row) => JSON.stringify(row))).size).toBe(84);
  });

  it.each(rows)('步驟 $step、告知 $noticePhase、已選 $pickedCount 個', ({ step, noticePhase, pickedCount }) => {
    const showNotice = step === 'ready_to_submit' || pickedCount > 0;
    const disabled = pickedCount === 0 || noticePhase !== 'agreed';
    const stepText = pickedCount === 0 && step !== null ? STEP_TEXT[step] : null;
    const existing = stepText ?? (showNotice ? NOTICE_TEXT[noticePhase] : null);
    const missingPick = step === 'ready_to_submit' && noticePhase === 'agreed' && pickedCount === 0;
    const loaded = { showNotice, disabled, hint: missingPick ? '請先選擇至少一個租賃單位，才能送出申請。' : existing };
    expect(ownerSubmitState({ step, noticePhase, pickedCount })).toEqual(loaded);
    expect(ownerSubmitState({ step, noticePhase, pickedCount, optionsLoading: false })).toEqual(loaded);
    // 清單載入中只影響新的原因，其他文字與停用都不變
    expect(ownerSubmitState({ step, noticePhase, pickedCount, optionsLoading: true })).toEqual({ showNotice, disabled, hint: existing });
  });
});

describe('申請頁顯示哪一種畫面', () => {
  it('待屋主確認是填寫，連結失效是過期說明，其餘是申請內容', () => {
    expect(ownerRequestScreen('pending_owner')).toBe('fill');
    expect(ownerRequestScreen('expired')).toBe('expired');
    for (const status of ['pending_practice', 'accepted', 'declined', 'withdrawn', 'ended', 'completed'] as const) expect(ownerRequestScreen(status), status).toBe('submitted');
  });

  it('步驟條只在填寫中與等業者接受時顯示', () => {
    expect(showsOwnerSteps('pending_owner')).toBe(true);
    expect(showsOwnerSteps('pending_practice')).toBe(true);
    for (const status of ['expired', 'accepted', 'declined', 'withdrawn', 'ended', 'completed'] as const) expect(showsOwnerSteps(status), status).toBe(false);
  });

  it('上傳謄本：資料已確認、核對中與沒通過時顯示，找得到物件才顯示', () => {
    const shows = (step: OwnerRequestStep | null, propertyId: string | null = 'P1', status: OwnerMandateRequest['status'] = 'pending_owner') => showsTranscriptStep({ status, step, propertyId });
    for (const step of ['confirmed_awaiting_transcript', 'under_review', 'not_passed'] as const) expect(shows(step), step).toBe(true);
    for (const step of ['not_confirmed', 'ready_to_submit', 'submitted', null] as const) expect(shows(step), String(step)).toBe(false);
    expect(shows('under_review', null)).toBe(false);
    expect(shows('under_review', 'P1', 'pending_practice')).toBe(false);
  });
});
