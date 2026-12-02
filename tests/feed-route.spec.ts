/**
 * Unit tests for MPL feed route handlers.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { clearFeedCache } from "../src/feed/cached-feed.js"

// ─── Helpers ──────────────────────────────────────────────────────────────────

function wrapXml(posts: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><postInfo>${posts}</postInfo>`
}

function makePost(id: string, name: string, city: string, zip: string, street: string): string {
  return `<post><Azonosito>${id}</Azonosito><Nev>${name}</Nev><Telepules>${city}</Telepules><Irszam>${zip}</Irszam><Utca>${street}</Utca></post>`
}

function okXmlResponse(xml: string): Response {
  return new Response(xml, {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=UTF-8" },
  })
}

function makeReq(query: Record<string, string> = {}): { query: Record<string, string> } {
  return { query }
}

function makeRes(): {
  status: ReturnType<typeof vi.fn>
  json: ReturnType<typeof vi.fn>
} {
  const res = {
    status: vi.fn() as ReturnType<typeof vi.fn>,
    json: vi.fn() as ReturnType<typeof vi.fn>,
  }
  res.status.mockReturnValue(res)
  return res
}

// ─── Locker route ─────────────────────────────────────────────────────────────

describe("GET /store/shipping-pickup/mpl-lockers", () => {
  const xml = wrapXml(
    makePost("CS001", "MPL Automata Budapest I.", "Budapest", "1012", "Fő utca 1.") +
    makePost("CS002", "MPL Automata Győr", "Győr", "9021", "Aradi vértanúk útja 3.")
  )

  async function callGet(mockFetchFn?: () => Response | Promise<Response>) {
    clearFeedCache()
    if (mockFetchFn) {
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => mockFetchFn())
    }
    const { GET } = await import("../src/routes/lockers.js")
    const req = makeReq()
    const res = makeRes()
    await GET(req as never, res as never)
    return res
  }

  beforeEach(() => clearFeedCache())
  afterEach(() => vi.restoreAllMocks())

  it("returns lockers array with correct shape", async () => {
    const res = await callGet(() => okXmlResponse(xml))
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        lockers: expect.arrayContaining([
          expect.objectContaining({ locker_id: "CS001", name: "MPL Automata Budapest I.", city: "Budapest" }),
          expect.objectContaining({ locker_id: "CS002", name: "MPL Automata Győr", city: "Győr" }),
        ]),
      })
    )
    expect(res.status).not.toHaveBeenCalled()
  })

  it("returns 503 when feed is unavailable", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network error"))
    clearFeedCache()
    const { GET } = await import("../src/routes/lockers.js")
    const res = makeRes()
    await GET(makeReq() as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
  })
})

// ─── PostaPont route ──────────────────────────────────────────────────────────

describe("GET /store/shipping-pickup/mpl-postapont", () => {
  const xml = wrapXml(
    makePost("PP001", "PostaPont Budapest", "Budapest", "1051", "Vörösmarty tér 1.") +
    makePost("PP002", "PostaPont Debrecen", "Debrecen", "4024", "Piac utca 10.")
  )

  async function callGet(query: Record<string, string> = {}, mockFetchFn?: () => Response) {
    clearFeedCache()
    if (mockFetchFn) {
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => mockFetchFn())
    }
    const { GET } = await import("../src/routes/postapont.js")
    const req = makeReq(query)
    const res = makeRes()
    await GET(req as never, res as never)
    return res
  }

  beforeEach(() => clearFeedCache())
  afterEach(() => vi.restoreAllMocks())

  it("returns points array with postapont_id field", async () => {
    const res = await callGet({}, () => okXmlResponse(xml))
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        points: expect.arrayContaining([
          expect.objectContaining({ postapont_id: "PP001" }),
        ]),
      })
    )
  })

  it("accepts service=posta-marando query param", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => okXmlResponse(xml))
    clearFeedCache()
    const { GET } = await import("../src/routes/postapont.js")
    const res = makeRes()
    await GET(makeReq({ service: "posta-marando" }) as never, res as never)
    const [url] = spy.mock.calls[0] as [string]
    expect(url).toContain("PostInfo_PM.xml")
  })

  it("defaults to postapont feed when no service param", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => okXmlResponse(xml))
    clearFeedCache()
    const { GET } = await import("../src/routes/postapont.js")
    await GET(makeReq() as never, makeRes() as never)
    const [url] = spy.mock.calls[0] as [string]
    expect(url).toContain("PostInfo_PP.xml")
  })

  it("returns 503 when feed unavailable", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Offline"))
    clearFeedCache()
    const { GET } = await import("../src/routes/postapont.js")
    const res = makeRes()
    await GET(makeReq() as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
  })
})
