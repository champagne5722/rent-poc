import { describe, expect, it } from 'vitest';
import { BUSINESS_TYPE_LABELS } from '../labels';
import {
  BUSINESS_TYPES,
  LEASE_CASE_STATES,
  MANAGEMENT_CASE_STATES,
  abandonBlocker,
  decideCaseTransition,
  taiwanDate,
  type CaseInput,
  type CaseInputType,
  type LeaseCaseSnapshot,
  type LeaseCaseState,
  type ManagementCaseSnapshot,
  type ManagementCaseState,
} from './transitions';

const NOW = new Date('2026-11-08T02:00:00Z'); // 台灣時間 2026-11-08 10:00
const NOW_ISO = '2026-11-08T02:00:00.000Z';

// 規則看案件種類，租賃案件再看業務類型（MIL-198）。包租案件與轉租案件沒有業務類型（MIL-203）。
// 包租案件沿用自管的規則（待法務確認）。
type Combination = Pick<LeaseCaseSnapshot, 'caseKind' | 'businessType'>;
const LEASE_SELF: Combination = { caseKind: 'lease', businessType: 'self_managed' };
const LEASE_MANAGED: Combination = { caseKind: 'lease', businessType: 'managed' };
const MASTER_LEASE: Combination = { caseKind: 'master_lease', businessType: null };
const SUBLEASE: Combination = { caseKind: 'sublease', businessType: null };

// 業務類型只有自管與代管兩個值（ADR-0030 決議 3，MIL-203）。舊值 master_lease 不得回來：
// 編譯器擋型別，資料庫的 CHECK 擋寫入（business-type-migration.test.ts），這裡擋常數與標籤。
describe('業務類型的值', () => {
  it('BUSINESS_TYPES 剛好是自管與代管', () => {
    expect([...BUSINESS_TYPES]).toEqual(['self_managed', 'managed']);
  });

  it('標籤只有自管與代管', () => {
    expect(BUSINESS_TYPE_LABELS).toEqual({ self_managed: '自管', managed: '代管' });
  });
});

/** 契約項目。沒指定時，合約的情況跟著案件狀態。 */
const contractOf = (requirementKey: string, subjectId: string | null = 'contract-1', state: LeaseCaseState | ManagementCaseState = 'draft') => [
  { requirementKey, subjectId, state: state === 'draft' ? ('draft' as const) : state === 'signing' ? ('signing' as const) : ('completed' as const) },
];

function lease(overrides: Partial<LeaseCaseSnapshot> = {}): LeaseCaseSnapshot {
  return {
    kind: 'lease',
    id: 'case-1',
    state: 'draft',
    stateVersion: 3,
    caseKind: 'lease',
    businessType: 'managed',
    documents: contractOf(`${overrides.caseKind ?? 'lease'}.contract`, 'contract-1', overrides.state),
    subjectInSigning: false,
    contractCompleted: false,
    ...overrides,
  };
}

function mandate(overrides: Partial<ManagementCaseSnapshot> = {}): ManagementCaseSnapshot {
  return {
    kind: 'management',
    caseKind: 'management',
    id: 'mcase-1',
    state: 'draft',
    stateVersion: 3,
    documents: contractOf(`${overrides.caseKind ?? 'management'}.contract`, 'contract-1', overrides.state),
    subjectInSigning: false,
    contractCompleted: false,
    validUntil: '2026-11-07',
    ...overrides,
  };
}

// 每種輸入的合法樣本。全矩陣用它們測「狀態對了、輸入內容也合格」時的轉移。
const NO_UNSETTLED = { depositBalanceNonZero: false, settlementStatementIncomplete: false, returnProofIncomplete: false };
const INPUTS: Record<CaseInputType, CaseInput> = {
  contract_sent: { type: 'contract_sent', contractId: 'contract-1' },
  contract_completed: { type: 'contract_completed', contractId: 'contract-1' },
  contract_declined: { type: 'contract_declined', contractId: 'contract-1', reason: '租金太高' },
  contract_voided: { type: 'contract_voided', contractId: 'contract-1' },
  document_sent: { type: 'document_sent', documentId: 'document-1' },
  document_completed: { type: 'document_completed', documentId: 'document-1' },
  document_declined: { type: 'document_declined', documentId: 'document-1', reason: null },
  document_voided: { type: 'document_voided', documentId: 'document-1' },
  abandon: { type: 'abandon' },
  start_move_out: { type: 'start_move_out' },
  cancel_move_out: { type: 'cancel_move_out' },
  complete_move_out_inspection: { type: 'complete_move_out_inspection' },
  complete_move_out_certificate_external: { type: 'complete_move_out_certificate_external' },
  release_master_lease: { type: 'release_master_lease' },
  advance_after_notice: { type: 'advance_after_notice', noticeNote: '11/1 已寄存證信函，承租人未到場' },
  close: { type: 'close', unsettled: NO_UNSETTLED, unsettledReason: null },
  terminate_mandate: { type: 'terminate_mandate', reason: '雙方協議終止' },
  mandate_expired: { type: 'mandate_expired' },
  renewal_effective: { type: 'renewal_effective', effectiveDate: '2026-11-08' },
  handover_effective: { type: 'handover_effective', handoverId: 'ho-1', effectiveDate: '2026-11-08' },
};
const INPUT_TYPES = Object.keys(INPUTS) as CaseInputType[];

