import { describe, expect, it } from 'vitest';
import { checkLeasingAuthorityPreconditions } from '../leasing-authority/preconditions';
import { checkSendPreconditions } from '../send-preconditions';
import { propertyStage } from '../properties/stage';
import {
  canBuildOnProperty,
  canCreateCase,
  PROPERTY_NOT_ESTABLISHED_CODE,
  PROPERTY_NOT_ESTABLISHED_MESSAGE,
  canSendContract,
  leasingAuthorityFactsOf,
  PROPERTY_NOT_VERIFIED_CODE,
  PROPERTY_NOT_VERIFIED_MESSAGE,
  type OwnershipGate,
} from './gate';
import type { OwnershipStatus } from './status';

// MIL-205：節點的四種狀態加上沒有節點，對「建立案件」與「送簽」各自的結果。表格測試。

const NODE = { id: '01JNODE0000000000000000000', hasSubmission: true, trustRegistered: false, trustItemsProvided: [] };
const gateOf = (status: OwnershipStatus | null, node: Partial<OwnershipGate['node'] & object> = {}, established = true): OwnershipGate =>
  status === null ? { established, nodeStatus: null, node: null } : { established, nodeStatus: status, node: { ...NODE, ...node } };

const TABLE: Array<{ name: string; status: OwnershipStatus | null; create: boolean; send: boolean; sendReasons: string[] }> = [
  { name: '已驗證', status: 'verified', create: true, send: true, sendReasons: [] },
  { name: '待驗證', status: 'pending_verification', create: false, send: false, sendReasons: ['primary_authority_pending'] },
  { name: '驗證失敗', status: 'failed', create: false, send: false, sendReasons: ['primary_authority_failed'] },
  { name: '已失效', status: 'lapsed', create: false, send: false, sendReasons: ['primary_authority_lapsed'] },
  { name: '沒有節點', status: null, create: false, send: false, sendReasons: ['property_not_verified'] },
];

describe('節點狀態對建立案件與送簽的結果', () => {
  it.each(TABLE)('$name：建立案件 $create，送簽 $send', ({ status, create, send, sendReasons }) => {
    const gate = gateOf(status);
    expect(canCreateCase(gate)).toBe(create);
    expect(canSendContract(gate)).toBe(send);
    const result = checkLeasingAuthorityPreconditions(leasingAuthorityFactsOf('RU', gate));
    expect(result.blocked).toBe(!send);
    expect(result.reasons.map((r) => r.code)).toEqual(sendReasons);
  });

  it('只有已驗證的節點能放行：其他狀態都擋下', () => {
    expect(TABLE.filter((row) => row.create).map((row) => row.status)).toEqual(['verified']);
    expect(TABLE.filter((row) => row.send).map((row) => row.status)).toEqual(['verified']);
  });

  it('沒有節點的原因文字固定，不提到別人，也不說鍵重複', () => {
    expect(PROPERTY_NOT_VERIFIED_MESSAGE).toBe('物件尚未通過平台的文件核對');
    expect(PROPERTY_NOT_VERIFIED_CODE).toBe('property_not_verified');
    expect(PROPERTY_NOT_VERIFIED_MESSAGE).not.toMatch(/審核單號|已在平台登錄|已送審核|撞號|重複/);
  });
});

