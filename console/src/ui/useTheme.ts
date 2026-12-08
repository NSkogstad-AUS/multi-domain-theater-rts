import { useEffect, useState } from "react";
import {
  applyTheme,
  readTheme,
  savedTheme,
  saveTheme,
  THEME_KEY,
} from "./theme";

export function useTheme() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    const preference = matchMedia("(prefers-color-scheme: light)");
    const followSystem = () => {
      if (!savedTheme()) setTheme(preference.matches ? "light" : "dark");
    };
    const syncTabs = (event: StorageEvent) => {
      if (event.key === THEME_KEY || event.key === null) setTheme(readTheme());
    };
    preference.addEventListener("change", followSystem);
    window.addEventListener("storage", syncTabs);
    return () => {
      preference.removeEventListener("change", followSystem);
      window.removeEventListener("storage", syncTabs);
    };
  }, []);

  return {
    theme,
    toggleTheme() {
      const next = theme === "dark" ? "light" : "dark";
      saveTheme(next);
      setTheme(next);
    },
  };
}