// 租賃案件七態乘二十種輸入（ADR-0016 決議 3、7、11，ADR-0024 決議 3）。
// 值是下一狀態，缺的欄位表示不接受。業務類型是 managed，所以 handover_effective 可用。
const LEASE_EXPECTED: Record<LeaseCaseState, Partial<Record<CaseInputType, LeaseCaseState>>> = {
  draft: { contract_sent: 'signing', abandon: 'aborted' },
  signing: { contract_completed: 'active', contract_declined: 'draft', contract_voided: 'draft' },
  active: { start_move_out: 'move_out', handover_effective: 'closed', renewal_effective: 'closed' },
  move_out: {
    cancel_move_out: 'active',
    complete_move_out_inspection: 'settling',
    complete_move_out_certificate_external: 'settling',
    advance_after_notice: 'settling',
    handover_effective: 'closed',
  },
  settling: { close: 'closed', handover_effective: 'closed' },
  closed: {},
  aborted: {},
};

// 委託管理案件六態乘二十種輸入（ADR-0016 決議 9，ADR-0023 決議 4，ADR-0024 決議 3）。
const MANAGEMENT_EXPECTED: Record<ManagementCaseState, Partial<Record<CaseInputType, ManagementCaseState>>> = {
  draft: { contract_sent: 'signing', abandon: 'aborted' },
  signing: { contract_completed: 'active', contract_declined: 'draft', contract_voided: 'draft' },
  active: { terminate_mandate: 'terminated', mandate_expired: 'expired', handover_effective: 'terminated' },
  terminated: {},
  expired: {},
  aborted: {},
};

function matrix<S extends string>(states: readonly S[], expected: Record<S, Partial<Record<CaseInputType, S>>>) {
  return states.flatMap((state) =>
    INPUT_TYPES.map((type) => [state, type, expected[state][type] ?? null] as const),
  );
}

describe('decideCaseTransition：租賃案件全矩陣', () => {
  it.each(matrix(LEASE_CASE_STATES, LEASE_EXPECTED))('%s 收到 %s → %s', (state, type, next) => {
    const decision = decideCaseTransition(lease({ state }), INPUTS[type], NOW);
    if (next === null) {
      expect(decision).toBeNull();
    } else {
      expect(decision?.state).toBe(next);
    }
  });

  it('矩陣涵蓋每個狀態與每種輸入', () => {
    expect(Object.keys(LEASE_EXPECTED).sort()).toEqual([...LEASE_CASE_STATES].sort());
    expect(INPUT_TYPES).toHaveLength(20);
  });
});

describe('decideCaseTransition：委託管理案件全矩陣', () => {
  it.each(matrix(MANAGEMENT_CASE_STATES, MANAGEMENT_EXPECTED))('%s 收到 %s → %s', (state, type, next) => {
    const decision = decideCaseTransition(mandate({ state }), INPUTS[type], NOW);
    if (next === null) {
      expect(decision).toBeNull();
    } else {
      expect(decision?.state).toBe(next);
    }
  });

  it('矩陣涵蓋每個狀態', () => {
    expect(Object.keys(MANAGEMENT_EXPECTED).sort()).toEqual([...MANAGEMENT_CASE_STATES].sort());
  });
});

