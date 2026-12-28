import { describe, expect, it } from 'vitest';
import { lockedPartyRolesOf } from '../contract-locked-parties';
import type { ContractType } from '../labels';
import { BROKER_APPEND_RULE, SEQUENCE_RULES } from './rules';
import {
  findSeatRule,
  paperHostRoleOfRule,
  routeSignatures,
  routingFactsOf,
  SIGNATURE_RULES_VERSION,
  SUPPORTED_RULE_VERSIONS,
  type RoutingFacts,
  type SignatureRoute,
} from './index';

// 簽章分流的規則表（ADR-0030 決議 2、3，MIL-197）。規則表看案件種類，租賃案件再看業務類型。
// 預期值手寫自規則表的決議，不由目前的規則表衍生。快照換成分流事實的測試在 facts.test.ts。

const idsOf = (route: SignatureRoute): string[] => {
  if (route.kind !== 'sequence') throw new Error(`預期有簽署序列，實際是 ${route.kind}`);
  return route.plan.seats.map((s) => s.ruleId);
};

/** 走真實的路徑：合約的 fields.routing 快照，經 routingFactsOf 換成分流事實，再分流。 */
function routeOfSnapshot(contractType: ContractType, stored: unknown): SignatureRoute {
  const resolved = routingFactsOf(contractType, stored);
  if (!resolved.ok) throw new Error(`預期分流事實可組出，實際是 ${resolved.code}：${resolved.reason}`);
  return routeSignatures(resolved.facts);
}

describe('合約：四種案件的簽署序列', () => {
  const rows: [string, RoutingFacts, string[]][] = [
    [
      '租賃案件，自管',
      { documentType: 'lease', caseKind: 'lease', businessType: 'self_managed', brokerMediated: false },
      ['lease.self_managed.party_b', 'lease.self_managed.party_a'],
    ],
    [
      '租賃案件，代管',
      { documentType: 'lease', caseKind: 'lease', businessType: 'managed', brokerMediated: false },
      ['lease.managed.party_b', 'lease.managed.party_a'],
    ],
    [
      '轉租案件',
      { documentType: 'lease', caseKind: 'sublease', brokerMediated: false },
      ['lease.master_lease.party_b', 'lease.master_lease.practitioner', 'lease.master_lease.party_a'],
    ],
    [
      '包租案件',
      { documentType: 'lease', caseKind: 'master_lease', brokerMediated: false },
      [
        'lease.self_managed_lessee_master_lessor.party_a',
        'lease.self_managed_lessee_master_lessor.practitioner',
        'lease.self_managed_lessee_master_lessor.party_b',
      ],
    ],
  ];

  it.each(rows)('%s', (_name, facts, expectedIds) => {
    expect(idsOf(routeSignatures(facts))).toEqual(expectedIds);
  });

  it.each(rows)('%s：有經紀業者居間時，序列之後加經紀人席位', (_name, facts, expectedIds) => {
    const withBroker = { ...facts, brokerMediated: true } as RoutingFacts;
    expect(idsOf(routeSignatures(withBroker))).toEqual([...expectedIds, 'lease.broker']);
  });

  it('委託管理案件', () => {
    const expected = ['management.managed.party_a', 'management.managed.practitioner', 'management.managed.party_b'];
    expect(idsOf(routeOfSnapshot('management', undefined))).toEqual(expected);
    expect(idsOf(routeOfSnapshot('management', { caseKind: 'management', brokerMediated: false }))).toEqual(expected);
  });

  it('沒有分流條件的既有租賃合約視為租賃案件自管', () => {
    expect(idsOf(routeOfSnapshot('lease', undefined))).toEqual(['lease.self_managed.party_b', 'lease.self_managed.party_a']);
  });

  it('轉租案件的執業人員席位仍要求現況確認附件頁，其他案件不要求', () => {
    const annexSeats = (facts: RoutingFacts) => {
      const route = routeSignatures(facts);
      if (route.kind !== 'sequence') throw new Error('預期有簽署序列');
      return route.plan.seats.filter((s) => s.requiredFieldPages.includes('status_annex')).map((s) => s.ruleId);
    };
    expect(annexSeats({ documentType: 'lease', caseKind: 'sublease', brokerMediated: false })).toEqual(['lease.master_lease.practitioner']);
    expect(annexSeats({ documentType: 'lease', caseKind: 'master_lease', brokerMediated: false })).toEqual([]);
    expect(annexSeats({ documentType: 'lease', caseKind: 'lease', businessType: 'self_managed', brokerMediated: false })).toEqual([]);
    expect(annexSeats({ documentType: 'lease', caseKind: 'lease', businessType: 'managed', brokerMediated: false })).toEqual([]);
  });
});

