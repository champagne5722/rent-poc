import type { SelectHTMLAttributes } from 'react';
import { controlClass } from './input';
import { cn } from './cn';

// 原生 select：手機會用系統的選單，觸控目標與無障礙都由瀏覽器處理。
export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(controlClass, 'cursor-pointer', className)} {...props} />;
}
