import { describe, expect, it } from 'vitest';
import { buildCertificateContent, canonicalJson, contentSha256, isContentIntact } from './content';
import { certificateContent, inspectionView, PHOTO_HASHES, SHA_A } from './test-fixtures';
import { CERTIFIABLE_INSPECTION_STATES, isCertifiableInspectionState } from './eligibility';

describe('正規化 JSON', () => {
  it('鍵的順序不影響結果，沒有空白', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[3,{"x":2,"y":1}]},"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it('undefined 的屬性略過，陣列裡的 undefined 當 null；頂層的 undefined 拒絕', () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalJson([undefined, 1])).toBe('[null,1]');
    expect(() => canonicalJson(undefined)).toThrow(TypeError);
  });

  it('資料庫 jsonb 讀回來鍵序不同，雜湊仍然相同', () => {
    const content = certificateContent();
    const reversed = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(reversed)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)]))
          : v;
    const other = reversed(content) as typeof content;
    expect(Object.keys(other)).not.toEqual(Object.keys(content));
    expect(contentSha256(other)).toBe(contentSha256(content));
  });
});

describe('內容快照', () => {
  it('來自點交紀錄：設備逐列、度數、照片雜湊清單、補充紀錄、承租人確認', () => {
    const content = certificateContent('lease');
    expect(content).toMatchObject({
      version: 1,
      caseKind: 'lease',
      caseTitle: '信義路三段 3 樓',
      inspection: { kind: 'move_in', state: 'confirmed', inspectedOn: '2026-12-01', confirmedAt: '2026-12-01T03:30:00.000Z' },
      meters: { electricity: 1234.5, gas: 88, water: null },
    });
    expect(content.rows.map((r) => [r.rowNo, r.name, r.condition])).toEqual([
      [0, '冷氣', '正常'],
      [1, '冰箱', '門把鬆動'],
    ]);
    expect(content.photos.map((p) => [p.id, p.supplementId, p.sha256])).toEqual([
      ['01JPHOTO000000000000000001', null, SHA_A],
      ['01JPHOTO000000000000000002', '01JSUPP0000000000000000001', 'b'.repeat(64)],
    ]);
    expect(content.supplements).toEqual([
      { id: '01JSUPP0000000000000000001', authorSide: 'lessee_side', stance: 'disagree', body: '牆面有一處水漬', createdAt: '2026-12-01T04:00:00.000Z' },
    ]);
    expect(content.confirmations).toEqual([{ relation: 'lessee', confirmedAt: '2026-12-01T03:30:00.000Z' }]);
  });

  it('不放人名與 email：補充紀錄只有作者站在哪一方，承租人確認只有關係', () => {
    const text = canonicalJson(certificateContent());
    expect(text).not.toContain('王大同');
    expect(text).not.toMatch(/@/);
  });

  it('是複本：之後改點交紀錄的物件不影響已組出的快照', () => {
    const view = inspectionView();
    const built = buildCertificateContent({ view, photoHashes: PHOTO_HASHES, caseKind: 'lease', caseTitle: null, generatedAt: '2026-12-02T01:00:00.000Z' });
    if (!built.ok) throw new Error('應該組得出');
    view.record.rows[0].condition = '改過了';
    view.record.meters.gas = 999;
    expect(built.content.rows[0].condition).toBe('正常');
    expect(built.content.meters.gas).toBe(88);
  });

  it('缺任何一張照片的雜湊就整份失敗，列出缺的照片，不得悄悄少一張', () => {
    const partial = new Map([['01JPHOTO000000000000000001', SHA_A]]);
    const built = buildCertificateContent({ view: inspectionView(), photoHashes: partial, caseKind: 'lease', caseTitle: null, generatedAt: '2026-12-02T01:00:00.000Z' });
    expect(built).toEqual({ ok: false, missingPhotoIds: ['01JPHOTO000000000000000002'] });
  });

  it('內容被改動後雜湊不符', () => {
    const content = certificateContent();
    const sha = contentSha256(content);
    expect(isContentIntact(content, sha)).toBe(true);
    const tampered = structuredClone(content);
    tampered.meters.electricity = 1;
    expect(isContentIntact(tampered, sha)).toBe(false);
    expect(isContentIntact(content, 'f'.repeat(64))).toBe(false);
  });
});

describe('能產出證明的點交紀錄狀態（集中的常數）', () => {
  it('已確認與視為完成（MIL-136），草稿與待承租人確認不行', () => {
    expect(CERTIFIABLE_INSPECTION_STATES).toEqual(['confirmed', 'deemed_completed']);
    expect(isCertifiableInspectionState('confirmed')).toBe(true);
    expect(isCertifiableInspectionState('deemed_completed')).toBe(true);
    expect(isCertifiableInspectionState('draft')).toBe(false);
    expect(isCertifiableInspectionState('pending_lessee_confirmation')).toBe(false);
  });
});
