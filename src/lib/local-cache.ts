/** Tiny JSON localStorage cache — paint instantly from disk, revalidate from
 * the network, and write fresh results back. Read only inside effects/handlers
 * (never during render): these components still SSR during the static build. */

export function readJsonCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeJsonCache(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or private mode — caching is best-effort.
  }
}