describe('租賃案件：事件與 outbox', () => {
  it('合約送簽：記 contract_sent，帶合約 ID', () => {
    expect(decideCaseTransition(lease(), INPUTS.contract_sent, NOW)).toEqual({
      state: 'signing',
      event: { type: 'contract_sent', occurredAt: NOW_ISO, payload: { contractId: 'contract-1' } },
      outbox: [],
    });
  });

  it('拒簽回 draft，事件帶拒簽原因', () => {
    const decision = decideCaseTransition(lease({ state: 'signing' }), INPUTS.contract_declined, NOW);
    expect(decision?.event).toEqual({
      type: 'contract_declined',
      occurredAt: NOW_ISO,
      payload: { contractId: 'contract-1', reason: '租金太高' },
    });
  });

  it('只有契約一份必要項目時，撤回回 draft，記 contract_voided', () => {
    const decision = decideCaseTransition(lease({ state: 'signing' }), INPUTS.contract_voided, NOW);
    expect(decision?.event.type).toBe('contract_voided');
  });

  it('放棄：記 aborted', () => {
    expect(decideCaseTransition(lease(), INPUTS.abandon, NOW)?.event.type).toBe('aborted');
  });

  it('發起退租、取消退租、點交完成各記對應事件', () => {
    expect(decideCaseTransition(lease({ state: 'active' }), INPUTS.start_move_out, NOW)?.event.type).toBe(
      'move_out_started',
    );
    expect(decideCaseTransition(lease({ state: 'move_out' }), INPUTS.cancel_move_out, NOW)?.event.type).toBe(
      'move_out_cancelled',
    );
    expect(
      decideCaseTransition(lease({ state: 'move_out' }), INPUTS.complete_move_out_inspection, NOW)?.event.type,
    ).toBe('move_out_inspection_completed');
  });

  // MIL-254：點交證明在系統外完成。與點交完成同一個轉移，事件類型相同，payload 只有固定的 via
  it('點交證明在系統外完成：退租中轉結算中，事件 payload 只有固定的 via', () => {
    const decided = decideCaseTransition(lease({ state: 'move_out' }), INPUTS.complete_move_out_certificate_external, NOW);
    expect(decided?.state).toBe('settling');
    expect(decided?.event).toEqual({ type: 'move_out_inspection_completed', occurredAt: NOW.toISOString(), payload: { via: 'certificate_external' } });
    expect(decided?.outbox).toEqual([]);
  });

  // #1556：結案事件記結束的來源。沒有來源時不寫這個欄位，既有的內容不變
  describe('close：結束的來源', () => {
    const settling = () => lease({ state: 'settling' });
    const closeWith = (endSource?: 'expiry' | 'early_termination' | 'renewal' | null) =>
      decideCaseTransition(settling(), { type: 'close', unsettled: NO_UNSETTLED, unsettledReason: null, ...(endSource === undefined ? {} : { endSource }) }, NOW);

    it.each(['expiry', 'early_termination', 'renewal'] as const)('來源 %s：寫進結案事件', (source) => {
      expect(closeWith(source)?.event.payload).toMatchObject({ endSource: source });
    });

    it('沒有來源（空值或沒帶）：事件內容沒有 endSource 欄位', () => {
      expect(closeWith(null)?.event.payload).not.toHaveProperty('endSource');
      expect(closeWith()?.event.payload).not.toHaveProperty('endSource');
    });

    it('有未結事項而帶未結原因時，來源一樣寫進事件', () => {
      const decided = decideCaseTransition(settling(), { type: 'close', unsettled: { ...NO_UNSETTLED, depositBalanceNonZero: true }, unsettledReason: '押金已在系統外返還', endSource: 'expiry' }, NOW);
      expect(decided?.event.payload).toMatchObject({ unsettledReason: '押金已在系統外返還', endSource: 'expiry' });
    });
  });

  // MIL-257：屋主記錄包租案件結束。事件沿用 closed，不沿用 handed_over（標籤是「移交生效」）
  describe('release_master_lease：只適用包租案件', () => {
    const master = (state: LeaseCaseState) => lease({ state, caseKind: 'master_lease', businessType: null });

    it('生效中、退租中、結算中轉已結案，事件是 closed 加固定的 via，沒有 outbox', () => {
      for (const state of ['active', 'move_out', 'settling'] as const) {
        const decided = decideCaseTransition(master(state), INPUTS.release_master_lease, NOW);
        expect(decided, state).toEqual({
          state: 'closed',
          event: { type: 'closed', occurredAt: NOW_ISO, payload: { via: 'owner_release' } },
          outbox: [],
        });
      }
    });

    it('結束的來源寫進事件；沒有來源時不寫這個欄位（#1784）', () => {
      const payload = (endSource: 'early_termination' | null) => decideCaseTransition(master('move_out'), { type: 'release_master_lease', endSource }, NOW)?.event.payload;
      expect(payload('early_termination')).toEqual({ via: 'owner_release', endSource: 'early_termination' });
      expect(payload(null)).toEqual({ via: 'owner_release' });
    });

    it('草稿、簽署中、已結案、已放棄不接受', () => {
      for (const state of ['draft', 'signing', 'closed', 'aborted'] as const) {
        expect(decideCaseTransition(master(state), INPUTS.release_master_lease, NOW), state).toBeNull();
      }
    });

    it('代管租賃、租賃自管、轉租案件不接受', () => {
      for (const combination of [LEASE_MANAGED, LEASE_SELF, SUBLEASE]) {
        for (const state of ['active', 'move_out', 'settling'] as const) {
          expect(decideCaseTransition(lease({ state, ...combination }), INPUTS.release_master_lease, NOW), `${combination.caseKind} ${state}`).toBeNull();
        }
      }
    });
  });

  // #1557：續約的新約起租日到了
  describe('renewal_effective：生效中直接到已結案', () => {
    it('結束來源是續約，結束日期是新約起租日，不是執行的那一天；沒有 outbox', () => {
      expect(decideCaseTransition(lease({ state: 'active', ...LEASE_SELF }), { type: 'renewal_effective', effectiveDate: '2026-11-05' }, NOW)).toEqual({
        state: 'closed',
        event: { type: 'closed', occurredAt: NOW_ISO, payload: { endSource: 'renewal', endedOn: '2026-11-05' } },
        outbox: [],
      });
    });

    it('起租日前一天不接受，當天（台灣日期）接受', () => {
      const input = { type: 'renewal_effective', effectiveDate: '2026-11-08' } as const;
      expect(decideCaseTransition(lease({ state: 'active' }), input, new Date('2026-11-07T15:59:59Z'))).toBeNull();
      expect(decideCaseTransition(lease({ state: 'active' }), input, new Date('2026-11-07T16:00:00Z'))?.state).toBe('closed');
    });

    it('其他狀態不接受', () => {
      for (const state of LEASE_CASE_STATES.filter((s) => s !== 'active')) {
        expect(decideCaseTransition(lease({ state }), INPUTS.renewal_effective, NOW), state).toBeNull();
      }
    });
  });

  it('租賃案件的合約完成不產生連結任務', () => {
    expect(decideCaseTransition(lease({ state: 'signing' }), INPUTS.contract_completed, NOW)?.outbox).toEqual([]);
  });
});

