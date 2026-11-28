import type { PropertyAnchor, PropertyGroup, PropertyGroupUnit, PropertyOwnership, Registration, RegistrationDetail, RegistrationStep } from '@/lib/types';

// 登錄申請與物件畫面的測試資料（MIL-221）。只給 *.test.ts 用。

export const KEYED_ANCHOR: PropertyAnchor = {
  city_code: 'A',
  town_code: '02',
  section_code: '0021',
  building_no: '01234',
  sub_no: '000',
  city_name: '臺北市',
  town_name: '大安區',
  section_name: '龍泉 一',
  latitude: null,
  longitude: null,
};

export const NO_KEY_ANCHOR: PropertyAnchor = { ...KEYED_ANCHOR, building_no: null, sub_no: null };

export function registration(id: string, step: RegistrationStep, overrides: Partial<Registration> = {}): Registration {
  return {
    id,
    rental_unit_id: `ru-${id}`,
    unit: null,
    archived_at: null,
    anchor: KEYED_ANCHOR,
    verification_status: step === 'failed' ? 'failed' : 'pending_verification',
    stage: 'registration',
    source: null,
    step,
    name: `大安區溫馨兩房 ${id}`,
    address: '台北市大安區和平東路二段 100 號 3 樓',
    type: '整層住家',
    size: 20,
    default_rent: 30000,
    note: '',
    equipment: [],
    created_at: '2026-11-28T02:00:00.000Z',
    updated_at: null,
    ...overrides,
  };
}

export function ownership(id: string, step: RegistrationStep, overrides: Partial<PropertyOwnership> = {}): PropertyOwnership {
  return {
    property_id: id,
    verification_status: step === 'failed' ? 'failed' : 'pending_verification',
    node_status: step === 'awaiting_transcript' ? null : step === 'failed' ? 'failed' : 'pending_verification',
    messages: step === 'failed' ? ['謄本的建號與你填的建號不符'] : step === 'under_review' ? ['文件已送出，等待平台核對'] : [],
    verified_note: null,
    checked_at: null,
    holder_masked: null,
    submission: null,
    submission_count: 0,
    has_key: true,
    can_submit: step !== 'under_review',
    consent: { notice_type: 'transcript', version: 1, title: '謄本與身分證件的個資告知', text: '個資告知全文', agreed: true },
    ...overrides,
  };
}

export function registrationDetail(id: string, step: RegistrationStep, overrides: Partial<RegistrationDetail> = {}): RegistrationDetail {
  return { ...registration(id, step), ownership: ownership(id, step), ...overrides };
}

function unit(id: string, overrides: Partial<PropertyGroupUnit> = {}): PropertyGroupUnit {
  return {
    id,
    rental_unit_id: `ru-${id}`,
    unit: { suffix: '0000', label: null, floor: null, unit_type: 'whole', status: 'active', display_code: `F18-${id}` },
    archived_at: null,
    source: null,
    name: `物件 ${id}`,
    address: '台北市大安區和平東路二段 100 號 3 樓',
    type: '整層住家',
    size: null,
    default_rent: null,
    note: '',
    equipment: [],
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: null,
    ...overrides,
  };
}

export function propertyGroup(id: string, stage: 'property' | 'ownership_changed'): PropertyGroup {
  return {
    id,
    // 所有權已變更的物件，核對狀態仍是待核對：畫面不能用它判斷
    verification_status: stage === 'property' ? 'verified' : 'pending_verification',
    stage,
    source: null,
    anchor: KEYED_ANCHOR,
    address: '台北市大安區和平東路二段 100 號 3 樓',
    units: [unit(id)],
  };
}
