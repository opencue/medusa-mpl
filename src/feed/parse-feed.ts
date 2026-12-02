/**
 * MPL PartnerExtra XML feed parser
 *
 * Supported feeds (all use the same <postInfo>/<post> schema):
 *   PostInfo_CS.xml  — csomagautomata (lockers)
 *   PostInfo_PP.xml  — PostaPont
 *   PostInfo_PM.xml  — Postán maradó
 *
 * Key rules:
 *   - Skip records where the <post> opening tag has isPostPoint="0"
 *   - WGS coordinates may use comma decimal notation (e.g. "47,5" → 47.5)
 *   - Hungarian field names (Azonosito, Nev, Telepules, Irszam, Utca) take priority
 *     but English aliases (ID, name, city, zipCode, address) are also handled
 *   - <street><name/><type/><houseNumber/></street> blocks are assembled into one line
 *   - Dedup by ID
 */

// ─── Types ─────────────────────────────────────────────────────────────────────

export type MplPoint = {
  /** Unique point identifier */
  id: string
  name: string
  city: string
  zip: string
  address: string
  /** WGS84 latitude (may be absent) */
  lat?: number
  /** WGS84 longitude (may be absent) */
  lng?: number
}

// ─── XML helpers ───────────────────────────────────────────────────────────────

function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([^<]*)<\\/${tag}>`, "i")
  const m = re.exec(block)
  return m ? decodeXml(m[1].trim()) : ""
}

function extractFirst(block: string, ...tags: string[]): string {
  for (const tag of tags) {
    const val = extractTag(block, tag)
    if (val) return val
  }
  return ""
}

/** Parse a WGS coordinate that may use comma as decimal separator. */
function parseCoord(value: string): number | undefined {
  if (!value) return undefined
  const normalized = value.trim().replace(",", ".")
  const n = parseFloat(normalized)
  return Number.isFinite(n) ? n : undefined
}

// ─── Main parser ───────────────────────────────────────────────────────────────

/**
 * Parse a PartnerExtra PostInfo XML string into an array of MplPoint.
 *
 * Works for all three feed variants (CS, PP, PM).
 */
export function parseMplFeed(xml: string): MplPoint[] {
  const results: MplPoint[] = []
  const seen = new Set<string>()
  const postRe = /<post(\s[^>]*)?>([\s\S]*?)<\/post>/gi
  let m: RegExpExecArray | null

  while ((m = postRe.exec(xml)) !== null) {
    const attrs = m[1] ?? ""
    const block = m[2]

    // isPostPoint="0" means location is not operational — skip it
    if (/\bisPostPoint="0"/i.test(attrs)) continue

    // Parse <street> sub-block into one address line
    const streetBlock = /<street>([\s\S]*?)<\/street>/i.exec(block)?.[1] ?? ""
    const streetLine = streetBlock
      ? [
          extractTag(streetBlock, "name"),
          extractTag(streetBlock, "type"),
          extractTag(streetBlock, "houseNumber"),
        ]
          .filter(Boolean)
          .join(" ")
      : ""

    // zip from attribute (some feed versions) or element
    const zipAttr = /\bzipCode="([^"]*)"/i.exec(attrs)?.[1]?.trim() ?? ""

    // Block without the street sub-block for simpler field extraction
    const outer = block.replace(/<street>[\s\S]*?<\/street>/i, "")

    // Hungarian names take priority, then English aliases
    const id = extractFirst(block, "Azonosito", "ID", "id", "code", "Code")
    const name = extractFirst(outer, "Nev", "name", "Name")
    const city = extractFirst(block, "Telepules", "city", "City", "varos", "Varos")
    const zip = zipAttr || extractFirst(outer, "Irszam", "zipCode", "postCode", "ZipCode", "Zip", "zip")
    const street = streetLine || extractFirst(outer, "Utca", "address", "Address", "cim", "Cim")

    // Parse optional WGS coordinates (comma or dot decimal)
    const latRaw = extractFirst(block, "GPSLat", "lat", "latitude", "Lat")
    const lngRaw = extractFirst(block, "GPSLng", "lng", "longitude", "Lng")
    const lat = parseCoord(latRaw)
    const lng = parseCoord(lngRaw)

    if (!id || !name || !city || seen.has(id)) continue
    seen.add(id)

    results.push({
      id,
      name,
      city,
      zip,
      address: street
        ? `${[zip, city].filter(Boolean).join(" ")}, ${street}`
        : [zip, city].filter(Boolean).join(" "),
      ...(lat !== undefined ? { lat } : {}),
      ...(lng !== undefined ? { lng } : {}),
    })
  }

  return results
}

// ─── Feed validation ───────────────────────────────────────────────────────────

/**
 * Validate basic structural integrity of the XML before parsing.
 * Throws if the feed looks truncated, nested, or carries dangerous content.
 */
export function validateFeedXml(xml: string): void {
  if (!/<postInfo[\s>]/i.test(xml) || !/<\/postInfo>\s*$/i.test(xml)) {
    throw new Error("MPL feed missing or unclosed <postInfo> root element")
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new Error("MPL feed contains dangerous XML declaration (DOCTYPE/ENTITY)")
  }
  const opens = (xml.match(/<post[\s>]/gi) ?? []).length
  const closes = (xml.match(/<\/post>/gi) ?? []).length
  if (opens !== closes) {
    throw new Error(`MPL feed has ${opens} opening <post> tags but ${closes} closing tags`)
  }
  const nested = /<post[\s>](?:(?!<\/post>)[\s\S])*?<post[\s>]/i.test(xml)
  if (nested) {
    throw new Error("MPL feed has nested <post> records")
  }
}