describe('租賃案件：合約 ID 必須是案件的契約項目', () => {
  it.each(['contract_sent', 'contract_completed', 'contract_declined', 'contract_voided'] as const)(
    '%s 帶別份合約的 ID → 不接受',
    (type) => {
      const state = type === 'contract_sent' ? 'draft' : 'signing';
      const input = { ...INPUTS[type], contractId: 'contract-OLD' } as CaseInput;
      expect(decideCaseTransition(lease({ state }), input, NOW)).toBeNull();
    },
  );

  it('契約項目沒有合約時，任何合約輸入都不接受', () => {
    expect(decideCaseTransition(lease({ documents: contractOf('lease.contract', null) }), INPUTS.contract_sent, NOW)).toBeNull();
  });

  it('撤回後複製的新草稿掛上契約項目，可再送簽（P0-09 AC7）', () => {
    const snapshot = lease({ state: 'draft', documents: contractOf('lease.contract', 'contract-2') });
    const input: CaseInput = { type: 'contract_sent', contractId: 'contract-2' };
    expect(decideCaseTransition(snapshot, input, NOW)?.state).toBe('signing');
  });
});

describe('包租案件：兩份必要文件全部完成才生效（ADR-0112 決議 4、5）', () => {
  type State = 'draft' | 'signing' | 'completed' | 'declined' | 'voided';
  const master = (state: LeaseCaseState, contract: State, consent: State) =>
    lease({
      ...MASTER_LEASE,
      state,
      documents: [
        { requirementKey: 'master_lease.contract', subjectId: 'contract-1', state: contract },
        { requirementKey: 'master_lease.sublease_consent', subjectId: 'document-1', state: consent },
      ],
    });
  const after = (snapshot: LeaseCaseSnapshot, type: CaseInputType) => decideCaseTransition(snapshot, INPUTS[type], NOW)?.state ?? null;

  it('第一份送簽進入簽署中，第二份送簽不改狀態但留下事件', () => {
    expect(after(master('draft', 'signing', 'draft'), 'contract_sent')).toBe('signing');
    expect(decideCaseTransition(master('signing', 'signing', 'signing'), INPUTS.document_sent, NOW)).toMatchObject({
      state: 'signing',
      event: { type: 'document_sent', payload: { documentId: 'document-1', requirementKey: 'master_lease.sublease_consent' } },
    });
  });

  it('只簽完契約書：仍是簽署中。附件二也完成才生效，順序不影響', () => {
    expect(after(master('signing', 'completed', 'signing'), 'contract_completed')).toBe('signing');
    expect(after(master('signing', 'completed', 'completed'), 'document_completed')).toBe('active');
    expect(after(master('signing', 'completed', 'completed'), 'contract_completed')).toBe('active');
  });

  it('附件二被拒簽：契約書已完成時停在簽署中，兩份都沒有完成時回草稿', () => {
    expect(after(master('signing', 'completed', 'declined'), 'document_declined')).toBe('signing');
    expect(after(master('signing', 'voided', 'declined'), 'document_declined')).toBe('draft');
  });

  // data-model 4.1：撤回不直接指定案件狀態，看其他必要項目。撤回後案件回草稿或維持簽署中，都由推導決定（#943）
  it('契約書被撤回：附件二在簽或已完成時案件維持簽署中，附件二還沒送簽時才回草稿', () => {
    expect(after(master('signing', 'voided', 'signing'), 'contract_voided')).toBe('signing');
    expect(after(master('signing', 'voided', 'completed'), 'contract_voided')).toBe('signing');
    expect(after(master('signing', 'voided', 'draft'), 'contract_voided')).toBe('draft');
    expect(after(master('signing', 'voided', 'declined'), 'contract_voided')).toBe('draft');
  });

  it('已生效的案件不接受文件事件', () => {
    expect(after(master('active', 'completed', 'completed'), 'document_completed')).toBeNull();
  });
});

