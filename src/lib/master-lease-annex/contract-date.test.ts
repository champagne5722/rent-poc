import { describe, expect, it } from 'vitest';
import {
  CONTRACT_DATE_RULE_SINCE_VERSION,
  ELECTRONIC_CONTRACT_DAY,
  contractDateLine,
  contractDatePrintOf,
  contractDayText,
  confirmationLetterSigningDateLine,
  conditionAnnexSigningLine,
  requiresContractDate,
} from './contract-date';

// 包租契約書與三份附件的簽約日（#1315）。範本 v5 起：線上簽署以租賃雙方完成電子簽署之日為簽約日，紙本簽署印業者填的立約日。

const v = (templateVersion: number, contractDate?: string) => ({ templateId: 'master-lease-agreement', templateVersion, contractDate });

describe('哪一版套用新規則', () => {
  it('v5 起套用；v4 以下回 null，維持舊寫法', () => {
    expect(CONTRACT_DATE_RULE_SINCE_VERSION).toBe(5);
    expect(contractDatePrintOf(v(4, '2026-12-20'), 'online')).toBeNull();
    expect(contractDatePrintOf(v(4, '2026-12-20'), 'paper')).toBeNull();
  });

  it('v5 線上：以電子簽署完成日為準，不帶業者填的日期', () => {
    expect(contractDatePrintOf(v(5, '2026-12-20'), 'online')).toEqual({ kind: 'electronic' });
  });

  it('v5 還沒選簽署方式：寫法還沒定（畫面用；PDF 預覽由呼叫端傳線上）', () => {
    expect(contractDatePrintOf(v(5, '2026-12-20'), null)).toEqual({ kind: 'undecided' });
    expect(contractDatePrintOf(v(5, '2026-12-20'), undefined)).toEqual({ kind: 'undecided' });
    expect(contractDayText({ kind: 'undecided' })).toBe('（簽約日的寫法，選好簽署方式後才會顯示）');
    expect(confirmationLetterSigningDateLine({ kind: 'undecided' })).toBe('簽章日期的寫法，選好簽署方式後才會顯示。');
  });

  it('v5 紙本：印業者填的立約日；沒填是 null', () => {
    expect(contractDatePrintOf(v(5, '2026-12-20'), 'paper')).toEqual({ kind: 'date', date: '2026-12-20' });
    expect(contractDatePrintOf(v(5, ''), 'paper')).toEqual({ kind: 'date', date: null });
  });
});

describe('立約日要不要填', () => {
  it('v4 照舊一律要填', () => {
    expect(requiresContractDate(v(4), 'online')).toBe(true);
    expect(requiresContractDate(v(4), 'paper')).toBe(true);
    expect(requiresContractDate(v(4), null)).toBe(true);
  });

  it('v5 只有紙本要填；線上與還沒選簽署方式都不要求', () => {
    expect(requiresContractDate(v(5), 'paper')).toBe(true);
    expect(requiresContractDate(v(5), 'online')).toBe(false);
    expect(requiresContractDate(v(5), null)).toBe(false);
    expect(requiresContractDate(v(5), undefined)).toBe(false);
  });
});

describe('印出的文字', () => {
  const electronic = { kind: 'electronic' } as const;
  const paper = { kind: 'date', date: '2026-12-20' } as const;
  const blankPaper = { kind: 'date', date: null } as const;

  it('本文的日期：線上寫電子簽署完成之日，紙本寫民國日期', () => {
    expect(ELECTRONIC_CONTRACT_DAY).toBe('租賃雙方完成電子簽署之日');
    expect(contractDayText(electronic)).toBe('租賃雙方完成電子簽署之日');
    expect(contractDayText(paper)).toBe('民國115年12月20日');
    expect(contractDayText(blankPaper)).toBe('民國＿年＿月＿日');
  });

  it('契約書簽署欄', () => {
    expect(contractDateLine(electronic)).toBe('中華民國　簽約日以租賃雙方完成電子簽署之日為準');
    expect(contractDateLine(paper)).toBe('中華民國115年12月20日');
  });

  it('附件一簽署欄：紙本印同一天，不另填', () => {
    expect(conditionAnnexSigningLine(electronic)).toBe('簽章日期：以租賃雙方完成電子簽署之日（簽約日）為準');
    expect(conditionAnnexSigningLine(paper)).toBe('簽章日期：115年12月20日');
  });

  it('附件二、附件三簽署欄：紙本印同一天', () => {
    expect(confirmationLetterSigningDateLine(electronic)).toBe('中華民國　簽署日期以租賃雙方完成電子簽署之日（簽約日）為準');
    expect(confirmationLetterSigningDateLine(paper)).toBe('中華民國115年12月20日');
  });
});
