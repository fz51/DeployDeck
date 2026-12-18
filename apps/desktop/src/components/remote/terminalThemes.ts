import type { ITheme } from "@xterm/xterm";

export interface TerminalThemePreset {
  id: string;
  name: string;
  isLight: boolean;
  swatchBg: string;
  swatchAccent: string;
  theme: ITheme;
}

export const HEXHUB_OBSIDIAN_THEME: TerminalThemePreset = {
  id: "hexhub-obsidian",
  name: "HexHub Obsidian",
  isLight: false,
  swatchBg: "#0d1016",
  swatchAccent: "#4f6ef7",
  theme: {
    background: "#0d1016",
    foreground: "#e6e9ef",
    cursor: "#4f6ef7",
    cursorAccent: "#0d1016",
    selectionBackground: "rgba(79, 110, 247, 0.32)",
    black: "#1b1f27",
    red: "#f87171",
    green: "#4ade80",
    yellow: "#fbbf24",
    blue: "#60a5fa",
    magenta: "#c084fc",
    cyan: "#22d3ee",
    white: "#d1d5db",
    brightBlack: "#64748b",
    brightRed: "#fca5a5",
    brightGreen: "#86efac",
    brightYellow: "#fde047",
    brightBlue: "#93c5fd",
    brightMagenta: "#d8b4fe",
    brightCyan: "#67e8f9",
    brightWhite: "#f8fafc",
  },
};

export const CRISP_LIGHT_THEME: TerminalThemePreset = {
  id: "crisp-light",
  name: "Crisp Light",
  isLight: true,
  swatchBg: "#ffffff",
  swatchAccent: "#3b66f5",
  theme: {
    background: "#ffffff",
    foreground: "#1e2430",
    cursor: "#3b66f5",
    cursorAccent: "#ffffff",
    selectionBackground: "rgba(59, 102, 245, 0.20)",
    black: "#1e2430",
    red: "#dc2626",
    green: "#16a34a",
    yellow: "#ca8a04",
    blue: "#2563eb",
    magenta: "#9333ea",
    cyan: "#0891b2",
    white: "#e2e8f0",
    brightBlack: "#64748b",
    brightRed: "#ef4444",
    brightGreen: "#22c55e",
    brightYellow: "#eab308",
    brightBlue: "#3b82f6",
    brightMagenta: "#a855f7",
    brightCyan: "#06b6d4",
    brightWhite: "#f8fafc",
  },
};

export const HOST_COLOR_SWATCHES = [
  { hex: "#4f6ef7", label: "靛蓝" },
  { hex: "#22c55e", label: "翠绿" },
  { hex: "#f59e0b", label: "琥珀" },
  { hex: "#ef4444", label: "绯红" },
  { hex: "#a855f7", label: "紫罗兰" },
  { hex: "#06b6d4", label: "青蓝" },
  { hex: "#ec4899", label: "玫红" },
  { hex: "#64748b", label: "石板灰" },
];

export const LS_GLOBAL_TERM_FONT_SIZE = "dd_term_font_size";

export function isGlobalLightTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.classList.contains("light");
}

export function getGlobalTerminalTheme(isLight = isGlobalLightTheme()): TerminalThemePreset {
  return isLight ? CRISP_LIGHT_THEME : HEXHUB_OBSIDIAN_THEME;
}

export function loadGlobalTerminalFontSize(): number {
  try {
    const raw = localStorage.getItem(LS_GLOBAL_TERM_FONT_SIZE);
    const num = Number(raw);
    if (Number.isFinite(num) && num >= 11 && num <= 18) {
      return Math.round(num);
    }
  } catch {
    // ignore
  }
  return 13;
}
