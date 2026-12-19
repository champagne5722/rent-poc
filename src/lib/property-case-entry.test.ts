import { describe, expect, it } from 'vitest';
import { PROPERTY_NOT_VERIFIED_CODE } from './ownership/gate';
import {
  createCaseLabel,
  creationBlockedNext,
  newCaseBody,
  newCaseDialogHref,
  newCaseHref,
  orderedCaseKinds,
  parseNewCaseParams,
} from './property-case-entry';

const ID = '01JD3X7Z5K8M2N4P6Q8R0S2T4V';

describe('newCaseHref 與 parseNewCaseParams', () => {
  it('組出的網址能被解析回原本的參數', () => {
    for (const kind of ['lease', 'master_lease', 'sublease'] as const) {
      const href = newCaseHref(ID, kind);
      expect(href).toBe(`/contracts/new?property=${ID}&kind=${kind}`);
      const query = new URL(href, 'http://localhost').searchParams;
      expect(parseNewCaseParams({ property: query.get('property') ?? undefined, kind: query.get('kind') ?? undefined })).toEqual({
        propertyId: ID,
        kind,
      });
    }
  });

  it('沒帶參數回 null', () => {
    expect(parseNewCaseParams({})).toBeNull();
    expect(parseNewCaseParams({ property: ID })).toBeNull();
    expect(parseNewCaseParams({ kind: 'lease' })).toBeNull();
  });

  it('物件 ID 格式錯誤回 null', () => {
    expect(parseNewCaseParams({ property: 'not-a-ulid', kind: 'lease' })).toBeNull();
    expect(parseNewCaseParams({ property: '', kind: 'lease' })).toBeNull();
  });

  it('案件種類不認得回 null，含委託管理案件（它不綁單一物件）', () => {
    expect(parseNewCaseParams({ property: ID, kind: 'management' })).toBeNull();
    expect(parseNewCaseParams({ property: ID, kind: 'unknown' })).toBeNull();
    expect(parseNewCaseParams({ property: ID, kind: '' })).toBeNull();
  });

  it('參數重複時取第一個', () => {
    expect(parseNewCaseParams({ property: [ID, 'x'], kind: ['sublease', 'lease'] })).toEqual({ propertyId: ID, kind: 'sublease' });
  });
});

describe('newCaseDialogHref（#948）', () => {
  it('開到資產詳情的案件分頁並開建立對話框；有來源申請時帶 request', () => {
    expect(newCaseDialogHref(ID, 'master_lease', 'R1')).toBe(`/properties/${ID}?tab=cases&create=master_lease&request=R1`);
    expect(newCaseDialogHref(ID, 'lease')).toBe(`/properties/${ID}?tab=cases&create=lease`);
  });
  it('申請只給需要來源申請的種類', () => {
    expect(newCaseDialogHref(ID, 'sublease', 'R1')).not.toContain('request=');
    expect(newCaseDialogHref(ID, 'letting_mandate', 'R1')).toContain('request=R1');
  });
});

describe('newCaseBody：委託管理與委託租賃（#948）', () => {
  const RID = '01JD3X7Z5K8M2N4P6Q8R0S2T4W';
  const UID = '01JD3X7Z5K8M2N4P6Q8R0S2T4X';
  it('委託管理：只送案件種類與來源申請，不帶物件', () => {
    expect(newCaseBody({ kind: 'management', requestId: RID })).toEqual({ case_kind: 'management', request_id: RID });
  });
  it('委託租賃：送來源申請與租賃單位；沒有單位時不送', () => {
    expect(newCaseBody({ kind: 'letting_mandate', requestId: RID, rentalUnitId: UID })).toEqual({ case_kind: 'letting_mandate', request_id: RID, rental_unit_id: UID });
    expect(newCaseBody({ kind: 'letting_mandate', requestId: RID })).toEqual({ case_kind: 'letting_mandate', request_id: RID });
  });
  it('租賃、轉租不送申請與租賃單位', () => {
    expect(newCaseBody({ propertyId: ID, kind: 'lease', requestId: RID, rentalUnitId: UID })).toEqual({ property_id: ID, case_kind: 'lease' });
  });
});

describe('createCaseLabel', () => {
  it('用案件種類的法定名稱', () => {
    expect(createCaseLabel('lease')).toBe('建立租賃案件');
    expect(createCaseLabel('master_lease')).toBe('建立包租案件');
    expect(createCaseLabel('sublease')).toBe('建立轉租案件');
  });
});

describe('orderedCaseKinds', () => {
  it('依租賃、包租、轉租的固定順序，忽略不認得的值', () => {
    expect(orderedCaseKinds(['sublease', 'lease'])).toEqual(['lease', 'sublease']);
    expect(orderedCaseKinds([])).toEqual([]);
  });
});

