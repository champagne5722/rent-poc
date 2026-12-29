import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { cn } from 'cn';
import { CalendarDaysIcon, CheckCheckIcon, CircleAlertIcon, HouseIcon, LayersIcon, LayoutListIcon, SearchIcon, ShapesIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/reui/official/ui/breadcrumb';
import { Button } from '@/components/reui/official/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/reui/official/ui/dialog';
import { Separator } from '@/components/reui/official/ui/separator';
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger } from '@/components/reui/official/ui/sidebar';
import { TooltipProvider } from '@/components/reui/official/ui/tooltip';
import { board, clock } from './data';
import { Decisions } from './decisions';
import { detailOf, DetailPanel } from './detail';
import { Features } from './features';
import { Overview } from './overview';
import { Palette } from './palette';
import { Key } from './parts';
import { Product } from './product';
import { go, openItem, parse, scopeOf, setParams, useRoute, VIEWS, type ViewKey } from './route';
import { Time } from './time';
import './index.css';

const ICON: Record<ViewKey, React.ReactNode> = { overview: <HouseIcon />, product: <ShapesIcon />, features: <LayoutListIcon />, time: <CalendarDaysIcon />, decisions: <CheckCheckIcon /> };

/** 資料多久沒更新。用看的人當下的時間算，所以自動更新停掉時，這一頁自己會變紅。 */
function useAge(at: string) {
  const [hours, setHours] = useState(() => (Date.now() - Date.parse(at)) / 36e5);
  useEffect(() => {
    const tick = () => setHours((Date.now() - Date.parse(at)) / 36e5);
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [at]);
  return hours;
}

const REREAD_MS = 10 * 60_000;
/** 打開的時候就已經過期：剛讀過，馬上再讀也是同一份。 */
const openedStale = Date.now() - Date.parse(board.takenAt) > board.staleHours * 36e5;

/** 詳情是從哪一列打開的。同一個功能在一頁裡可能出現兩次，所以記元素，不記代號。 */
let opener: HTMLElement | null = null;
document.addEventListener('click', (e) => { const row = (e.target as Element).closest<HTMLElement>('main [data-row]'); if (row && !row.closest('[data-detail]')) opener = row; }, true);
document.addEventListener('keydown', (e) => { const row = (e.target as Element).closest?.<HTMLElement>('main [data-row]'); if (row && e.key === 'Enter') opener = row; }, true);

function closeDetail() {
  const id = parse(window.location.hash).params.get('open');
  setParams({ open: '', full: '' }, { replace: false });
  requestAnimationFrame(() => (opener?.isConnected ? opener : rows().find((r) => r.dataset.row === id))?.focus());
}

/** 詳情開著時換到清單的下一個、上一個。 */
function stepDetail(by: 1 | -1) {
  const list = rows().filter((r) => detailOf(r.dataset.row!));
  const from = list.indexOf(opener!) >= 0 ? list.indexOf(opener!) : list.findIndex((r) => r.dataset.row === parse(window.location.hash).params.get('open'));
  const next = list[from + by];
  if (next) { opener = next; openItem(next.dataset.row!, true); }
}

/** 上下鍵走的列。句子裡夾的小標籤用 Tab 走，不算一列。 */
const rows = () => [...document.querySelectorAll<HTMLElement>('main [data-row]:not([data-aside])')].filter((el) => el.getClientRects().length > 0 && !el.closest('[data-detail]'));

function useKeys(setPalette: (o: boolean) => void, setHelp: (o: boolean) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true); return; }
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[role="dialog"]')) return;
      const el = document.activeElement as HTMLElement | null;
      const typing = el?.matches('input, textarea');
      if (e.key === 'Escape') {
        if (typing) { el!.blur(); return; }
        const { params } = parse(window.location.hash);
        if (params.get('open')) closeDetail();
        return;
      }
      if (typing && e.key !== 'ArrowDown') return;
      if (el?.closest('[role="tablist"], [role="group"], [role="radiogroup"]') && e.key.startsWith('Arrow') && !el.closest('svg')) return;
      // 屋主這條路是橫的，左右鍵也能走
      const across = el?.dataset.row?.startsWith('step-');
      const step = e.key === 'ArrowDown' || e.key === 'j' || (across && e.key === 'ArrowRight') ? 1 : e.key === 'ArrowUp' || e.key === 'k' || (across && e.key === 'ArrowLeft') ? -1 : 0;
      const inDetail = Boolean(el?.closest('[data-detail]'));
      // 在詳情裡，上下鍵留給捲動；j 與 k 換到下一個、上一個
      if (step && !(inDetail && e.key.startsWith('Arrow'))) {
        const list = rows();
        if (!list.length) return;
        e.preventDefault();
        const { params } = parse(window.location.hash);
        const now = list.indexOf(inDetail ? opener! : el!);
        const from = now >= 0 ? now : list.findIndex((r) => r.dataset.row === params.get('open'));
        const next = list[Math.max(0, Math.min(list.length - 1, from < 0 ? 0 : from + step))];
        next.scrollIntoView({ block: 'nearest' });
        if (params.get('open') && detailOf(next.dataset.row!)) { opener = next; openItem(next.dataset.row!, true); } else next.focus();
        return;
      }
      if (e.key === '/') { e.preventDefault(); const box = document.querySelector<HTMLInputElement>('[data-search]'); if (box) box.focus(); else setPalette(true); return; }
      if (e.key === '?') { setHelp(true); return; }
      const view = VIEWS[Number(e.key) - 1];
      if (view) go(view.key);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPalette, setHelp]);
}

