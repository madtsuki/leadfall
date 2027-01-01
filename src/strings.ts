import en from '../data/strings/en.json';

export const S = en;
export const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k]));
