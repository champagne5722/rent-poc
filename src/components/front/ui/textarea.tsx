import type { TextareaHTMLAttributes } from 'react';
import { controlClass } from './input';
import { cn } from './cn';

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(controlClass, 'py-2 leading-relaxed', className)} {...props} />;
}
