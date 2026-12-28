import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

interface LocalBucket {
  windowStart: number;
  hits: number;
}

const memoryBuckets = new Map<string, LocalBucket>();

export function checkMemoryRateLimit(bucket: string, maxHits: number, windowSeconds: number): boolean {
  const now = Date.now();
  const windowMs = Math.max(windowSeconds, 1) * 1000;
  const existing = memoryBuckets.get(bucket);
  if (!existing || existing.windowStart + windowMs <= now) {
    memoryBuckets.set(bucket, { windowStart: now, hits: 1 });
    return true;
  }
  existing.hits += 1;
  return existing.hits <= Math.max(maxHits, 1);
}

/**
 * Durable DB-backed rate limiting with in-memory fallback when the DB RPC
 * is unavailable (e.g. unit test environments).
 */
export async function checkRateLimit(
  adminClient: SupabaseClient<Database> | null,
  bucket: string,
  maxHits: number,
  windowSeconds: number,
): Promise<boolean> {
  if (!adminClient) {
    return checkMemoryRateLimit(bucket, maxHits, windowSeconds);
  }
  try {
    const { data, error } = await (adminClient.rpc as Function)("check_rate_limit", {
      p_bucket: bucket,
      p_max_hits: maxHits,
      p_window_seconds: windowSeconds,
    });
    if (error || typeof data !== "boolean") {
      return checkMemoryRateLimit(bucket, maxHits, windowSeconds);
    }
    return data;
  } catch {
    return checkMemoryRateLimit(bucket, maxHits, windowSeconds);
  }
}

export function clientIpKey(request: Request): string {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim().slice(0, 64);
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-real-ip") ??
    "unknown"
  ).slice(0, 64);
}
