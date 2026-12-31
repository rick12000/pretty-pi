import { useEffect } from "react";
import type { ThemePreference } from "@shared/contracts";

export function useThemePreference(pref: ThemePreference = "dark"): void {
  useEffect(() => {
    const apply = () => {
      const dark =
        pref === "dark" ||
        (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.classList.toggle("light", !dark);
    };
    apply();
    if (pref === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [pref]);
}

export function useGlobalShortcuts(handlers: {
  onFocusSearch: () => void;
  onToggleSidebar: () => void;
  onToggleSettings: () => void;
}): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        handlers.onFocusSearch();
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        handlers.onToggleSidebar();
      } else if (mod && e.key === ",") {
        e.preventDefault();
        handlers.onToggleSettings();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handlers]);
}
