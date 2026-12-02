/**
 * In-memory cache wrapper for MPL PartnerExtra XML feeds.
 *
 * Cache policy:
 *   - TTL: 15 minutes
 *   - Stale fallback: up to 24 hours during upstream failures
 *   - Parallel requests while stale coalesce into a single upstream fetch
 *   - Retry cooldown: 60 seconds after a failed refresh
 *   - Max response size: 4 MiB
 */

import { parseMplFeed, validateFeedXml, type MplPoint } from "./parse-feed.js"

// ─── Constants ─────────────────────────────────────────────────────────────────

export const FEED_URLS: Record<string, string> = {
  "csomagautomata": "https://httpmegosztas.posta.hu/PartnerExtra/Out/PostInfo_CS.xml",
  "postapont": "https://httpmegosztas.posta.hu/PartnerExtra/Out/PostInfo_PP.xml",
  "posta-marando": "https://httpmegosztas.posta.hu/PartnerExtra/Out/PostInfo_PM.xml",
}

const MAX_BYTES = 4 * 1024 * 1024
const TTL_MS = 15 * 60 * 1000
const MAX_STALE_MS = 24 * 60 * 60 * 1000
const RETRY_COOLDOWN_MS = 60 * 1000
const FETCH_TIMEOUT_MS = 15_000

// ─── Cache state ───────────────────────────────────────────────────────────────

type FeedCache = {
  points: MplPoint[]
  fetchedAt: number
}

const caches = new Map<string, FeedCache>()
const loads = new Map<string, Promise<MplPoint[]>>()
const failedAt = new Map<string, number>()

// ─── Fetch ─────────────────────────────────────────────────────────────────────

async function doFetch(feedKey: string, url: string): Promise<MplPoint[]> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: "error",
  })

  if (!response.ok || !response.body) {
    throw new Error(`MPL feed "${feedKey}" returned HTTP ${response.status}`)
  }

  const ct = response.headers.get("content-type") ?? ""
  if (!/xml/i.test(ct) && !/^text\//i.test(ct)) {
    throw new Error(`MPL feed "${feedKey}" unexpected content-type: ${ct}`)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder("utf-8")
  let size = 0
  let xml = ""

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BYTES) throw new Error(`MPL feed "${feedKey}" response too large (>${MAX_BYTES} bytes)`)
      xml += decoder.decode(value, { stream: true })
    }
    xml += decoder.decode()
  } finally {
    await reader.cancel().catch(() => {})
  }

  validateFeedXml(xml)

  const points = parseMplFeed(xml)
  if (points.length === 0) {
    throw new Error(`MPL feed "${feedKey}" returned no points`)
  }

  caches.set(feedKey, { points, fetchedAt: Date.now() })
  return points
}

// ─── Public API ────────────────────────────────────────────────────────────────

/**
 * Fetch (or return cached) MPL pickup points for a given feed key.
 *
 * @param feedKey  One of "csomagautomata" | "postapont" | "posta-marando"
 * @throws if the feed is unavailable and no stale cache exists
 */
export async function getMplFeed(feedKey: string): Promise<MplPoint[]> {
  const url = FEED_URLS[feedKey]
  if (!url) throw new Error(`Unknown MPL feed key: ${feedKey}`)

  const cached = caches.get(feedKey)
  const now = Date.now()
  const failed = failedAt.get(feedKey) ?? 0

  // Serve from cache if still fresh, or within retry cooldown after a failure
  if (
    cached &&
    (now - cached.fetchedAt < TTL_MS ||
      (now - failed < RETRY_COOLDOWN_MS && now - cached.fetchedAt < MAX_STALE_MS))
  ) {
    return cached.points
  }

  // Coalesce parallel requests
  if (!loads.has(feedKey)) {
    loads.set(
      feedKey,
      doFetch(feedKey, url).finally(() => loads.delete(feedKey))
    )
  }

  try {
    return await loads.get(feedKey)!
  } catch (err) {
    failedAt.set(feedKey, Date.now())
    // Serve stale data for up to 24 h during an outage
    if (cached && now - cached.fetchedAt < MAX_STALE_MS) {
      return cached.points
    }
    throw err
  }
}

/** Clear cache for a feed key (useful in tests). */
export function clearFeedCache(feedKey?: string): void {
  if (feedKey) {
    caches.delete(feedKey)
    loads.delete(feedKey)
    failedAt.delete(feedKey)
  } else {
    caches.clear()
    loads.clear()
    failedAt.clear()
  }
}