describe('點交證明、押金結算單與退還證明：四種案件的簽署序列', () => {
  // E 線的事實只帶案件部分。點交證明的包租案件在版本 3 起有自己的列；押金結算單與退還證明的包租案件仍沿用自管那一列（待法務確認）。
  type DocumentRow = [string, RoutingFacts, string[] | 'not_required'];

  const handover: DocumentRow[] = [
    ['點交證明，租賃案件自管', { documentType: 'handover_certificate', caseKind: 'lease', businessType: 'self_managed' }, 'not_required'],
    [
      '點交證明，租賃案件代管',
      { documentType: 'handover_certificate', caseKind: 'lease', businessType: 'managed' },
      ['handover_certificate.managed.party_b', 'handover_certificate.managed.party_a', 'handover_certificate.managed.practitioner'],
    ],
    [
      '點交證明，轉租案件',
      { documentType: 'handover_certificate', caseKind: 'sublease' },
      [
        'handover_certificate.master_lease.party_b',
        'handover_certificate.master_lease.practitioner',
        'handover_certificate.master_lease.party_a',
      ],
    ],
    // 規則表版本 3 起：業者主辦的案件（代管、包租、轉租）都要專任管理人員的席位。包租案件的業者是乙方（包租業）
    [
      '點交證明，包租案件',
      { documentType: 'handover_certificate', caseKind: 'master_lease' },
      [
        'handover_certificate.lessee_master_lessor.party_a',
        'handover_certificate.lessee_master_lessor.practitioner',
        'handover_certificate.lessee_master_lessor.party_b',
      ],
    ],
  ];

  const settlement: DocumentRow[] = [
    ['押金結算單，租賃案件自管', { documentType: 'deposit_settlement', caseKind: 'lease', businessType: 'self_managed' }, ['deposit_settlement.all.party_b', 'deposit_settlement.all.party_a']],
    ['押金結算單，租賃案件代管', { documentType: 'deposit_settlement', caseKind: 'lease', businessType: 'managed' }, ['deposit_settlement.all.party_b', 'deposit_settlement.all.party_a']],
    ['押金結算單，轉租案件', { documentType: 'deposit_settlement', caseKind: 'sublease' }, ['deposit_settlement.all.party_b', 'deposit_settlement.all.party_a']],
    ['押金結算單，包租案件', { documentType: 'deposit_settlement', caseKind: 'master_lease' }, ['deposit_settlement.all.party_b', 'deposit_settlement.all.party_a']],
  ];

  const refund: DocumentRow[] = [
    [
      '退還證明，租賃案件自管',
      { documentType: 'deposit_refund_certificate', caseKind: 'lease', businessType: 'self_managed' },
      ['deposit_refund_certificate.self_managed.party_b', 'deposit_refund_certificate.self_managed.party_a'],
    ],
    [
      '退還證明，租賃案件代管',
      { documentType: 'deposit_refund_certificate', caseKind: 'lease', businessType: 'managed' },
      [
        'deposit_refund_certificate.managed.party_b',
        'deposit_refund_certificate.managed.party_a',
        'deposit_refund_certificate.managed.practitioner',
      ],
    ],
    [
      '退還證明，轉租案件',
      { documentType: 'deposit_refund_certificate', caseKind: 'sublease' },
      [
        'deposit_refund_certificate.master_lease.party_b',
        'deposit_refund_certificate.master_lease.practitioner',
        'deposit_refund_certificate.master_lease.party_a',
      ],
    ],
    [
      '退還證明，包租案件',
      { documentType: 'deposit_refund_certificate', caseKind: 'master_lease' },
      ['deposit_refund_certificate.self_managed.party_b', 'deposit_refund_certificate.self_managed.party_a'],
    ],
  ];

  it.each([...handover, ...settlement, ...refund])('%s', (_name, facts, expected) => {
    const route = routeSignatures(facts);
    if (expected === 'not_required') {
      expect(route).toMatchObject({ kind: 'not_required', ruleId: 'handover_certificate.self_managed' });
    } else {
      expect(idsOf(route)).toEqual(expected);
    }
  });

  it('委託管理案件沒有點交證明、押金結算單與退還證明', () => {
    for (const documentType of ['handover_certificate', 'deposit_settlement', 'deposit_refund_certificate'] as const) {
      expect(routeSignatures({ documentType, caseKind: 'management' }).kind).toBe('rejected');
    }
  });
});

