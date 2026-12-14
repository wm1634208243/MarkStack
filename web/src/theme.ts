export type ThemeTokens = {
  id: string;
  name: string;
  appearance: 'light' | 'dark';
  accent: string;
  background: string;
  sidebar: string;
  text: string;
  radius: number;
  fontSize: number;
  custom?: boolean;
};

export const BUILTIN_THEMES: ThemeTokens[] = [
  { id: 'macos-light', name: 'macOS 浅色', appearance: 'light', accent: '#007aff', background: '#c5d0de', sidebar: '#f3f6fb', text: '#1d1d1f', radius: 18, fontSize: 14 },
  { id: 'macos-dark', name: 'macOS 深色', appearance: 'dark', accent: '#0a84ff', background: '#1a2333', sidebar: '#2c3548', text: '#f5f5f7', radius: 18, fontSize: 14 },
  { id: 'paper', name: '宣纸', appearance: 'light', accent: '#9a3412', background: '#f4efe6', sidebar: '#ebe4d4', text: '#2a241c', radius: 16, fontSize: 15 },
  { id: 'graphite', name: '石墨', appearance: 'dark', accent: '#8b9cff', background: '#121417', sidebar: '#1c1f26', text: '#e7e9ee', radius: 8, fontSize: 14 },
  { id: 'pine', name: '松绿', appearance: 'light', accent: '#1f7a4d', background: '#e7f0ea', sidebar: '#dce8e1', text: '#173026', radius: 14, fontSize: 15 },
  { id: 'dusk', name: '暮色', appearance: 'dark', accent: '#c084fc', background: '#1a1424', sidebar: '#271c36', text: '#f6eefe', radius: 18, fontSize: 15 },
];

export function themeById(id: string, custom: ThemeTokens[]) {
  if (id === 'system') return null;
  return custom.find((theme) => theme.id === id) || BUILTIN_THEMES.find((theme) => theme.id === id) || null;
}

export function resolveTheme(id: string, custom: ThemeTokens[], systemDark: boolean) {
  if (id === 'system') return systemDark ? BUILTIN_THEMES[1] : BUILTIN_THEMES[0];
  return themeById(id, custom) || (systemDark ? BUILTIN_THEMES[1] : BUILTIN_THEMES[0]);
}

export function applyTheme(theme: ThemeTokens) {
  const root = document.documentElement;
  root.dataset.appearance = theme.appearance;
  root.style.setProperty('--bg', theme.background);
  root.style.setProperty('--sidebar', theme.sidebar);
  root.style.setProperty('--ink', theme.text);
  root.style.setProperty('--accent', theme.accent);
  root.style.setProperty('--radius', `${theme.radius}px`);
  root.style.setProperty('--font-size', `${theme.fontSize}px`);
  root.style.colorScheme = theme.appearance;
}

export function nextThemeId(current: string, custom: ThemeTokens[]) {
  const order = ['system', ...BUILTIN_THEMES.map((theme) => theme.id), ...custom.map((theme) => theme.id)];
  const index = order.indexOf(current);
  return order[(index + 1) % order.length] || 'system';
}