describe('仲介成交的租賃案件：說明書與租約都完成才生效（ADR-0112 決議 6）', () => {
  const brokered = (disclosure: 'draft' | 'completed') =>
    lease({
      state: 'signing',
      brokered: true,
      documents: [
        { requirementKey: 'lease.property_disclosure', subjectId: 'document-1', state: disclosure },
        { requirementKey: 'lease.contract', subjectId: 'contract-1', state: 'completed' },
      ],
    });

  it('說明書還沒完成：租約簽完也不生效', () => {
    expect(decideCaseTransition(brokered('draft'), INPUTS.contract_completed, NOW)?.state).toBe('signing');
    expect(decideCaseTransition(brokered('completed'), INPUTS.contract_completed, NOW)?.state).toBe('active');
  });
});

describe('放棄簽署中的案件', () => {
  const master = (contract: 'completed' | 'signing' | 'voided', consent: 'declined' | 'signing' | 'completed') =>
    lease({
      ...MASTER_LEASE,
      state: 'signing',
      documents: [
        { requirementKey: 'master_lease.contract', subjectId: 'contract-1', state: contract },
        { requirementKey: 'master_lease.sublease_consent', subjectId: 'document-1', state: consent },
      ],
      contractCompleted: contract === 'completed',
    });

  it('契約書已完成、附件二被拒簽：業者確認雙方同意終止並寫原因後能放棄，事件列出已完成的文件', () => {
    const snapshot = master('completed', 'declined');
    expect(abandonBlocker(snapshot, {})).toBe('completed_contract_needs_agreement');
    expect(abandonBlocker(snapshot, { contractEndedByAgreement: true, reason: '  ' })).toBe('completed_contract_needs_agreement');
    const decision = decideCaseTransition(snapshot, { type: 'abandon', contractEndedByAgreement: true, reason: ' 出租人不同意轉租 ' }, NOW);
    expect(decision).toMatchObject({
      state: 'aborted',
      event: { type: 'aborted', payload: { completedDocuments: 'master_lease.contract', contractEndedByAgreement: true, reason: '出租人不同意轉租' } },
    });
  });

  it('只完成了不是契約的文件：不需要終止契約的確認', () => {
    expect(abandonBlocker(master('voided', 'completed'), {})).toBeNull();
  });

  it('還有文件在簽署中：先撤回才能放棄', () => {
    expect(abandonBlocker(master('completed', 'signing'), { contractEndedByAgreement: true, reason: '原因' })).toBe('document_in_signing');
    expect(decideCaseTransition(master('completed', 'signing'), { type: 'abandon', contractEndedByAgreement: true, reason: '原因' }, NOW)).toBeNull();
  });

  it('案件的另一份合約在簽署中，不是文件項目目前指向的那一份：草稿與簽署中的案件都要先撤回（#1664）', () => {
    for (const state of ['draft', 'signing'] as const) {
      const snapshot = { ...lease({ state, documents: contractOf('lease.contract', 'contract-2', 'draft') }), subjectInSigning: true };
      expect(abandonBlocker(snapshot, {}), state).toBe('document_in_signing');
      expect(decideCaseTransition(snapshot, { type: 'abandon' }, NOW), state).toBeNull();
    }
  });

  it('案件的另一份附件二在簽署中，不是文件項目目前指向的那一份：先撤回才能放棄（#1667）', () => {
    const snapshot = { ...master('completed', 'declined'), subjectInSigning: true };
    expect(abandonBlocker(snapshot, { contractEndedByAgreement: true, reason: '原因' })).toBe('document_in_signing');
    expect(decideCaseTransition(snapshot, { type: 'abandon', contractEndedByAgreement: true, reason: '原因' }, NOW)).toBeNull();
  });

  it('案件停在草稿，但有一份合約已由雙方簽完：要確認雙方同意終止並寫原因，事件記下來（#1276）', () => {
    const snapshot = lease({ state: 'draft', documents: contractOf('lease.contract', 'contract-2', 'draft'), contractCompleted: true });
    expect(abandonBlocker(snapshot, {})).toBe('completed_contract_needs_agreement');
    expect(decideCaseTransition(snapshot, { type: 'abandon' }, NOW)).toBeNull();
    expect(decideCaseTransition(snapshot, { type: 'abandon', contractEndedByAgreement: true, reason: ' 談妥不租 ' }, NOW)).toMatchObject({
      state: 'aborted',
      event: { type: 'aborted', payload: { completedDocuments: 'lease.contract', contractEndedByAgreement: true, reason: '談妥不租' } },
    });
  });

  it('已生效的案件不能放棄', () => {
    expect(abandonBlocker(lease({ state: 'active' }), { contractEndedByAgreement: true, reason: '原因' })).toBe('wrong_state');
  });
});

