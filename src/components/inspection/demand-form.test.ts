// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { deemState, awaitsCertificate, deltaText, isCancelBlocked } from './move-out-view';
import { demandAriaProps, emptyDemandForm, firstDemandError, hasDemandErrors, toDemandBody, todayInTaipei, validateDemand, type DemandForm } from './demand-form';
import type { InspectionView } from '@/lib/inspection-records/types';

// 記催告表單的檢查與退租點交畫面的判斷（MIL-136 畫面段）。純函式。

const TODAY = '2026-11-29';

const valid = (extra: Partial<DemandForm> = {}): DemandForm => ({ noticedOn: '2026-11-28', deadlineOn: '2026-12-10', method: 'email', content: '請會同點交', ...extra });

describe('todayInTaipei', () => {
  it('用台北時間：UTC 的 16:30 已經是台北的隔天', () => {
    expect(todayInTaipei(new Date('2026-11-28T16:30:00.000Z'))).toBe('2026-11-29');
    expect(todayInTaipei(new Date('2026-11-28T15:59:00.000Z'))).toBe('2026-11-28');
  });
});

describe('emptyDemandForm', () => {
  it('催告日預設今天，所定期限、送達方式、內容沒有預設值', () => {
    expect(emptyDemandForm(TODAY)).toEqual({ noticedOn: TODAY, deadlineOn: '', method: '', content: '' });
  });
});

describe('validateDemand', () => {
  it('填對的表單沒有錯誤', () => {
    expect(hasDemandErrors(validateDemand(valid(), TODAY))).toBe(false);
  });

  it('預設的空表單：所定期限、送達方式、內容都要填', () => {
    const errors = validateDemand(emptyDemandForm(TODAY), TODAY);
    expect(errors.noticedOn).toBeUndefined();
    expect(errors.deadlineOn).toBe('請填所定期限。');
    expect(errors.method).toBe('請選擇送達方式。');
    expect(errors.content).toBe('請填催告內容。');
    expect(firstDemandError(errors)).toBe('deadlineOn');
  });

  it('催告日不得晚於今天，今天可以', () => {
    expect(validateDemand(valid({ noticedOn: '2026-11-30' }), TODAY).noticedOn).toBe('催告日不得晚於今天。');
    expect(validateDemand(valid({ noticedOn: TODAY }), TODAY).noticedOn).toBeUndefined();
  });

  it('所定期限必須在今天之後：今天與過去都不行，明天可以', () => {
    expect(validateDemand(valid({ deadlineOn: TODAY }), TODAY).deadlineOn).toBe('所定期限必須在今天之後。');
    expect(validateDemand(valid({ deadlineOn: '2026-11-01' }), TODAY).deadlineOn).toBe('所定期限必須在今天之後。');
    expect(validateDemand(valid({ deadlineOn: '2026-11-30' }), TODAY).deadlineOn).toBeUndefined();
  });

  it('不是日期的字串被擋下', () => {
    expect(validateDemand(valid({ deadlineOn: '2026-02-30' }), TODAY).deadlineOn).toBe('請填所定期限。');
    expect(validateDemand(valid({ noticedOn: 'abc' }), TODAY).noticedOn).toBe('請填催告日。');
  });

  it('內容只有空白視為沒填，超過 2000 字被擋下，剛好 2000 字可以', () => {
    expect(validateDemand(valid({ content: '   ' }), TODAY).content).toBe('請填催告內容。');
    expect(validateDemand(valid({ content: '字'.repeat(2001) }), TODAY).content).toBe('催告內容最長 2000 字。');
    expect(validateDemand(valid({ content: '字'.repeat(2000) }), TODAY).content).toBeUndefined();
  });

  it('不認得的送達方式被擋下', () => {
    expect(validateDemand(valid({ method: 'fax' as never }), TODAY).method).toBe('請選擇送達方式。');
  });

  it('畫面不判斷期限是否相當：很短與很長的期限都只看是否在今天之後', () => {
    expect(hasDemandErrors(validateDemand(valid({ deadlineOn: '2026-11-30' }), TODAY))).toBe(false);
    expect(hasDemandErrors(validateDemand(valid({ deadlineOn: '2030-01-01' }), TODAY))).toBe(false);
  });
});

