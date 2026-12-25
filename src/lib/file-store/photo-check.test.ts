// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { checkPhotoFile, PHOTO_MAX_BYTES } from './photo-check';

// 上傳前的照片檢查（MIL-135）：類型、空檔與大小上限。伺服器看檔頭的檢查在 photo-upload.test.ts。

describe('checkPhotoFile', () => {
  it('接受 JPEG 與 PNG', () => {
    expect(checkPhotoFile({ type: 'image/jpeg', size: 100 })).toBeNull();
    expect(checkPhotoFile({ type: 'image/png', size: PHOTO_MAX_BYTES })).toBeNull();
  });

  it('拒絕其他類型、空檔與超過 10 MB', () => {
    expect(checkPhotoFile({ type: 'image/gif', size: 100 })).toContain('JPEG 與 PNG');
    expect(checkPhotoFile({ type: 'image/jpeg', size: 0 })).toContain('空');
    expect(checkPhotoFile({ type: 'image/jpeg', size: PHOTO_MAX_BYTES + 1 })).toContain('10 MB');
  });
});
