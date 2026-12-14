declare module '../../extension/merge.js' {
  export function planReconcile(input: any): any;
  export function pushIsEmpty(push: any): boolean;
  export function normalizeUrl(url: string): string;
  export const ROOT_BROWSER_IDS: Record<string, string>;
}
