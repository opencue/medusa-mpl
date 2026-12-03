# medusa-mpl

Medusa v2 fulfillment provider for **MPL / Magyar Posta** (Hungary) — home delivery, csomagautomata, PostaPont, and postán maradó.

## Features

- Four fulfillment options: `mpl-home`, `mpl-csomagautomata`, `mpl-postapont`, `mpl-postan-marado`
- Shipment creation gated by `MPL_AUTO_CREATE` env var (default: `false` — safe for staging)
- OAuth 2.0 token management with 5-minute safety buffer before expiry
- Shipment cancellation (`DELETE /shipments/{trackingNumber}`)
- Label retrieval (`GET /shipments/{trackingNumber}/label`)
- PartnerExtra XML feed parser for all three pickup-point feeds (PostInfo_CS.xml, PostInfo_PP.xml, PostInfo_PM.xml)
- `isPostPoint="0"` filtering
- WGS coordinate support (comma and dot decimal notation)
- 15-minute in-memory cache with 24-hour stale fallback and retry cooldown
- Route handlers for `/store/shipping-pickup/mpl-lockers` and `/store/shipping-pickup/mpl-postapont`
- Weight-tier based pricing configurable via env vars or provider options

## Installation

The `@opencue/medusa-mpl` package is not published to the public npm registry. Build it from this repository and install the generated tarball.
Use Node.js 22 for the build.

```bash
# Outside your Medusa project
git clone https://github.com/opencue/medusa-mpl.git
cd medusa-mpl
npm ci
npm run build
npm pack --ignore-scripts

# In your Medusa backend; copy the tarball to vendor/ first
npm install ./vendor/opencue-medusa-mpl-0.1.0.tgz
```

If the version changes, use the filename printed by `npm pack`. Make the tarball available under `vendor/` before your CI installs dependencies, or publish the package to your own registry instead.

## Configuration

Add to your `medusa-config.ts`:

```typescript
import { defineConfig } from "@medusajs/framework/utils"

export default defineConfig({
  // ...
  modules: [
    {
      resolve: "@medusajs/medusa/fulfillment",
      options: {
        providers: [
          {
            resolve: "@opencue/medusa-mpl",
            id: "mpl",
          },
        ],
      },
    },
  ],
})
```

## Route handlers

Register the feed routes in your Medusa backend:

```typescript
// src/api/store/shipping-pickup/mpl-lockers/route.ts
export { GET } from "@opencue/medusa-mpl/routes/lockers"

// src/api/store/shipping-pickup/mpl-postapont/route.ts
export { GET } from "@opencue/medusa-mpl/routes/postapont"
```

Or inline:

```typescript
import { GET as getLockersHandler } from "@opencue/medusa-mpl"
export const GET = getLockersHandler
```

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `MPL_API_KEY` | Yes | — | OAuth client_id |
| `MPL_API_SECRET` | Yes | — | OAuth client_secret |
| `MPL_AGREEMENT_CODE` | Yes | — | Megállapodáskód |
| `MPL_CUSTOMER_CODE` | Yes | — | Vevőkód |
| `MPL_SENDER_NAME` | Yes | — | Feladó neve |
| `MPL_SENDER_ZIP` | Yes | — | Feladó irányítószáma |
| `MPL_SENDER_CITY` | Yes | — | Feladó városneve |
| `MPL_SENDER_ADDRESS` | Yes | — | Feladó utca + házszám |
| `MPL_SENDER_PHONE` | Yes | — | Feladó telefonszáma |
| `MPL_SENDER_EMAIL` | Yes | — | Feladó e-mail |
| `MPL_SENDER_ACCOUNT_NO` | No | — | Feladó bankszámlaszáma (accountNo) |
| `MPL_AUTO_CREATE` | No | `false` | Set `true` to actually create shipments — see safety gate below |
| `MPL_BASE_URL` | No | `https://core.api.posta.hu/v2/mplapi` | Override API base URL |
| `MPL_TOKEN_URL` | No | `https://core.api.posta.hu/oauth2/token` | Override token endpoint |
| `MPL_TIMEOUT_MS` | No | `15000` | HTTP timeout in milliseconds |
| `MPL_WEIGHT_TIERS` | No | see below | JSON weight-tier pricing array |
| `MPL_WEIGHT_UNIT` | No | `g` | Unit of `variant.weight`: `g` or `kg` |
| `MPL_CALCULATED_PRICE_TAX_INCLUSIVE` | No | `false` | Whether calculated prices are tax-inclusive |

## Weight-tier pricing

