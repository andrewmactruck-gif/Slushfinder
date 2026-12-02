// Shared API guards: a lightweight per-IP rate limiter and small input validators.
//
// The rate limiter is in-memory (a Map), so it is per-process and resets on restart.
// That makes it a defence-in-depth layer, NOT the durable control — the real limit is the
// nginx `limit_req` zone (see nginx.conf). It still blunts a burst from one source between
// restarts, and costs nothing. If the app ever runs more than one instance, move the durable
// limit to nginx or a shared store (Redis/Supabase); this layer stays per-instance.

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

// Occasionally drop expired buckets so the Map can't grow without bound.
let lastSweep = 0;
function sweep(now: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
}

export function getClientIp(req: Request): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0]!.trim();
  return req.headers.get('x-real-ip')?.trim() || 'unknown';
}

/**
 * Fixed-window limiter. Returns { ok } — ok=false means the caller has exceeded `limit`
 * requests in the current `windowMs` window for this `key`.
 */
export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();
  sweep(now);
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  b.count += 1;
  if (b.count > limit) return { ok: false, retryAfterSec: Math.ceil((b.resetAt - now) / 1000) };
  return { ok: true, retryAfterSec: 0 };
}

export function tooMany(retryAfterSec: number) {
  // Imported lazily by callers via NextResponse; kept here as a plain object builder.
  return {
    body: { error: 'Too many requests. Please slow down and try again shortly.' },
    status: 429,
    headers: { 'Retry-After': String(Math.max(1, retryAfterSec)) },
  };
}

// ── Input validation helpers ────────────────────────────────────────────────
// Trim a string and cap its length; returns '' for non-strings. Caps stop a caller
// from stuffing megabytes of text into a free-text column.
export function cleanStr(v: unknown, maxLen: number): string {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, maxLen);
}

// Same, but preserves null/undefined (for optional columns) and caps length.
export function cleanOptStr(v: unknown, maxLen: number): string | null {
  if (v == null) return null;
  if (typeof v !== 'string') return null;
  const s = v.trim().slice(0, maxLen);
  return s.length ? s : null;
}

export function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

// Clamp a number into [min, max]; returns `fallback` when v is not a finite number.
export function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  if (!isFiniteNum(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}
