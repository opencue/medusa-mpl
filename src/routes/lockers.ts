/**
 * GET /store/shipping-pickup/mpl-lockers
 *
 * Returns the MPL csomagautomata (locker) list as JSON.
 *
 * Response: { lockers: Array<{ locker_id, name, city, zip, address }> }
 */

import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { getMplFeed } from "../feed/cached-feed.js"

export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  try {
    const points = await getMplFeed("csomagautomata")
    res.json({
      lockers: points.map((p) => ({
        locker_id: p.id,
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
      message: "Az MPL csomagautomata-lista most nem elérhető. Kérjük, próbálja újra.",
    })
  }
}