describe('creationBlockedNext', () => {
  it('未核對連到物件詳情', () => {
    expect(creationBlockedNext(PROPERTY_NOT_VERIFIED_CODE, ID)).toEqual({ href: `/properties/${ID}`, label: '查看物件的核對狀態' });
  });

  it('沒有可簽章的專任管理人員連到執業主體頁', () => {
    expect(creationBlockedNext('no_signable_manager', ID).href).toBe('/practice');
    expect(creationBlockedNext('practice_entity_not_verified', ID).href).toBe('/practice');
  });

  it('組織種類不符回物件列表', () => {
    expect(creationBlockedNext('host_org_not_allowed', ID).href).toBe('/properties');
  });

  it('沒有碼或不認得的碼，回到這個物件的詳情', () => {
    expect(creationBlockedNext(undefined, ID).href).toBe(`/properties/${ID}`);
    expect(creationBlockedNext('something_else', ID).href).toBe(`/properties/${ID}`);
  });

  it('轉租沒有有效的包租案件（#947）：去這件資產的案件分頁', () => {
    expect(creationBlockedNext('no_valid_master_lease', ID)).toEqual({ href: `/properties/${ID}?tab=cases`, label: '查看這件資產的案件' });
  });

  it('連結文字不含錯誤碼', () => {
    for (const code of [PROPERTY_NOT_VERIFIED_CODE, 'no_signable_manager', 'host_org_not_allowed', 'no_valid_master_lease', undefined]) {
      expect(creationBlockedNext(code, ID).label).not.toMatch(/[a-z]+_[a-z_]+/);
    }
  });
});

const REQUEST_ID = '01JD3X7Z5K8M2N4P6Q8R0S2T4W';

describe('包租案件的來源申請（MIL-210 畫面段）', () => {
  it('包租案件帶 request：網址含申請 ID，解析回來是同一個值', () => {
    const href = newCaseHref(ID, 'master_lease', REQUEST_ID);
    expect(href).toBe(`/contracts/new?property=${ID}&kind=master_lease&request=${REQUEST_ID}`);
    const query = new URL(href, 'http://localhost').searchParams;
    expect(parseNewCaseParams({ property: query.get('property') ?? undefined, kind: query.get('kind') ?? undefined, request: query.get('request') ?? undefined })).toEqual({
      propertyId: ID,
      kind: 'master_lease',
      requestId: REQUEST_ID,
    });
  });

  it('租賃與轉租案件不帶 request，網址與解析都忽略它', () => {
    for (const kind of ['lease', 'sublease'] as const) {
      expect(newCaseHref(ID, kind, REQUEST_ID)).toBe(`/contracts/new?property=${ID}&kind=${kind}`);
      expect(parseNewCaseParams({ property: ID, kind, request: REQUEST_ID })).toEqual({ propertyId: ID, kind });
    }
  });

  it('沒帶或格式錯誤的 request 當作沒帶，由伺服端回 409', () => {
    expect(newCaseHref(ID, 'master_lease')).toBe(`/contracts/new?property=${ID}&kind=master_lease`);
    expect(parseNewCaseParams({ property: ID, kind: 'master_lease' })).toEqual({ propertyId: ID, kind: 'master_lease' });
    expect(parseNewCaseParams({ property: ID, kind: 'master_lease', request: 'not-a-ulid' })).toEqual({ propertyId: ID, kind: 'master_lease' });
  });

  // 「從申請建立包租案件必須帶 request_id」的業務規則由這條與 API 的 contracts.case-kind.route.test.ts 守住。
  // 舊精靈（NewContractWizard）與它的原始碼斷言在 #903 移除，#948 在新版建立入口接回時，必須改用 newCaseBody 並補元件測試。
  it('精靈送出的 body：包租案件帶 request_id，其他案件種類沒有', () => {
    expect(newCaseBody({ propertyId: ID, kind: 'master_lease', requestId: REQUEST_ID })).toEqual({
      property_id: ID,
      case_kind: 'master_lease',
      request_id: REQUEST_ID,
    });
    expect(newCaseBody({ propertyId: ID, kind: 'lease', requestId: REQUEST_ID })).toEqual({
      property_id: ID,
      case_kind: 'lease',
    });
    expect(newCaseBody({ propertyId: ID, kind: 'master_lease' })).not.toHaveProperty('request_id');
  });

  it('source_request_invalid 與 request_principal_unavailable：有申請 ID 時，下一步是回到申請', () => {
    for (const code of ['source_request_invalid', 'request_principal_unavailable']) {
      expect(creationBlockedNext(code, ID, REQUEST_ID)).toEqual({ href: `/requests/${REQUEST_ID}`, label: '回到申請' });
    }
    // 沒有申請 ID 時沿用預設：回到物件詳情
    expect(creationBlockedNext('source_request_invalid', ID).href).toBe(`/properties/${ID}`);
    // 其餘的碼不受影響
    expect(creationBlockedNext('no_signable_manager', ID, REQUEST_ID).href).toBe('/practice');
  });
});
