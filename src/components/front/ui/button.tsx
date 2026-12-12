import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from './cn';

// shadcn/ui 的 Button，改成前台 token。一個畫面只放一顆 primary（front-site-ui 的 D5）。
// 沒有 asChild：要做成連結時，把 buttonVariants 的類別放在 <a> 或 <Link> 上。
export const buttonVariants = cva(
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-5 text-base font-medium whitespace-nowrap transition-[transform,background-color,border-color] duration-150 ease-out motion-safe:active:translate-y-px motion-safe:hover:-translate-y-px disabled:pointer-events-none disabled:opacity-60 cursor-pointer',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground hover:bg-primary-hover',
        outline: 'border border-border bg-background text-foreground hover:bg-accent',
        ghost: 'text-foreground hover:bg-accent',
      },
      size: {
        default: 'h-11',
        lg: 'h-12 px-6',
      },
    },
    defaultVariants: { variant: 'primary', size: 'default' },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
