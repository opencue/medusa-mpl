/**
 * Unit tests for PartnerExtra XML feed parser.
 */

import { describe, it, expect } from "vitest"
import { parseMplFeed, validateFeedXml } from "../src/feed/parse-feed.js"

// ─── Helpers ──────────────────────────────────────────────────────────────────

function wrapXml(posts: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><postInfo>${posts}</postInfo>`
}

function makePost(id: string, name: string, city: string, zip: string, street: string, extraAttrs = ""): string {
  return `<post${extraAttrs ? " " + extraAttrs : ""}><Azonosito>${id}</Azonosito><Nev>${name}</Nev><Telepules>${city}</Telepules><Irszam>${zip}</Irszam><Utca>${street}</Utca></post>`
}

function makePostWithCoords(id: string, lat: string, lng: string): string {
  return `<post><Azonosito>${id}</Azonosito><Nev>Test</Nev><Telepules>Város</Telepules><Irszam>1000</Irszam><GPSLat>${lat}</GPSLat><GPSLng>${lng}</GPSLng></post>`
}

function makePostWithStreetBlock(id: string, name: string, city: string, zip: string, streetName: string, streetType: string, houseNumber: string): string {
  return `<post><Azonosito>${id}</Azonosito><Nev>${name}</Nev><Telepules>${city}</Telepules><Irszam>${zip}</Irszam><street><name>${streetName}</name><type>${streetType}</type><houseNumber>${houseNumber}</houseNumber></street></post>`
}

// ─── parseMplFeed ─────────────────────────────────────────────────────────────

describe("parseMplFeed", () => {
  it("parses two valid records", () => {
    const xml = wrapXml(
      makePost("CS001", "MPL Automata Budapest", "Budapest", "1012", "Fő utca 1.") +
      makePost("CS002", "MPL Automata Győr", "Győr", "9021", "Aradi vértanúk útja 3.")
    )
    const points = parseMplFeed(xml)
    expect(points).toHaveLength(2)
    expect(points[0].id).toBe("CS001")
    expect(points[0].city).toBe("Budapest")
    expect(points[0].address).toBe("1012 Budapest, Fő utca 1.")
    expect(points[1].id).toBe("CS002")
  })

  it("skips records with isPostPoint=\"0\"", () => {
    const xml = wrapXml(
      makePost("ACTIVE", "Active Point", "Budapest", "1000", "Kossuth tér 1.") +
      makePost("INACTIVE", "Inactive Point", "Pécs", "7600", "Széchenyi tér 1.", `isPostPoint="0"`)
    )
    const points = parseMplFeed(xml)
    expect(points).toHaveLength(1)
    expect(points[0].id).toBe("ACTIVE")
  })

  it("deduplicates by ID", () => {
    const xml = wrapXml(
      makePost("DUPE", "First", "Budapest", "1000", "Fő utca 1.") +
      makePost("DUPE", "Second", "Győr", "9021", "Más utca 2.")
    )
    const points = parseMplFeed(xml)
    expect(points).toHaveLength(1)
    expect(points[0].name).toBe("First")
  })

  it("skips records missing id or name", () => {
    const xml = wrapXml(
      `<post><Nev>No ID</Nev><Telepules>City</Telepules></post>` +
      `<post><Azonosito>NOID_NAME</Azonosito><Telepules>City</Telepules></post>` +
      makePost("VALID", "Valid Point", "Budapest", "1000", "Utca 1.")
    )
    const points = parseMplFeed(xml)
    expect(points).toHaveLength(1)
    expect(points[0].id).toBe("VALID")
  })

  it("handles WGS coords with comma decimal separator", () => {
    const xml = wrapXml(makePostWithCoords("WGS1", "47,5123", "19,0456"))
    const points = parseMplFeed(xml)
    expect(points).toHaveLength(1)
    expect(points[0].lat).toBeCloseTo(47.5123)
    expect(points[0].lng).toBeCloseTo(19.0456)
  })

  it("handles WGS coords with dot decimal separator", () => {
    const xml = wrapXml(makePostWithCoords("WGS2", "47.5123", "19.0456"))
    const points = parseMplFeed(xml)
    expect(points[0].lat).toBeCloseTo(47.5123)
    expect(points[0].lng).toBeCloseTo(19.0456)
  })

  it("omits lat/lng when coords are absent", () => {
    const xml = wrapXml(makePost("NOCOORD", "No Coord", "Budapest", "1000", "Utca 1."))
    const points = parseMplFeed(xml)
    expect(points[0].lat).toBeUndefined()
    expect(points[0].lng).toBeUndefined()
  })

  it("assembles street block into address line", () => {
    const xml = wrapXml(makePostWithStreetBlock("SB001", "Street Block Point", "Budapest", "1051", "Vörösmarty", "tér", "7-8."))
    const points = parseMplFeed(xml)
    expect(points).toHaveLength(1)
    expect(points[0].address).toContain("Vörösmarty tér 7-8.")
  })

  it("decodes XML entities", () => {
    const xml = wrapXml(
      `<post><Azonosito>ENT001</Azonosito><Nev>Kossuth &amp; Társa</Nev><Telepules>Budapest</Telepules><Irszam>1000</Irszam></post>`
    )
    const points = parseMplFeed(xml)
    expect(points[0].name).toBe("Kossuth & Társa")
  })

  it("handles zipCode attribute on <post>", () => {
    const xml = wrapXml(
      `<post zipCode="9025"><Azonosito>ZIPATTR</Azonosito><Nev>Zip Attr Test</Nev><Telepules>Győr</Telepules></post>`
    )
    const points = parseMplFeed(xml)
    expect(points[0].zip).toBe("9025")
  })

  it("supports English field names (ID, name, city)", () => {
    const xml = wrapXml(
      `<post><ID>ENG001</ID><name>English Name</name><city>Debrecen</city><zip>4024</zip><address>Main Street 1.</address></post>`
    )
    const points = parseMplFeed(xml)
    expect(points).toHaveLength(1)
    expect(points[0].id).toBe("ENG001")
    expect(points[0].name).toBe("English Name")
  })

  it("returns empty array for empty feed", () => {
    expect(parseMplFeed(wrapXml(""))).toHaveLength(0)
  })
})

// ─── validateFeedXml ─────────────────────────────────────────────────────────

describe("validateFeedXml", () => {
  it("accepts a valid feed", () => {
    const xml = wrapXml(makePost("ID1", "Name", "City", "1000", "Street 1."))
    expect(() => validateFeedXml(xml)).not.toThrow()
  })

  it("throws when postInfo wrapper is missing", () => {
    expect(() => validateFeedXml("<post><Azonosito>X</Azonosito></post>")).toThrow("postInfo")
  })

  it("throws when DOCTYPE is present", () => {
    const xml = `<!DOCTYPE foo SYSTEM "foo.dtd"><postInfo></postInfo>`
    expect(() => validateFeedXml(xml)).toThrow("DOCTYPE")
  })

  it("throws on mismatched post tag counts", () => {
    const xml = `<postInfo><post><Azonosito>X</Azonosito></postInfo>`
    expect(() => validateFeedXml(xml)).toThrow("closing tags")
  })
})