describe('送簽的權源事實', () => {
  it('沒有節點：沒有主要出租權源，物件尚未核對', () => {
    expect(leasingAuthorityFactsOf('RU', gateOf(null))).toEqual({
      rentalUnitId: 'RU',
      primaryAuthority: null,
      propertyNotVerified: true,
      hasPendingSuspectedDuplicate: false,
    });
  });

  it('有節點：主要出租權源是所有權，狀態取自節點，不另列物件原因', () => {
    const facts = leasingAuthorityFactsOf('RU', gateOf('failed'));
    expect(facts.propertyNotVerified).toBe(false);
    expect(facts.primaryAuthority).toMatchObject({ id: NODE.id, kind: 'ownership', status: 'failed' });
  });

  it('信託登記的四項資料不齊時，已驗證的節點也因缺件被擋下', () => {
    const gate = gateOf('verified', { trustRegistered: true, trustItemsProvided: ['trust_registered_owner'] });
    const result = checkLeasingAuthorityPreconditions(leasingAuthorityFactsOf('RU', gate));
    expect(result.reasons.map((r) => r.code)).toEqual(['missing_documents']);
  });

  it('信託登記的四項資料齊時放行', () => {
    const gate = gateOf('verified', {
      trustRegistered: true,
      trustItemsProvided: ['trust_registered_owner', 'trust_parties', 'trust_registration_status', 'trust_leasing_power_clause'],
    });
    expect(checkLeasingAuthorityPreconditions(leasingAuthorityFactsOf('RU', gate)).blocked).toBe(false);
  });

  it('接進 checkSendPreconditions：待驗證的原因出現在送簽的原因清單，不產生告知事實', () => {
    const result = checkSendPreconditions({
      routing: { documentType: 'lease', caseKind: 'sublease', brokerMediated: false },
      at: '2026-11-10T10:00:00+08:00',
      entities: {},
      signers: [],
      registryAvailable: true,
      leasingAuthority: leasingAuthorityFactsOf('RU', gateOf('pending_verification')),
    });
    expect(result.reasons.map((r) => r.code)).toContain('primary_authority_pending');
    expect(result).not.toHaveProperty('leasingAuthorityFacts');
  });
});

// MIL-222：判定只有一個。建立案件、送簽、新增分租單位與設備都認「物件已成立，而且自己的節點已核對」，也就是 propertyStage 等於 property。
describe('判定只有一個：物件已成立而且節點已核對', () => {
  const STATUSES: Array<OwnershipStatus | null> = ['verified', 'pending_verification', 'failed', 'lapsed', null];

  it.each(STATUSES.flatMap((status) => [true, false].map((established) => ({ status, established }))))(
    '節點 $status、已成立 $established：建立案件、送簽、分租單位三者與 propertyStage 一致',
    ({ status, established }) => {
      const gate = gateOf(status, {}, established);
      const expected = propertyStage({ established, nodeStatus: status }) === 'property';
      expect(canCreateCase(gate)).toBe(expected);
      expect(canSendContract(gate)).toBe(expected);
      expect(canBuildOnProperty({ stage: propertyStage({ established, nodeStatus: status }) })).toBe(expected);
    },
  );

  it('只有「已成立而且節點已核對」放行：在現有資料能出現的組合上，與 MIL-205 只看節點的結果相同', () => {
    // 現有資料：節點已核對一定已成立（核對通過與成立在同一個交易），節點失效之後仍是已成立。沒有節點時成立與否都不放行
    const reachable: Array<{ status: OwnershipStatus | null; established: boolean }> = [
      { status: 'verified', established: true },
      { status: 'pending_verification', established: false },
      { status: 'pending_verification', established: true },
      { status: 'failed', established: false },
      { status: 'lapsed', established: true },
      { status: null, established: false },
      { status: null, established: true },
    ];
    for (const { status, established } of reachable) {
      expect(canCreateCase(gateOf(status, {}, established)), `${status}/${established}`).toBe(status === 'verified');
    }
  });

  it('節點已核對但物件沒有成立：不放行，送簽前提也列為物件尚未核對（fail closed）', () => {
    const gate = gateOf('verified', {}, false);
    expect(canCreateCase(gate)).toBe(false);
    expect(canSendContract(gate)).toBe(false);
    expect(leasingAuthorityFactsOf('RU', gate)).toMatchObject({ primaryAuthority: null, propertyNotVerified: true });
  });

  it('新增分租單位與設備的擋下文字固定，不提到別人，也不說鍵重複', () => {
    expect(PROPERTY_NOT_ESTABLISHED_CODE).toBe('property_not_established');
    expect(PROPERTY_NOT_ESTABLISHED_MESSAGE).toBe('物件尚未成立，要等平台核對通過才能新增分租單位、設備與照片');
    expect(PROPERTY_NOT_ESTABLISHED_MESSAGE).not.toMatch(/審核單號|已在平台登錄|已送審核|撞號|重複/);
  });
});
