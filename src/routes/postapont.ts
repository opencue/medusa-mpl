/**
 * GET /store/shipping-pickup/mpl-postapont
 *
 * Returns the MPL PostaPont or Postán maradó point list as JSON.
 *
 * Query params:
 *   service   "postapont" (default) | "posta-marando"
 *
 * Response: { points: Array<{ postapont_id, name, city, zip, address }> }
 */

import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { getMplFeed } from "../feed/cached-feed.js"

const VALID_SERVICES = new Set(["postapont", "posta-marando"])

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const rawService = (req.query as Record<string, unknown>)?.service
  const service = typeof rawService === "string" && VALID_SERVICES.has(rawService)
    ? rawService
    : "postapont"

  try {
    const points = await getMplFeed(service)
    res.json({
      points: points.map((p) => ({
        postapont_id: p.id,
        name: p.name,
        city: p.city,
        zip: p.zip,
        address: p.address,
        ...(p.lat !== undefined ? { lat: p.lat } : {}),
        ...(p.lng !== undefined ? { lng: p.lng } : {}),
      })),
    })
  } catch {
    res.status(503).json({
      message: "Az MPL pont-lista most nem elérhető. Kérjük, próbálja újra.",
    })
  }
}
