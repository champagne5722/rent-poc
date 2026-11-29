import { describe, expect, it } from 'vitest';
import { isSourceLocked, masterLeaseRequestId, SOURCE_LOCKED_NOTE, sourceHref, sourceTagText } from './source-display';

// 物件列與租賃單位列的來源標示（MIL-210 畫面段）。標籤只寫申請的法定名稱，不寫屋主。

const REQUEST_ID = '01JD3X7Z5K8M2N4P6Q8R0S2T4V';

describe('來源標籤', () => {
  it('委託管理申請與住宅包租申請各有固定的文字', () => {
    expect(sourceTagText({ request_id: REQUEST_ID, kind: 'management' })).toBe('來自委託管理申請');
    expect(sourceTagText({ request_id: REQUEST_ID, kind: 'master_lease' })).toBe('來自住宅包租申請');
  });

  it('自己登錄的物件沒有標籤', () => {
    expect(sourceTagText(null)).toBeNull();
  });

  it('標籤文字不出現屋主', () => {
    for (const kind of ['management', 'master_lease'] as const) expect(sourceTagText({ request_id: REQUEST_ID, kind })).not.toContain('屋主');
    expect(SOURCE_LOCKED_NOTE).toBe('這是業者因屋主的申請持有的物件，不能修改');
  });

  it('標籤連到業者自己的申請詳情', () => {
    expect(sourceHref({ request_id: REQUEST_ID, kind: 'management' })).toBe(`/requests/${REQUEST_ID}`);
  });
});

describe('有來源的列', () => {
  it('唯讀：有來源就鎖住，沒有來源不鎖', () => {
    expect(isSourceLocked({ request_id: REQUEST_ID, kind: 'management' })).toBe(true);
    expect(isSourceLocked(null)).toBe(false);
  });

  it('只有住宅包租申請的列要在建包租案件時帶申請 ID', () => {
    expect(masterLeaseRequestId({ request_id: REQUEST_ID, kind: 'master_lease' })).toBe(REQUEST_ID);
    expect(masterLeaseRequestId({ request_id: REQUEST_ID, kind: 'management' })).toBeUndefined();
    expect(masterLeaseRequestId(null)).toBeUndefined();
  });
});
