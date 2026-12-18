// 唯一的標籤元件：目標、Phase、圖種、規格進度、票號、ADR 都用它，樣式只在這裡定。
import type { ReactNode } from "react"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

type Props = { tone?: string; children: ReactNode; href?: string; mono?: boolean; title?: string; className?: string }

export function Tag({ tone, children, href, mono, title, className }: Props) {
  const body = <>{tone && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: tone }} />}{children}</>
  const cls = cn("h-5 gap-1.5 rounded-full px-2 text-xs font-normal text-muted-foreground", mono && "font-mono", href && "hover:border-foreground/30 hover:text-foreground", className)
  if (!href) return <Badge variant="outline" title={title} className={cls}>{body}</Badge>
  const external = /^https?:/.test(href)
  return <Badge asChild variant="outline" className={cls}><a href={href} title={title} {...(external ? { target: "_blank", rel: "noopener" } : {})}>{body}</a></Badge>
}