describe('規則表版本 1 凍結的簽署序列在版本 3 仍然解析得到', () => {
  // 一份以版本 1 凍結的轉租案件序列：送簽時存下的 rule_id、rule_version 與席位順序。手寫，不由程式產生。
  const FROZEN_V1_SUBLEASE = [
    { ruleId: 'lease.master_lease.party_b', ruleVersion: 1, role: 'party_b' },
    { ruleId: 'lease.master_lease.practitioner', ruleVersion: 1, role: 'practitioner' },
    { ruleId: 'lease.master_lease.party_a', ruleVersion: 1, role: 'party_a' },
    { ruleId: 'lease.broker', ruleVersion: 1, role: 'practitioner' },
  ] as const;

  it('規則表版本升到 4，版本 1 到 4 都在支援範圍', () => {
    expect(SIGNATURE_RULES_VERSION).toBe(4);
    expect(SUPPORTED_RULE_VERSIONS).toEqual([1, 2, 3, 4]);
  });

  it('凍結序列的每個 rule_id 都找得回規則列與席位，角色與凍結時相同', () => {
    for (const frozen of FROZEN_V1_SUBLEASE) {
      const found = findSeatRule(frozen.ruleId, frozen.ruleVersion);
      expect(found, frozen.ruleId).not.toBeNull();
      expect(found?.role).toBe(frozen.role);
    }
  });

  it('凍結序列的席位順序與版本 3 重新分流的結果相同', () => {
    const route = routeOfSnapshot('lease', { caseKind: 'sublease', brokerMediated: true });
    expect(idsOf(route)).toEqual(FROZEN_V1_SUBLEASE.map((s) => s.ruleId));
    // 順序由規則列內的位置決定，凍結的 rule_id 找回的位置與凍結順序一致
    const indexes = FROZEN_V1_SUBLEASE.map((s) => findSeatRule(s.ruleId, 1)?.index);
    expect(indexes).toEqual([0, 1, 2, null]);
  });

  it('包租案件的凍結序列也解析得到', () => {
    const found = findSeatRule('lease.self_managed_lessee_master_lessor.practitioner', 1);
    expect(found).toMatchObject({ rowId: 'lease.self_managed_lessee_master_lessor', role: 'practitioner', index: 1 });
  });

  it('不認得的版本或 rule_id 回 null，不猜', () => {
    expect(findSeatRule('lease.master_lease.party_b', 5)).toBeNull();
    expect(findSeatRule('lease.master_lease.party_b', 0)).toBeNull();
    expect(findSeatRule('lease.sublease.party_b', 2)).toBeNull();
    expect(findSeatRule('lease.master_lease.broker', 1)).toBeNull();
  });

  it('新送簽的序列帶規則表版本 4', () => {
    const route = routeOfSnapshot('lease', { caseKind: 'sublease', brokerMediated: false });
    expect(route.kind === 'sequence' && route.plan.ruleVersion).toBe(4);
  });
});

