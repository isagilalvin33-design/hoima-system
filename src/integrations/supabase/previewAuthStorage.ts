/** Storage accepted by Supabase's `auth.storage` option. */
export interface BrowserAuthStorage {
  getItem: (key: string) => string | null | Promise<string | null>;
  setItem: (key: string, value: string) => void | Promise<void>;
  removeItem: (key: string) => void | Promise<void>;
}

/** Undefined when the browser blocks storage, so Supabase keeps the session in memory. */
function safeLocalStorage(): BrowserAuthStorage | undefined {
  try {
    const storage = localStorage;
    storage.getItem('__supabase_storage_probe__');
    return storage;
  } catch {
    return undefined;
  }
}

export function browserAuthStorage(): BrowserAuthStorage | undefined {
  if (typeof window === 'undefined') return undefined;
  return safeLocalStorage();
}
