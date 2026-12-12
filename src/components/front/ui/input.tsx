import type { InputHTMLAttributes } from 'react';
import { cn } from './cn';

export const controlClass =
  'block min-h-11 w-full rounded-control border border-border bg-background px-3 text-base text-foreground placeholder:text-muted-foreground aria-[invalid=true]:border-destructive';

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(controlClass, className)} {...props} />;
}