describe('規則表版本 3：點交證明的包租案件列（MIL-138 段二，條例第 32 條第 1 項第 4 款）', () => {
  it('包租案件的點交證明不再是不送簽：乙方是包租業，專任管理人員取自乙方', () => {
    const route = routeSignatures({ documentType: 'handover_certificate', caseKind: 'master_lease' });
    expect(route.kind).toBe('sequence');
    if (route.kind !== 'sequence') return;
    expect(route.plan).toMatchObject({ ruleVersion: 4, baseRuleId: 'handover_certificate.lessee_master_lessor' });
    expect(route.plan.seats.map((s) => [s.role, s.statuteRef, s.practitioner?.entitySource])).toEqual([
      ['party_a', '§32 第 4 款', undefined],
      ['practitioner', '§32 第 4 款', 'party_b'],
      ['party_b', '§32 第 4 款', undefined],
    ]);
    expect(route.plan.seats[1].practitioner).toMatchObject({ certificateKinds: ['rental_housing_manager'], fullTime: true });
  });

  it('租賃自管案件仍然不送簽，列 id 不變', () => {
    expect(routeSignatures({ documentType: 'handover_certificate', caseKind: 'lease', businessType: 'self_managed' })).toMatchObject({
      kind: 'not_required',
      ruleId: 'handover_certificate.self_managed',
      ruleVersion: 4,
    });
  });

  it('版本 3 才有的席位，用版本 1 或 2 找不回來：舊版規則下不可能有這一列的簽章紀錄', () => {
    const ruleId = 'handover_certificate.lessee_master_lessor.practitioner';
    expect(findSeatRule(ruleId, 3)).toMatchObject({ rowId: 'handover_certificate.lessee_master_lessor', role: 'practitioner', index: 1 });
    expect(findSeatRule(ruleId, 2)).toBeNull();
    expect(findSeatRule(ruleId, 1)).toBeNull();
  });

  it('代管與轉租的點交證明席位，版本 1、2、3 都找得回', () => {
    for (const version of [1, 2, 3]) {
      expect(findSeatRule('handover_certificate.managed.practitioner', version)).toMatchObject({ role: 'practitioner', index: 2 });
      expect(findSeatRule('handover_certificate.master_lease.practitioner', version)).toMatchObject({ role: 'practitioner', index: 1 });
    }
  });
});

// 紙本簽署的主辦方席位（MIL-249）：「誰是對方」的唯一來源。預期值手寫自事實檔第 4 節。
describe('紙本簽署的主辦方席位 hostRole', () => {
  it('四種契約各列：主辦方是自己的當事人席位，對方是另一個席位', () => {
    expect(paperHostRoleOfRule('lease.self_managed')).toBe('party_a'); // 出租人自管，對方是承租人
    expect(paperHostRoleOfRule('lease.master_lease')).toBe('party_a'); // 轉租：包租業是出租人，對方是承租人
    expect(paperHostRoleOfRule('lease.self_managed_lessee_master_lessor')).toBe('party_b'); // 包租：包租業是承租人，對方是屋主
    expect(paperHostRoleOfRule('management.managed')).toBe('party_b'); // 委託管理：受託人是乙方，對方是委託人
  });

  it('代管租賃是 null：主辦方不是任何一方的當事人，承租人與屋主都是對方', () => {
    expect(paperHostRoleOfRule('lease.managed')).toBeNull();
  });

  it('不是契約的列與找不到的列沒有值：不支援紙本', () => {
    for (const id of [
      'handover_certificate.self_managed',
      'handover_certificate.managed',
      'handover_certificate.master_lease',
      'handover_certificate.lessee_master_lessor',
      'deposit_settlement.all',
      'deposit_refund_certificate.self_managed',
      'deposit_refund_certificate.managed',
      'deposit_refund_certificate.master_lease',
      'lease.broker',
      'no.such.row',
    ]) {
      expect(paperHostRoleOfRule(id), id).toBeUndefined();
    }
  });

  it('契約類型的列都有明確的值，文件類型的列都沒有：新增列時不會漏填', async () => {
    const { SEQUENCE_RULES } = await import('./rules');
    for (const rule of SEQUENCE_RULES) {
      const isContract = ['lease', 'management', 'letting_mandate'].includes(rule.when.documentType);
      expect(rule.hostRole !== undefined, rule.id).toBe(isContract);
    }
  });
});