describe('委託租賃案件：狀態和委託管理相同（ADR-0016 決議 9，ADR-0106）', () => {
  const letting = (state: ManagementCaseState) => mandate({ caseKind: 'letting_mandate', state });

  it('簽完生效，不產生連結代管租賃案件的任務', () => {
    expect(decideCaseTransition(letting('signing'), INPUTS.contract_completed, NOW)).toMatchObject({ state: 'active', outbox: [] });
  });

  it('終止與到期', () => {
    expect(decideCaseTransition(letting('active'), INPUTS.terminate_mandate, NOW)?.state).toBe('terminated');
    expect(decideCaseTransition(letting('active'), INPUTS.mandate_expired, NOW)?.state).toBe('expired');
  });
});

describe('租賃案件：advance_after_notice', () => {
  it('催告紀錄是空白 → 不接受', () => {
    const input: CaseInput = { type: 'advance_after_notice', noticeNote: '   ' };
    expect(decideCaseTransition(lease({ state: 'move_out' }), input, NOW)).toBeNull();
  });

  it('事件帶去除前後空白的催告紀錄', () => {
    const input: CaseInput = { type: 'advance_after_notice', noticeNote: '  已寄存證信函 ' };
    expect(decideCaseTransition(lease({ state: 'move_out' }), input, NOW)?.event).toEqual({
      type: 'advanced_after_notice',
      occurredAt: NOW_ISO,
      payload: { noticeNote: '已寄存證信函' },
    });
  });
});