describe('toDemandBody', () => {
  it('內容去掉前後空白，欄位照原樣', () => {
    expect(toDemandBody(valid({ content: '  請會同點交  ' }))).toEqual({ noticedOn: '2026-11-28', deadlineOn: '2026-12-10', method: 'email', content: '請會同點交' });
  });
});

describe('awaitsCertificate', () => {
  it('代管租賃、包租、轉租要等點交證明，自管租賃不用', () => {
    expect(awaitsCertificate('lease', 'managed')).toBe(true);
    expect(awaitsCertificate('master_lease', null)).toBe(true);
    expect(awaitsCertificate('sublease', null)).toBe(true);
    expect(awaitsCertificate('lease', 'self_managed')).toBe(false);
  });

  it('資料不一致時不猜：租賃案件沒有業務類型回 false', () => {
    expect(awaitsCertificate('lease', null)).toBe(false);
    expect(awaitsCertificate('unknown', null)).toBe(false);
  });
});

describe('deemState', () => {
  const demand = (extra: Partial<InspectionView['demand']>): InspectionView['demand'] => ({ notices: [], latestDeadlineOn: null, deadlinePassed: false, canDeemCompleted: false, ...extra });
  const notice = { id: 'N1', recordId: 'R', noticedOn: '2026-11-20', deadlineOn: '2026-12-05', method: 'email', content: 'x', recordedByName: 'a', createdAt: '2026-11-20T00:00:00.000Z' } as const;

  it('以 canDeemCompleted 為準', () => {
    expect(deemState(demand({ notices: [notice], latestDeadlineOn: '2026-12-05', deadlinePassed: true, canDeemCompleted: true }))).toEqual({ enabled: true, reason: null });
  });

  it('沒有催告：說明還沒有催告', () => {
    expect(deemState(demand({}))).toEqual({ enabled: false, reason: '還沒有催告，不能標記視為完成。' });
  });

  it('期限還沒屆至：原因帶日期', () => {
    expect(deemState(demand({ notices: [notice], latestDeadlineOn: '2026-12-05' })).reason).toBe('催告的所定期限（2026-12-05）還沒屆至，期限過了之後才能標記。');
  });

  it('期限已屆至但伺服器仍說不能：用通用說明，不自己猜原因', () => {
    expect(deemState(demand({ notices: [notice], latestDeadlineOn: '2026-12-05', deadlinePassed: true })).reason).toBe('現在不能標記視為完成。');
  });
});

describe('isCancelBlocked 與 deltaText', () => {
  const rec = (state: InspectionView['record']['state']) => ({ record: { state } }) as InspectionView;
  it('沒有退租點交與草稿能取消，送出之後不能', () => {
    expect(isCancelBlocked(undefined)).toBe(false);
    expect(isCancelBlocked(rec('draft'))).toBe(false);
    expect(isCancelBlocked(rec('pending_lessee_confirmation'))).toBe(false);
    expect(isCancelBlocked(rec('confirmed'))).toBe(true);
    expect(isCancelBlocked(rec('deemed_completed'))).toBe(true);
  });

  it('差值帶正負號', () => {
    expect(deltaText(234.5)).toBe('+234.5 度');
    expect(deltaText(-3)).toBe('-3 度');
    expect(deltaText(0)).toBe('0 度');
  });
});

describe('demandAriaProps', () => {
  it('有錯誤時 aria-invalid 為 true，aria-describedby 引用錯誤文字', () => {
    expect(demandAriaProps('f-method', '請選擇送達方式', false)).toEqual({ 'aria-invalid': true, 'aria-describedby': 'f-method-error' });
  });
  it('有錯誤與提示時，兩個 id 都引用，錯誤在前', () => {
    expect(demandAriaProps('f-x', '錯', true)).toEqual({ 'aria-invalid': true, 'aria-describedby': 'f-x-error f-x-hint' });
  });
  it('沒有錯誤時不引用錯誤文字，也沒有 aria-invalid', () => {
    expect(demandAriaProps('f-x', undefined, false)).toEqual({ 'aria-invalid': undefined, 'aria-describedby': undefined });
    expect(demandAriaProps('f-x', undefined, true)['aria-describedby']).toBe('f-x-hint');
  });
});
