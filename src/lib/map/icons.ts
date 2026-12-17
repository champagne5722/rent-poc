// 地圖上的圖標（#821）。線條取自 lucide，和前台其他圖示同一套。不用捷運公司的商標。
import { MAP_COLORS } from './constants';

const SIZE = 56;

const ICONS: Record<string, { color: string; paths: string[] }> = {
  // lucide train-front
  station: {
    color: MAP_COLORS.station,
    paths: ['M8 3.1V7a4 4 0 0 0 8 0V3.1', 'M9 15l-1-1', 'M15 15l1-1', 'M9 19c-2.8 0-5-2.2-5-5v-4a8 8 0 0 1 16 0v4c0 2.8-2.2 5-5 5Z', 'M8 19l-2 3', 'M16 19l2 3'],
  },
  // lucide shopping-bag
  shop: { color: MAP_COLORS.label, paths: ['M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z', 'M3 6h18', 'M16 10a4 4 0 0 1-8 0'] },
  // lucide plus
  hospital: { color: MAP_COLORS.label, paths: ['M12 5v14', 'M5 12h14'] },
  // lucide graduation-cap
  university: { color: MAP_COLORS.label, paths: ['M22 10 12 5 2 10l10 5 10-5Z', 'M6 12v5c3 3 9 3 12 0v-5'] },
  // 針葉樹
  park: { color: MAP_COLORS.park, paths: ['M12 22V14', 'M12 2 5 14h14Z'] },
};

/** 畫出全部圖標，像素比是 2。只能在瀏覽器呼叫。 */
export function drawMapIcons(): { name: string; image: ImageData }[] {
  return Object.entries(ICONS).map(([name, { color, paths }]) => {
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('這個瀏覽器不能畫圖標');
    const box = (inset: number, radius: number, fill: string) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.roundRect(inset, inset, SIZE - inset * 2, SIZE - inset * 2, radius);
      ctx.fill();
    };
    box(0, 16, MAP_COLORS.halo);
    box(4, 13, color);
    ctx.translate(11, 11);
    ctx.scale(34 / 24, 34 / 24);
    ctx.strokeStyle = MAP_COLORS.halo;
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const p of paths) ctx.stroke(new Path2D(p));
    return { name, image: ctx.getImageData(0, 0, SIZE, SIZE) };
  });
}