describe('租賃案件：結案的未結事項（ADR-0016 決議 6）', () => {
  const settling = (combination: Combination) => lease({ state: 'settling', ...combination });
  const close = (unsettled: Partial<typeof NO_UNSETTLED>, unsettledReason: string | null): CaseInput => ({
    type: 'close',
    unsettled: { ...NO_UNSETTLED, ...unsettled },
    unsettledReason,
  });

  it('全部結清：直接結案，不需要原因，不寫稽核', () => {
    expect(decideCaseTransition(settling(LEASE_MANAGED), close({}, null), NOW)).toEqual({
      state: 'closed',
      event: {
        type: 'closed',
        occurredAt: NOW_ISO,
        payload: {
          depositBalanceNonZero: false,
          settlementStatementIncomplete: false,
          returnProofIncomplete: false,
          unsettledReason: null,
        },
      },
      outbox: [],
    });
  });

  it.each([
    ['depositBalanceNonZero'],
    ['settlementStatementIncomplete'],
    ['returnProofIncomplete'],
  ] as const)('%s 未結且沒填原因 → 不接受', (item) => {
    expect(decideCaseTransition(settling(LEASE_MANAGED), close({ [item]: true }, null), NOW)).toBeNull();
    expect(decideCaseTransition(settling(LEASE_MANAGED), close({ [item]: true }, '  '), NOW)).toBeNull();
  });

  it.each([
    ['depositBalanceNonZero'],
    ['settlementStatementIncomplete'],
    ['returnProofIncomplete'],
  ] as const)('%s 未結且填了原因 → 結案並寫稽核任務', (item) => {
    const decision = decideCaseTransition(settling(LEASE_MANAGED), close({ [item]: true }, ' 押金爭議中 '), NOW);
    expect(decision?.state).toBe('closed');
    expect(decision?.event.payload).toMatchObject({ [item]: true, unsettledReason: '押金爭議中' });
    expect(decision?.outbox).toEqual([{ type: 'audit_unsettled_close', caseId: 'case-1', reason: '押金爭議中' }]);
  });

  it.each([
    ['租賃自管', LEASE_SELF],
    ['包租（沿用自管的規則，待法務確認）', MASTER_LEASE],
  ])('%s案件沒有退還證明，returnProofIncomplete 不列入', (_name, combination) => {
    const decision = decideCaseTransition(settling(combination), close({ returnProofIncomplete: true }, null), NOW);
    expect(decision?.state).toBe('closed');
    expect(decision?.event.payload).toMatchObject({ returnProofIncomplete: false });
    expect(decision?.outbox).toEqual([]);
  });

  it.each([
    ['租賃代管', LEASE_MANAGED],
    ['轉租', SUBLEASE],
  ])('%s案件的退還證明未完成要計入', (_name, combination) => {
    expect(decideCaseTransition(settling(combination), close({ returnProofIncomplete: true }, null), NOW)).toBeNull();
  });
});

describe('租賃案件：handover_effective（ADR-0024 決議 1、3）', () => {
  const handover = (effectiveDate: string): CaseInput => ({ type: 'handover_effective', handoverId: 'ho-1', effectiveDate });

  it.each(['active', 'move_out', 'settling'] as const)('代管案件在 %s 轉 closed，寫 handed_over 並以移交包 ID 當未結原因', (state) => {
    expect(decideCaseTransition(lease({ state }), handover('2026-11-08'), NOW)).toEqual({
      state: 'closed',
      event: {
        type: 'handed_over',
        occurredAt: NOW_ISO,
        payload: { handoverId: 'ho-1', effectiveDate: '2026-11-08', unsettledReason: 'ho-1' },
      },
      outbox: [{ type: 'audit_unsettled_close', caseId: 'case-1', reason: 'ho-1' }],
    });
  });

  it('結束的來源寫進事件；沒有來源時不寫這個欄位（#1784）', () => {
    const payload = (endSource: 'early_termination' | null) => decideCaseTransition(lease({ state: 'move_out' }), { type: 'handover_effective', handoverId: 'ho-1', effectiveDate: '2026-11-08', endSource }, NOW)?.event.payload;
    expect(payload('early_termination')).toMatchObject({ handoverId: 'ho-1', endSource: 'early_termination' });
    expect(payload(null)).not.toHaveProperty('endSource');
  });

  it.each([
    ['租賃自管', LEASE_SELF],
    ['包租', MASTER_LEASE],
    ['轉租', SUBLEASE],
  ])('%s案件不適用移交 → 不接受', (_name, combination) => {
    expect(decideCaseTransition(lease({ state: 'active', ...combination }), handover('2026-11-08'), NOW)).toBeNull();
  });

  it('生效日在未來 → 不接受', () => {
    expect(decideCaseTransition(lease({ state: 'active' }), handover('2026-11-09'), NOW)).toBeNull();
  });

  it('生效日已過 → 接受（worker 補處理）', () => {
    expect(decideCaseTransition(lease({ state: 'active' }), handover('2026-11-01'), NOW)?.state).toBe('closed');
  });

  it('台灣時間已過午夜、UTC 還是前一天時，以台灣日期判斷生效日', () => {
    const justAfterMidnightTw = new Date('2026-11-07T16:30:00Z'); // 台灣 11/08 00:30
    expect(decideCaseTransition(lease({ state: 'active' }), handover('2026-11-08'), justAfterMidnightTw)?.state).toBe(
      'closed',
    );
  });

  it('簽署中的案件不接受移交（P0-22 規則 2）', () => {
    expect(decideCaseTransition(lease({ state: 'signing' }), handover('2026-11-08'), NOW)).toBeNull();
  });
});

