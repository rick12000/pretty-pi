const DRAFT_STORAGE_PREFIX = "pretty-pi:draft:";

export function loadDraft(key: string): string {
  try {
    return localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${key}`) ?? "";
  } catch {
    return "";
  }
}

export function saveDraft(key: string, value: string): void {
  try {
    if (!value) localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${key}`);
    else localStorage.setItem(`${DRAFT_STORAGE_PREFIX}${key}`, value);
  } catch {
    // ignore storage quota errors
  }
}
