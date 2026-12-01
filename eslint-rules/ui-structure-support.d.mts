import type { Rule } from 'eslint';

export declare function reportWithAllow(
  context: Rule.RuleContext,
  found: { node: unknown; message: string }[],
  ruleLabel: string,
  program: unknown,
): void;
export declare const allowSchema: object[];
export declare function walk(node: unknown, visit: (node: { type: string }) => void): void;
export declare function jsxName(element: unknown): string | null;
export declare function jsxStringAttr(opening: unknown, attrName: string): string | null;