// 委託結束時還在簽署中的文件，有沒有哪一種的席位是業者以屋主代理人的身分簽的（#1594，民法第 108 條第 1 項、第 170 條第 1 項）。
// 代理權隨委託結束而消滅；之後以代理人名義簽的，屋主不承認就不生效力。有這種席位的文件，換手時必須停下、由屋主撤回重送。
// 查證的結論是沒有（PR #1718 的留言逐種列出）。這裡把結論釘在規則表上：之後有人替代管租賃案件加一個「業者代屋主」的席位，
// 這個測試會失敗，那時要回頭處理換手時簽署中的那一種文件（ADR-0124 決議 9）。
describe('代管租賃案件的文件沒有業者代屋主簽的席位', () => {
  /** 代管租賃案件適用的列：案件種類含租賃，而且業務類型是代管或沒有限定。 */
  const rows = SEQUENCE_RULES.filter((rule) => rule.when.caseKinds.includes('lease') && (rule.when.businessType ?? 'managed') === 'managed');

  it('適用的列是這四種文件', () => {
    expect(rows.map((rule) => rule.id).sort()).toEqual(['deposit_refund_certificate.managed', 'deposit_settlement.all', 'handover_certificate.managed', 'lease.managed']);
  });

  it('當事人席位只有甲方與乙方各一個，沒有附帶執業人員：屋主與承租人各自簽自己的席位', () => {
    for (const rule of rows) {
      const parties = (rule.seats ?? []).filter((seat) => seat.role !== 'practitioner');
      expect(parties.map((seat) => seat.role).sort(), rule.id).toEqual(['party_a', 'party_b']);
      for (const seat of parties) expect(seat.practitioner, rule.id).toBeUndefined();
    }
  });

  it('執業人員席位的主體是案件的受託人，不是甲方或乙方：業者只以自己的名義簽專任管理人員的章', () => {
    const practitioners = rows.flatMap((rule) => (rule.seats ?? []).filter((seat) => seat.role === 'practitioner').map((seat) => [rule.id, seat.practitioner?.entitySource]));
    expect(practitioners).toEqual([
      ['handover_certificate.managed', 'case_mandatary'],
      ['deposit_refund_certificate.managed', 'case_mandatary'],
    ]);
    // 居間成交時加在租賃契約最後的經紀人，主體是經紀業者自己
    expect(BROKER_APPEND_RULE.seat.practitioner?.entitySource).toBe('broker_entity');
  });

  it('代管租賃契約的甲方由伺服器鎖住：業者不能把屋主席位的 Email 改成自己的人', () => {
    const routing: RoutingFacts = { documentType: 'lease', caseKind: 'lease', businessType: 'managed', brokerMediated: false };
    expect(lockedPartyRolesOf({ contractType: 'lease', routing, hasSourceRequest: true })).toEqual(['party_a']);
  });

  it('紙本簽署：業者不是當事人，屋主的席位要屋主自己確認，業者上傳掃描檔不能代替', () => {
    expect(paperHostRoleOfRule('lease.managed')).toBeNull();
  });
});
