import type { Rule } from 'eslint';

declare const rule: Rule.RuleModule;
export const KNOWN_CLASS_CONSTANTS: Readonly<Record<string, Readonly<Record<string, string>>>>;
export default rule;