Default tiers (amounts in HUF):

| Max weight | Price (HUF) |
|---|---|
| ≤ 10 kg | 1 567 |
| ≤ 20 kg | 2 354 |
| ≤ 40 kg | 4 717 |

Override with `MPL_WEIGHT_TIERS`:

```bash
MPL_WEIGHT_TIERS='[{"max_kg":5,"amount":1200},{"max_kg":20,"amount":2500},{"max_kg":40,"amount":5000}]'
```

## autoCreate safety gate

Keep `MPL_AUTO_CREATE=false` for the first local check. The provider logs that shipment creation was skipped; it does not submit the shipment or attempt a cancellation.

To test actual shipment requests in staging, set both `MPL_BASE_URL` and `MPL_TOKEN_URL` to the sandbox endpoints, use sandbox credentials from the [Magyar Posta developer portal](https://devportal.posta.hu), and only then enable `MPL_AUTO_CREATE`.

The same gate controls cancellation.

## Delivery modes

| Option ID | Delivery mode | autoCreate | Notes |
|---|---|---|---|
| `mpl-home` | `HA` házhozszállítás | Yes | Standard home delivery |
| `mpl-postapont` | `PP` PostaPont | Yes | Requires `postapont_id` in cart data |
| `mpl-csomagautomata` | — | No | Returns `manual_dispatch: true` |
| `mpl-postan-marado` | — | No | Returns `manual_dispatch: true` |

---

## Magyar / Hungarian

### Telepítés

Kövesse a [forrásból telepítés lépéseit](#installation), majd a létrehozott `.tgz` fájlt telepítse a Medusa backendbe.

### Beállítás (`medusa-config.ts`)

```typescript
modules: [
  {
    resolve: "@medusajs/medusa/fulfillment",
    options: {
      providers: [
        { resolve: "@opencue/medusa-mpl", id: "mpl" },
      ],
    },
  },
],
```

### Környezeti változók

| Változó | Kötelező | Leírás |
|---|---|---|
| `MPL_API_KEY` | Igen | OAuth client_id |
| `MPL_API_SECRET` | Igen | OAuth client_secret |
| `MPL_AGREEMENT_CODE` | Igen | Megállapodáskód |
| `MPL_CUSTOMER_CODE` | Igen | Vevőkód |
| `MPL_SENDER_*` | Igen | Feladó adatai (név, irányítószám, város, cím, telefon, e-mail) |
| `MPL_AUTO_CREATE` | Nem | `true` = ténylegesen feladja a küldeményt (alapért.: `false`) |
| `MPL_WEIGHT_TIERS` | Nem | Súlysáv alapú árazás JSON-ban |

### autoCreate biztonsági kapu

Alapértelmezés szerint (`MPL_AUTO_CREATE=false`) a szolgáltató nem küldi be a feladást és nem töröl küldeményt. Tesztfeladáshoz a `MPL_BASE_URL` és a `MPL_TOKEN_URL` is a tesztkörnyezetre mutasson, és használjon külön teszthitelesítést.

### Súlysáv árazás

Az alapértelmezett sávok (Ft-ban):

| Max súly | Ár |
|---|---|
| ≤ 10 kg | 1 567 Ft |
| ≤ 20 kg | 2 354 Ft |
| ≤ 40 kg | 4 717 Ft |

Felülírható az `MPL_WEIGHT_TIERS` env változóval JSON tömbként.

### Pickup-pont lista végpontok

```typescript
// src/api/store/shipping-pickup/mpl-lockers/route.ts
export { GET } from "@opencue/medusa-mpl"  // GET = getLockersHandler

// src/api/store/shipping-pickup/mpl-postapont/route.ts
// ?service=postapont (alapért.) | ?service=posta-marando
export { GET } from "@opencue/medusa-mpl"  // GET = getPostapontHandler
```

A lista forrása: Magyar Posta PartnerExtra XML feed (nyilvános, bejelentkezés nélkül). A plugin 15 percig gyorsítótárazza, 24 óráig kiszolgálja a régi adatokat ha az upstream nem elérhető. Az `isPostPoint="0"` rekordok automatikusan kiszűrésre kerülnek.

## Star History

<a href="https://www.star-history.com/?repos=opencue%2Fmedusa-mpl&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=opencue/medusa-mpl&amp;type=Date&amp;theme=dark">
    <img alt="GitHub Star History for opencue/medusa-mpl" src="https://api.star-history.com/svg?repos=opencue/medusa-mpl&amp;type=Date">
  </picture>
</a>