const KEYS: [string[], string][] = [[['↑', '↓'], '上下移動'], [['Enter'], '打開詳情'], [['J', 'K'], '詳情開著時換下一個、上一個'], [['Esc'], '關閉詳情，回到原本那一列'], [['/'], '搜尋這一頁'], [['⌘', 'K'], '快速搜尋全部'], [['1', '到', '5'], '切換頁面'], [['?'], '看這張表']];

function App() {
  const { view, params } = useRoute();
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const hours = useAge(board.takenAt);
  const noteHours = useAge(board.note?.at ?? board.takenAt);
  useKeys(setPalette, setHelp);
  const open = params.get('open');
  const label = VIEWS.find((v) => v.key === view)!.label;
  const stale = hours > board.staleHours;
  const scope = scopeOf(params);
  const detail = detailOf(open, scope);
  const full = Boolean(detail) && params.get('full') === '1';
  // 這個分頁開著的時候，檔案可能已經更新過。變過期的那一刻重新讀一次；讀完還是過期的，之後每十分鐘再讀，恢復更新後就會換成新的。
  useEffect(() => {
    if (!stale) return;
    const timer = setTimeout(() => window.location.reload(), openedStale ? REREAD_MS : 0);
    return () => clearTimeout(timer);
  }, [stale]);
  // 詳情把清單擠窄之後，打開它的那一列要留在看得到的地方
  useEffect(() => { if (open) requestAnimationFrame(() => (opener?.isConnected ? opener : rows().find((r) => r.dataset.row === open))?.scrollIntoView({ block: 'nearest', inline: 'nearest' })); }, [open]);
  useEffect(() => { document.title = `${label}｜資產管理系統進度`; document.querySelector('[data-scroll]')?.scrollTo(0, 0); }, [label]);

  return (
    <div data-official="" className="h-svh">
      <TooltipProvider>
        <SidebarProvider className="h-svh overflow-hidden">
          <Sidebar collapsible="icon"><nav aria-label="主選單" className="flex min-h-0 flex-1 flex-col">
            <SidebarHeader>
              <SidebarMenu><SidebarMenuItem><SidebarMenuButton size="lg" onClick={() => go('overview')}><div className="flex aspect-square size-8 items-center justify-center rounded-xl bg-sidebar-primary text-sidebar-primary-foreground"><LayersIcon className="size-4" /></div><div className="grid flex-1 text-left text-sm leading-tight"><span className="truncate font-medium">資產管理系統</span><span className="truncate text-xs">產品進度</span></div></SidebarMenuButton></SidebarMenuItem></SidebarMenu>
            </SidebarHeader>
            <SidebarContent>
              <SidebarGroup><SidebarGroupLabel>看板</SidebarGroupLabel>
                <SidebarMenu>{VIEWS.map((v) => (
                  <SidebarMenuItem key={v.key}><SidebarMenuButton isActive={v.key === view} aria-current={v.key === view ? 'page' : undefined} tooltip={v.label} onClick={() => go(v.key)}>{ICON[v.key]}<span>{v.label}</span></SidebarMenuButton>
                    {v.key === 'overview' && board.needsYou.length > 0 && <SidebarMenuBadge aria-label={`${board.needsYou.length} 件等你決定`}>{board.needsYou.length}</SidebarMenuBadge>}</SidebarMenuItem>))}</SidebarMenu>
              </SidebarGroup>
            </SidebarContent>
            <SidebarFooter>
              <div className="flex flex-col gap-1 px-2 pb-2 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden"><span>資料時間 {clock(board.takenAt)}</span><button type="button" className="min-h-6 w-fit rounded-md underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-foreground/70" onClick={() => setHelp(true)}>鍵盤操作與資料來源</button></div>
            </SidebarFooter>
          </nav></Sidebar>
          <SidebarInset className="min-w-0 overflow-hidden">
            <header className="flex h-16 shrink-0 items-center gap-2 border-b px-4">
              <SidebarTrigger className="-ml-1" aria-label="收合或展開側欄" />
              <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
              <Breadcrumb aria-label="目前位置"><BreadcrumbList>
                <BreadcrumbItem>{detail ? <BreadcrumbLink asChild><button type="button" className="min-h-6 min-w-6" onClick={() => setParams({ open: '', full: '' }, { replace: false })}>{label}</button></BreadcrumbLink> : <BreadcrumbPage>{label}</BreadcrumbPage>}</BreadcrumbItem>
                {detail && <><BreadcrumbSeparator /><BreadcrumbItem><BreadcrumbPage className="max-w-md truncate">{detail.title}</BreadcrumbPage></BreadcrumbItem></>}
              </BreadcrumbList></Breadcrumb>
              <Button variant="outline" className="ml-auto text-muted-foreground" onClick={() => setPalette(true)}><SearchIcon />快速搜尋<Key>⌘K</Key></Button>
            </header>
            <div className="relative flex min-h-0 flex-1">
              {/* 會捲動的區域必須能用鍵盤聚焦 */}
              <div data-scroll role="region" aria-label={label} tabIndex={0} className={cn('min-w-0 overflow-y-auto overscroll-contain outline-none [scrollbar-gutter:stable] focus-visible:ring-2 focus-visible:ring-foreground/70 focus-visible:ring-inset', full ? 'hidden' : detail ? 'w-120 shrink-0' : 'flex-1')}>
                <div className="mx-auto flex max-w-5xl flex-col gap-6 p-6 pb-12">
                  {stale && <Alert variant="destructive"><CircleAlertIcon /><AlertTitle>這一頁已經 {hours < 48 ? `${Math.floor(hours)} 小時` : `${Math.floor(hours / 24)} 天`}沒有更新</AlertTitle><AlertDescription>自動更新可能停了，下面不是現況。請跟土豆姐說。</AlertDescription></Alert>}
                  {board.broken.length > 0 && <Alert variant="destructive"><CircleAlertIcon /><AlertTitle>這次有資料沒讀到，下面不完整</AlertTitle><AlertDescription>讀不到的是{board.broken.map((b) => b.name).join('、')}。寫「待確認」或「還不能」的，可能只是這次讀不到。下一次更新會再讀一遍；隔天還是這樣，再跟土豆姐說。</AlertDescription></Alert>}
                  {view === 'overview' && <Overview open={open} scope={scope} noteHours={noteHours} />}
                  {view === 'product' && <Product params={params} />}
                  {view === 'features' && <Features params={params} scope={scope} />}
                  {view === 'time' && <Time open={open} scope={scope} />}
                  {view === 'decisions' && <Decisions params={params} />}
                </div>
              </div>
              {detail && <DetailPanel id={open!} scope={scope} full={full} onClose={closeDetail} onStep={stepDetail} />}
            </div>
          </SidebarInset>
        </SidebarProvider>
        <Palette open={palette} onOpenChange={setPalette} />
        <Dialog open={help} onOpenChange={setHelp}>
          <DialogContent className="max-h-[85svh] overflow-auto">
            <DialogTitle>鍵盤操作與資料來源</DialogTitle><DialogDescription>每個狀態都由程式從示範站算出來，沒有人能手動改。</DialogDescription>
            <dl className="flex flex-col gap-2 text-sm">{KEYS.map(([k, what]) => <div key={what} className="flex items-center justify-between"><dt>{what}</dt><dd className="flex gap-1">{k.map((x) => <Key key={x}>{x}</Key>)}</dd></div>)}</dl>
            <Separator />
            <ul className="flex flex-col gap-1.5 text-sm">{board.sources.map((s) => <li key={s.name} className="flex justify-between gap-4"><span>{s.name}</span><span className={s.ok ? 'text-muted-foreground' : 'text-destructive'}>{s.ok ? `讀到了 ${clock(s.at)}` : s.error}</span></li>)}</ul>
            {board.problems.length > 0 && <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">{board.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          </DialogContent>
        </Dialog>
      </TooltipProvider>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
