import { useCallback, useState } from "react";
import { PET_VARIANTS, type PetVariant } from "./pet-config";

const STORAGE_KEY = "pretty-pi:pet";

export interface PetPreferences {
  enabled: boolean;
  variant: PetVariant;
}

const DEFAULT_PREFS: PetPreferences = {
  enabled: false,
  variant: "wire",
};

function readPrefs(): PetPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<PetPreferences>;
    const variant =
      parsed.variant && (PET_VARIANTS as readonly string[]).includes(parsed.variant)
        ? parsed.variant
        : "wire";
    return {
      enabled: parsed.enabled === true,
      variant,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function writePrefs(prefs: PetPreferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function usePetPreferences() {
  const [prefs, setPrefs] = useState<PetPreferences>(readPrefs);

  const setEnabled = useCallback((enabled: boolean) => {
    setPrefs((prev) => {
      const next = { ...prev, enabled };
      writePrefs(next);
      return next;
    });
  }, []);

  const setVariant = useCallback((variant: PetVariant) => {
    const next: PetPreferences = { enabled: true, variant };
    writePrefs(next);
    setPrefs(next);
  }, []);

  return { prefs, setEnabled, setVariant };
}
