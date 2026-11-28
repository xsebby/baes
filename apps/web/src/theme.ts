export interface ThemeSettings {
  accent: string;
  /** Fullscreen background style */
  fsStyle: 'aurora' | 'pulse' | 'minimal' | 'speaker';
  /** Panel look: solid, translucent glass, or accent-tinted glass */
  panels: 'opaque' | 'clear' | 'tinted';
}

export const ACCENTS: { name: string; value: string }[] = [
  { name: 'Sky', value: '#8ab4ff' },
  { name: 'Ocean', value: '#5ec8f2' },
  { name: 'Mint', value: '#7dd8a8' },
  { name: 'Lime', value: '#c6e86b' },
  { name: 'Amber', value: '#ffc27d' },
  { name: 'Coral', value: '#ff9a76' },
  { name: 'Crimson', value: '#ff6b6b' },
  { name: 'Rosé', value: '#ff8ab4' },
  { name: 'Violet', value: '#b18aff' },
  { name: 'Silver', value: '#d6d6e0' },
];

const KEY = 'baes.theme';

export function loadTheme(): ThemeSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaults(), ...(JSON.parse(raw) as Partial<ThemeSettings>) };
  } catch {
    // corrupted — fall through to defaults
  }
  return defaults();
}

function defaults(): ThemeSettings {
  return { accent: '#8ab4ff', fsStyle: 'aurora', panels: 'opaque' };
}

export function applyTheme(t: ThemeSettings): void {
  document.documentElement.style.setProperty('--accent', t.accent);
  document.body.classList.toggle('panels-clear', t.panels !== 'opaque');
  document.body.classList.toggle('panels-tinted', t.panels === 'tinted');
}

export function saveTheme(t: ThemeSettings): void {
  localStorage.setItem(KEY, JSON.stringify(t));
  applyTheme(t);
}
