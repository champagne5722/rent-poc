import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** 合併 Tailwind 類別，後面的蓋過前面的。shadcn/ui 與 ReUI 元件的慣用寫法（#778）。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