describe('委託管理案件：事件與 outbox', () => {
  it('全員完成：轉 active，並要求連結受託人組織內的代管租賃案件（P0-11 AC3）', () => {
    expect(decideCaseTransition(mandate({ state: 'signing' }), INPUTS.contract_completed, NOW)).toEqual({
      state: 'active',
      event: { type: 'contract_completed', occurredAt: NOW_ISO, payload: { contractId: 'contract-1' } },
      outbox: [{ type: 'link_managed_lease_cases', mandateCaseId: 'mcase-1' }],
    });
  });

  it('送簽、拒簽、撤回不產生 outbox 任務', () => {
    expect(decideCaseTransition(mandate(), INPUTS.contract_sent, NOW)?.outbox).toEqual([]);
    expect(decideCaseTransition(mandate({ state: 'signing' }), INPUTS.contract_declined, NOW)?.outbox).toEqual([]);
    expect(decideCaseTransition(mandate({ state: 'signing' }), INPUTS.contract_voided, NOW)?.outbox).toEqual([]);
  });

  it('終止：轉 terminated，關閉受託人 valid_period 並通知屋主', () => {
    expect(decideCaseTransition(mandate({ state: 'active' }), INPUTS.terminate_mandate, NOW)).toEqual({
      state: 'terminated',
      event: { type: 'terminated', occurredAt: NOW_ISO, payload: { reason: '雙方協議終止' } },
      outbox: [
        { type: 'close_mandatary_valid_period', mandateCaseId: 'mcase-1' },
        { type: 'notify_mandator_handover', mandateCaseId: 'mcase-1' },
      ],
    });
  });

  it('終止原因是空白 → 不接受', () => {
    const input: CaseInput = { type: 'terminate_mandate', reason: ' ' };
    expect(decideCaseTransition(mandate({ state: 'active' }), input, NOW)).toBeNull();
  });

  it('移交生效：轉 terminated，關閉 valid_period，但不再通知屋主移交', () => {
    expect(decideCaseTransition(mandate({ state: 'active' }), INPUTS.handover_effective, NOW)).toEqual({
      state: 'terminated',
      event: {
        type: 'handed_over',
        occurredAt: NOW_ISO,
        payload: { handoverId: 'ho-1', effectiveDate: '2026-11-08' },
      },
      outbox: [{ type: 'close_mandatary_valid_period', mandateCaseId: 'mcase-1' }],
    });
  });

  it('移交生效日在未來 → 不接受', () => {
    const input: CaseInput = { type: 'handover_effective', handoverId: 'ho-1', effectiveDate: '2026-11-09' };
    expect(decideCaseTransition(mandate({ state: 'active' }), input, NOW)).toBeNull();
  });

  it('合約 ID 不是案件的契約項目 → 不接受', () => {
    const input: CaseInput = { type: 'contract_completed', contractId: 'contract-OLD' };
    expect(decideCaseTransition(mandate({ state: 'signing' }), input, NOW)).toBeNull();
  });
});

describe('委託管理案件：到期（ADR-0016 決議 9、18）', () => {
  const active = (validUntil: string | null) => mandate({ state: 'active', validUntil });

  it('valid_until 是最後一天（含），當天不到期', () => {
    expect(decideCaseTransition(active('2026-11-08'), INPUTS.mandate_expired, NOW)).toBeNull();
  });

  it('隔天起到期：轉 expired，關閉 valid_period 並通知屋主', () => {
    expect(decideCaseTransition(active('2026-11-07'), INPUTS.mandate_expired, NOW)).toEqual({
      state: 'expired',
      event: { type: 'expired', occurredAt: NOW_ISO, payload: { validUntil: '2026-11-07' } },
      outbox: [
        { type: 'close_mandatary_valid_period', mandateCaseId: 'mcase-1' },
        { type: 'notify_mandator_handover', mandateCaseId: 'mcase-1' },
      ],
    });
  });

  it('台灣時間剛過午夜時，已視為隔天', () => {
    const justAfterMidnightTw = new Date('2026-11-08T16:30:00Z'); // 台灣 11/09 00:30
    expect(decideCaseTransition(active('2026-11-08'), INPUTS.mandate_expired, justAfterMidnightTw)?.state).toBe(
      'expired',
    );
  });

  it('沒有 valid_until（未定期限）→ 不會到期', () => {
    expect(decideCaseTransition(active(null), INPUTS.mandate_expired, NOW)).toBeNull();
  });
});

describe('taiwanDate', () => {
  it('UTC 16:00 起已是台灣隔天', () => {
    expect(taiwanDate(new Date('2026-11-07T15:59:59Z'))).toBe('2026-11-07');
    expect(taiwanDate(new Date('2026-11-07T16:00:00Z'))).toBe('2026-11-08');
  });
});
