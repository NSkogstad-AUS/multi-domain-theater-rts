export type Theme = "light" | "dark";
export const THEME_KEY = "theater.theme.v1";

export function savedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

export function readTheme(): Theme {
  return (
    savedTheme() ??
    (globalThis.matchMedia?.("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark")
  );
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme === "light" ? "#f5f5f3" : "#191919");
}

export function saveTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // The switch still works when browser storage is unavailable.
  }
}
