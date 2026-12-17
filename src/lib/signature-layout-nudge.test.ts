import { describe, expect, it } from 'vitest';
import { MIN_FIELD_SIZE, NUDGE_STEP, moveRect, resizeRect, type Rect } from './signature-layout';

const mid: Rect = { x: 0.3, y: 0.4, w: 0.3, h: 0.06 };

describe('moveRect（按鈕移動，WCAG 2.5.7）', () => {
  it('四個方向各移一步，寬高不變', () => {
    expect(moveRect(mid, 'left')).toEqual({ ...mid, x: expect.closeTo(mid.x - NUDGE_STEP.x, 9) });
    expect(moveRect(mid, 'right')).toEqual({ ...mid, x: expect.closeTo(mid.x + NUDGE_STEP.x, 9) });
    expect(moveRect(mid, 'up')).toEqual({ ...mid, y: expect.closeTo(mid.y - NUDGE_STEP.y, 9) });
    expect(moveRect(mid, 'down')).toEqual({ ...mid, y: expect.closeTo(mid.y + NUDGE_STEP.y, 9) });
  });

  it('已到頁緣時停在頁緣，不出錯、不出界', () => {
    expect(moveRect({ ...mid, x: 0 }, 'left').x).toBe(0);
    expect(moveRect({ ...mid, y: 0 }, 'up').y).toBe(0);
    expect(moveRect({ ...mid, x: 1 - mid.w }, 'right').x).toBeCloseTo(1 - mid.w, 9);
    expect(moveRect({ ...mid, y: 1 - mid.h }, 'down').y).toBeCloseTo(1 - mid.h, 9);
  });

  it('離頁緣不足一步時貼到頁緣，不超過', () => {
    expect(moveRect({ ...mid, x: NUDGE_STEP.x / 2 }, 'left').x).toBe(0);
  });

  it('不經過吸附：連按同一方向，每次都剛好一步', () => {
    let rect = mid;
    for (let i = 0; i < 5; i++) rect = moveRect(rect, 'right');
    expect(rect.x).toBeCloseTo(mid.x + 5 * NUDGE_STEP.x, 9);
  });
});

describe('resizeRect（按鈕調整大小）', () => {
  it('加寬、加高各增加一步，位置不變', () => {
    expect(resizeRect(mid, 'wider')).toEqual({ ...mid, w: expect.closeTo(mid.w + NUDGE_STEP.x, 9) });
    expect(resizeRect(mid, 'taller')).toEqual({ ...mid, h: expect.closeTo(mid.h + NUDGE_STEP.y, 9) });
  });

  it('縮窄、縮短各減少一步，位置不變', () => {
    expect(resizeRect(mid, 'narrower')).toEqual({ ...mid, w: expect.closeTo(mid.w - NUDGE_STEP.x, 9) });
    expect(resizeRect(mid, 'shorter')).toEqual({ ...mid, h: expect.closeTo(mid.h - NUDGE_STEP.y, 9) });
  });

  it('縮到下限就停住，下限大於一次縮放的步長', () => {
    expect(MIN_FIELD_SIZE.w).toBeGreaterThan(NUDGE_STEP.x);
    expect(MIN_FIELD_SIZE.h).toBeGreaterThan(NUDGE_STEP.y);
    let rect: Rect = mid;
    for (let i = 0; i < 200; i++) rect = resizeRect(resizeRect(rect, 'narrower'), 'shorter');
    expect(rect.w).toBeGreaterThanOrEqual(MIN_FIELD_SIZE.w - 1e-9);
    expect(rect.h).toBeGreaterThanOrEqual(MIN_FIELD_SIZE.h - 1e-9);
    expect(rect.w).toBeLessThan(MIN_FIELD_SIZE.w + NUDGE_STEP.x);
  });

  it('本來就比下限小的舊框，縮小不再變小，但也不會被撐大', () => {
    const tiny: Rect = { x: 0.2, y: 0.2, w: MIN_FIELD_SIZE.w / 2, h: MIN_FIELD_SIZE.h / 2 };
    expect(resizeRect(tiny, 'narrower')).toEqual(tiny);
    expect(resizeRect(tiny, 'shorter')).toEqual(tiny);
  });

  it('加寬碰到右頁緣時框留在頁內', () => {
    const edge: Rect = { x: 1 - mid.w, y: 0.4, w: mid.w, h: mid.h };
    const next = resizeRect(edge, 'wider');
    expect(next.x + next.w).toBeLessThanOrEqual(1 + 1e-9);
    expect(next.w).toBeGreaterThan(edge.w);
  });

  it('滿版寬度時再加寬不出錯，維持滿版', () => {
    const full: Rect = { x: 0, y: 0.4, w: 1, h: mid.h };
    expect(resizeRect(full, 'wider')).toEqual(full);
    expect(resizeRect({ ...full, h: 1, w: 0.3 }, 'taller').h).toBe(1);
  });
});
