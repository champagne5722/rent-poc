import { describe, expect, it } from 'vitest';
import rule from './ds-prototype-style.mjs';
import { lintWith } from './ui-structure-lint';

const IMPORT = `import { Alert } from '@/components/reui/official/ui/alert'; import { Button } from '@/components/reui/official/ui/button'; import { FieldGroup } from '@/components/reui/official/ui/field'; import { Skeleton } from '@/components/reui/official/ui/skeleton';\n`;
const lint = (code: string, options = {}) => lintWith('ds-prototype-style', rule, IMPORT + code, options).map((m) => m.message);

describe('rent/ds-prototype-style（#1709）', () => {
  it('只排版、用 variant 與 size 時沒有訊息', () => {
    const code = `const a = <Button variant="outline" size="sm" className="w-full self-start text-right tabular-nums sm:hidden" />;
      const b = <Alert variant="destructive" className="flex min-w-0 basis-60 flex-wrap gap-2 overflow-y-auto max-h-svh" />;
      const c = <h2 className="text-base font-medium text-muted-foreground">待辦</h2>; const d = <FieldGroup data-slot="checkbox-group" />; const e = <Skeleton className="h-8 w-1/2" />;`;
    expect(lint(code, { own: true })).toEqual([]);
  });

  describe('故意改壞時失敗', () => {
    const own = { own: true };
    it.each([
      ['官方按鈕改底色', '<Button className="bg-muted" />', 'bg-muted'],
      ['官方按鈕改圓角', '<Button className="rounded-none" />', 'rounded-none'],
      ['官方按鈕加陰影', '<Button className="hover:shadow-lg" />', 'hover:shadow-lg'],
      ['官方按鈕改字級', '<Button className="text-lg" />', 'text-lg'],
      ['官方按鈕改字色', '<Button className="text-destructive" />', 'text-destructive'],
      ['官方按鈕改字重', '<Button className="font-bold" />', 'font-bold'],
      ['官方按鈕改高度', '<Button className="h-12" />', 'h-12'],
      ['官方按鈕改內距', '<Button className="sm:px-8" />', 'sm:px-8'],
      ['條件式裡的類別', '<Button className={on ? "border-primary" : undefined} />', 'border-primary'],
      ['樣板字串裡的類別', '<Button className={`flex ${x} bg-card`} />', 'bg-card'],
      ['換掉官方元件的 data-slot', '<Alert data-slot="result" />', 'data-slot'],
      ['<style> 標籤', '<style>{css}</style>', '<style>'],
      ['dangerouslySetInnerHTML', '<div dangerouslySetInnerHTML={{ __html: x }} />', 'dangerouslySetInnerHTML'],
      ['展開傳進 style', '<div {...{ style: { width: 3 } }} />', '物件裡的 style'],
    ])('%s', (_name, jsx, part) => {
      const messages = lint(`const a = ${jsx};`);
      expect(messages.length).toBeGreaterThan(0);
      expect(messages[0]).toContain(part);
      expect(messages[0]).toContain('改法');
    });

    it.each([
      ["createElement('div', { style: s });", '物件裡的 style'],
      ["ref.current.style.width = w;", '直接改元素的 style'],
      ["ref.current['style'].width = w;", '直接改元素的 style'],
      ["el.setAttribute('style', s);", "setAttribute('style')"],
      ["import './mine.css';", '匯入樣式檔'],
    ])('不經 style 屬性的寫法：%s', (code, part) => {
      expect(lint(code).join()).toContain(part);
    });

    it.each(['bg-card p-4', 'rounded-xl', 'shadow', 'border', 'divide-y', 'opacity-50', 'text-3xl', 'font-bold', 'tracking-wide', 'leading-8', 'text-primary'])('own：自己的元素寫外觀「%s」', (cls) => {
      expect(lint(`const cls = '${cls}';`, own)).toHaveLength(1);
      expect(lint(`const a = <div className="${cls}" />;`, own)).toHaveLength(1);
      // 沒有 own 的資料夾（既有的編輯器）不管自己的元素
      expect(lint(`const a = <div className="${cls}" />;`)).toEqual([]);
    });
  });

  it('放行名單只放行列出的類別', () => {
    expect(lint('const a = <Button className="px-1" />;', { allow: ['px-1'] })).toEqual([]);
    expect(lint('const a = <Button className="px-1 bg-card" />;', { allow: ['px-1'] })).toHaveLength(1);
  });
});
