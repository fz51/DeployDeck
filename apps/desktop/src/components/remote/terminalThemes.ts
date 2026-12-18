import type { ITheme } from "@xterm/xterm";

export interface TerminalThemePreset {
  id: string;
  name: string;
  isLight?: boolean;
  swatchBg: string;
  swatchAccent: string;
  theme: ITheme;
}

export const TERMINAL_THEMES: TerminalThemePreset[] = [
  {
    id: "hexhub-obsidian",
    name: "HexHub Obsidian",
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
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    swatchBg: "#1a1b26",
    swatchAccent: "#7aa2f7",
    theme: {
      background: "#1a1b26",
      foreground: "#c0caf5",
      cursor: "#7aa2f7",
      cursorAccent: "#1a1b26",
      selectionBackground: "rgba(122, 162, 247, 0.28)",
      black: "#15161e",
      red: "#f7768e",
      green: "#9ece6a",
      yellow: "#e0af68",
      blue: "#7aa2f7",
      magenta: "#bb9af7",
      cyan: "#7dcfff",
      white: "#a9b1d6",
      brightBlack: "#414868",
      brightRed: "#f7768e",
      brightGreen: "#9ece6a",
      brightYellow: "#e0af68",
      brightBlue: "#7aa2f7",
      brightMagenta: "#bb9af7",
      brightCyan: "#7dcfff",
      brightWhite: "#c0caf5",
    },
  },
  {
    id: "dracula",
    name: "Dracula",
    swatchBg: "#282a36",
    swatchAccent: "#bd93f9",
    theme: {
      background: "#282a36",
      foreground: "#f8f8f2",
      cursor: "#bd93f9",
      cursorAccent: "#282a36",
      selectionBackground: "rgba(189, 147, 249, 0.30)",
      black: "#21222c",
      red: "#ff5555",
      green: "#50fa7b",
      yellow: "#f1fa8c",
      blue: "#bd93f9",
      magenta: "#ff79c6",
      cyan: "#8be9fd",
      white: "#f8f8f2",
      brightBlack: "#6272a4",
      brightRed: "#ff6e6e",
      brightGreen: "#69ff94",
      brightYellow: "#ffffa5",
      brightBlue: "#d6acff",
      brightMagenta: "#ff92df",
      brightCyan: "#a4ffff",
      brightWhite: "#ffffff",
    },
  },
  {
    id: "one-dark",
    name: "One Dark",
    swatchBg: "#1e222a",
    swatchAccent: "#528bff",
    theme: {
      background: "#1e222a",
      foreground: "#abb2bf",
      cursor: "#528bff",
      cursorAccent: "#1e222a",
      selectionBackground: "rgba(82, 139, 255, 0.28)",
      black: "#1e222a",
      red: "#e06c75",
      green: "#98c379",
      yellow: "#e5c07b",
      blue: "#61afef",
      magenta: "#c678dd",
      cyan: "#56b6c2",
      white: "#abb2bf",
      brightBlack: "#5c6370",
      brightRed: "#e06c75",
      brightGreen: "#98c379",
      brightYellow: "#e5c07b",
      brightBlue: "#61afef",
      brightMagenta: "#c678dd",
      brightCyan: "#56b6c2",
      brightWhite: "#ffffff",
    },
  },
  {
    id: "solarized-dark",
    name: "Solarized Dark",
    swatchBg: "#002b36",
    swatchAccent: "#268bd2",
    theme: {
      background: "#002b36",
      foreground: "#839496",
      cursor: "#93a1a1",
      cursorAccent: "#002b36",
      selectionBackground: "rgba(38, 139, 210, 0.30)",
      black: "#073642",
      red: "#dc322f",
      green: "#859900",
      yellow: "#b58900",
      blue: "#268bd2",
      magenta: "#d33682",
      cyan: "#2aa198",
      white: "#eee8d5",
      brightBlack: "#586e75",
      brightRed: "#cb4b16",
      brightGreen: "#586e75",
      brightYellow: "#657b83",
      brightBlue: "#839496",
      brightMagenta: "#6c71c4",
      brightCyan: "#93a1a1",
      brightWhite: "#fdf6e3",
    },
  },
  {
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
  },
];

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

const LS_THEME_KEY = "dd_hexhub_term_theme";
const LS_FONT_SIZE_KEY = "dd_hexhub_term_fontsize";

export function loadSavedTerminalThemeId(): string {
  try {
    const saved = localStorage.getItem(LS_THEME_KEY);
    if (saved && TERMINAL_THEMES.some((t) => t.id === saved)) {
      return saved;
    }
  } catch {
    // ignore
  }
  return "hexhub-obsidian";
}

export function saveTerminalThemeId(id: string): void {
  try {
    localStorage.setItem(LS_THEME_KEY, id);
  } catch {
    // ignore
  }
}

export function loadSavedTerminalFontSize(): number {
  try {
    const raw = localStorage.getItem(LS_FONT_SIZE_KEY);
    const num = Number(raw);
    if (Number.isFinite(num) && num >= 11 && num <= 18) {
      return num;
    }
  } catch {
    // ignore
  }
  return 13;
}

export function saveTerminalFontSize(size: number): void {
  try {
    localStorage.setItem(LS_FONT_SIZE_KEY, String(Math.min(18, Math.max(11, Math.round(size)))));
  } catch {
    // ignore
  }
}

export function getTerminalThemeById(id: string): TerminalThemePreset {
  return TERMINAL_THEMES.find((t) => t.id === id) || TERMINAL_THEMES[0];
}
