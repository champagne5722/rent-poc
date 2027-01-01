import { useMemo, useState } from 'react';
import { FileTextIcon, FilterIcon, LayersIcon, QuoteIcon, SearchIcon } from 'lucide-react';
import { cn } from 'cn';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/reui/official/ui/dialog';
import { Input } from '@/components/reui/official/ui/input';
import { board, KIND, KINDS, SAID } from './data';
import { haystack, matches } from './features';
import { Key, KindMark } from './parts';
import { go, VIEWS } from './route';

type Hit = { key: string; label: string; more?: string; texts?: string[]; warn?: boolean; group: string; side: string; hay: string; icon: React.ReactNode; run: () => void };
const LIMIT = 8;

/** 快速搜尋：每一件事、功能、頁面、篩選與已定的事一起找，照種類分組。 */
export function Palette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent showCloseButton={false} className="top-24 translate-y-0 gap-0 overflow-hidden p-0 shadow-lg sm:max-w-2xl"><DialogTitle className="sr-only">快速搜尋</DialogTitle><DialogDescription className="sr-only">輸入字，用上下鍵選，按 Enter 打開</DialogDescription><Search done={() => onOpenChange(false)} /></DialogContent></Dialog>;
}

const all: Hit[] = [
  ...board.features.flatMap((f) => f.abilities.map((a) => ({ key: a.id, label: a.name, more: a.text, texts: [a.text, ...a.known, ...a.examples.map((e) => e.text), `屬於「${f.name}」`], warn: a.gate.kind === 'bug' || a.gate.kind === 'broken', group: '每一件事', side: a.gate.brief, hay: haystack(a, f.name), icon: <KindMark kind={a.gate.kind} />, run: () => go('features', { open: a.id, scope: a.scope }) }))),
  ...board.features.map((f) => ({ key: f.id, label: f.name, group: '功能', side: '', hay: f.name.toLowerCase(), icon: <LayersIcon />, run: () => go('features', { open: f.id }) })),
  ...VIEWS.map((v, i) => ({ key: v.key, label: v.label, group: '頁面', side: `${i + 1}`, hay: v.label, icon: <FileTextIcon />, run: () => go(v.key) })),
  ...KINDS.map((k) => ({ key: `only-${k}`, label: `只看「${KIND[k].label}」的`, group: '篩選', side: `${board.scopes.owner.kinds[k]} 件`, hay: KIND[k].label, icon: <FilterIcon />, run: () => go('features', { kind: k, scope: 'owner' }) })),
  ...board.decisions.map((d) => ({ key: d.id, label: d.text, group: '你說過的事', side: SAID[d.state].label, hay: `${d.text} ${d.quote?.text ?? ''}`.toLowerCase(), icon: <QuoteIcon />, run: () => go('decisions', { open: d.id }) })),
];
/** 名字裡有的最前面，其次是那句話裡有的，再來是例子與已知的錯提到的，最後才是只有所屬功能的名字對得上的。 */
function score(h: Hit, word: string) {
  const all = (text: string) => word.split(/\s+/).every((w) => text.toLowerCase().includes(w));
  return all(h.label) ? 3 : all(`${h.label}${h.more ?? ''}`) ? 2 : all(`${h.label}${(h.texts ?? []).slice(0, -1).join('')}`) ? 1 : 0;
}

/** 名字裡沒有這個字時，露出它出現在哪一句，並把那個字標出來：看得出為什麼找到這一筆。 */
function Where({ hit, word }: { hit: Hit; word: string }) {
  const w = word.split(/\s+/).find((x) => x && !hit.label.toLowerCase().includes(x));
  const text = w ? hit.texts?.find((t) => t.toLowerCase().includes(w)) : undefined;
  if (!w || !text) return <span className="min-w-0 flex-1" />;
  const at = text.toLowerCase().indexOf(w); const from = Math.max(0, at - 10);
  return <span className="min-w-0 flex-1 truncate text-muted-foreground">{from > 0 && '…'}{text.slice(from, at)}<mark className="bg-transparent font-medium text-foreground">{text.slice(at, at + w.length)}</mark>{text.slice(at + w.length)}</span>;
}

const START = all.filter((h) => h.group === '頁面' || h.group === '篩選');

function Search({ done }: { done: () => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const word = q.trim().toLowerCase();
  const { hits, more } = useMemo(() => {
    if (!word) return { hits: START, more: 0 };
    const found = all.filter((h) => matches(h.hay, word)).sort((a, b) => score(b, word) - score(a, word));
    const groups = [...new Set(all.map((h) => h.group))].map((g) => found.filter((h) => h.group === g));
    const cut = groups.flatMap((g) => g.slice(0, LIMIT));
    return { hits: cut, more: found.length - cut.length };
  }, [word]);
  const pick = (h?: Hit) => { if (!h) return; done(); h.run(); };
  const move = (n: number) => { setAt(n); document.getElementById(`hit-${n}`)?.scrollIntoView({ block: 'nearest' }); };
  return (
    <>
      <div className="relative border-b"><SearchIcon aria-hidden="true" className="absolute top-4 left-4 size-4 text-muted-foreground" /><Input autoFocus role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={hits[at] ? `hit-${at}` : undefined} aria-label="快速搜尋" placeholder="找一件事、功能、決定或頁面，例如：提早搬走" value={q}
        onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (hits.length) move((at + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length); }
          if (e.key === 'Enter') { e.preventDefault(); pick(hits[at]); }
        }} className="h-12 rounded-none border-0 bg-transparent pr-4 pl-11 text-base focus-visible:ring-0" /></div>
      <div id="palette-list" role="listbox" aria-label="搜尋結果" className={cn('max-h-[60svh] overflow-y-auto p-2', !hits.length && 'hidden')}>
        {/* 鍵盤操作由上面的輸入框負責（combobox 的做法），這裡只接滑鼠 */}
        {[...new Set(hits.map((h) => h.group))].map((g) => (
          <div key={g} role="group" aria-label={g}><p aria-hidden="true" className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">{g}</p>
            {hits.map((h, i) => h.group === g && <div key={h.key} id={`hit-${i}`} role="option" aria-selected={i === at} onMouseMove={() => i !== at && setAt(i)} onClick={() => pick(h)} className={cn('flex h-9 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm [&>svg]:size-4 [&>svg]:shrink-0', i === at && 'bg-muted')}>{h.icon}{h.texts ? <><span className="w-40 shrink-0 truncate" title={h.more}>{h.label}</span><Where hit={h} word={word} /></> : <span className="min-w-0 flex-1 truncate">{h.label}</span>}{h.side && <span className={cn('w-24 shrink-0 truncate text-right', h.warn ? 'text-warning' : 'text-muted-foreground')}>{h.side}</span>}</div>)}</div>))}
      </div>
      <p role="status" className={cn('border-t px-4 py-2.5 text-xs text-muted-foreground', hits.length && !more && 'sr-only')}>{hits.length ? more ? `還有 ${more} 個，再多打一個字` : `找到 ${hits.length} 個` : '找不到。換一個字試試。'}</p>
      <div className="flex gap-4 border-t px-4 py-2.5 text-sm text-muted-foreground"><span className="flex items-center gap-1"><Key>↑</Key><Key>↓</Key>選</span><span className="flex items-center gap-1"><Key>Enter</Key>打開</span><span className="flex items-center gap-1"><Key>Esc</Key>關閉</span></div>
    </>
  );
}
