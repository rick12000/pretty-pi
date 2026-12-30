import { useCallback, useState } from "react";

const STORAGE_KEY = "pretty-pi:pet";

function readEnabled(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as boolean | { enabled?: boolean };
    if (typeof parsed === "boolean") return parsed;
    return parsed?.enabled === true;
  } catch {
    return false;
  }
}

export function usePetEnabled() {
  const [enabled, setEnabled] = useState<boolean>(readEnabled);

  const toggle = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  return { enabled, toggle };
}
