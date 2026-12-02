/**
 * MPL (Magyar Posta) API client — core.api.posta.hu/v2/mplapi
 *
 * OAuth token: POST https://core.api.posta.hu/oauth2/token
 *   Basic auth (MPL_API_KEY:MPL_API_SECRET), body grant_type=client_credentials
 *   → { access_token, expires_in: 3599, token_type: "Bearer" }
 *
 * Key endpoints:
 *   POST   /v2/mplapi/shipments                           → create shipment
 *   DELETE /v2/mplapi/shipments/{trackingNumber}          → cancel shipment
 *   GET    /v2/mplapi/shipments/{trackingNumber}/label    → label PDF/ZPL
 *   GET    /v2/mplapi/deliveryplace                       → delivery place list
 *
 * Required env vars:
 *   MPL_API_KEY           OAuth client_id
 *   MPL_API_SECRET        OAuth client_secret
 *   MPL_AGREEMENT_CODE    Megállapodáskód
 *   MPL_CUSTOMER_CODE     Vevőkód
 *   MPL_SENDER_NAME       Feladó neve
 *   MPL_SENDER_ZIP        Feladó irányítószáma
 *   MPL_SENDER_CITY       Feladó városneve
 *   MPL_SENDER_ADDRESS    Feladó utca + házszám
 *   MPL_SENDER_PHONE      Feladó telefonszáma
 *   MPL_SENDER_EMAIL      Feladó e-mail
 *   MPL_AUTO_CREATE       "true" to actually POST shipments (default: false)
 *
 * Optional:
 *   MPL_BASE_URL          Override API base (default: https://core.api.posta.hu/v2/mplapi)
 *   MPL_TOKEN_URL         Override token endpoint (default: https://core.api.posta.hu/oauth2/token)
 *   MPL_TIMEOUT_MS        HTTP timeout ms (default: 15000)
 *   MPL_SENDER_ACCOUNT_NO Feladó bankszámlaszáma / accountNo
 */

import crypto from "crypto"

// ─── Types ───────────────────────────────────────────────────────────────────

export type MplConfig = {
  apiKey: string
  apiSecret: string
  agreementCode: string
  customerCode: string
  baseUrl: string
  tokenUrl: string
  timeoutMs: number
  sender: MplSenderConfig
  autoCreate: boolean
}

export type MplSenderConfig = {
  accountNo: string
  name: string
  zip: string
  city: string
  address: string
  phone: string
  email: string
}

export type MplShipmentItem = {
  /** Order display_id or reference */
  customData1?: string
  /** Additional reference */
  customData2?: string
  weight: {
    /** Weight in grams */
    value: number
    /** Always "G" */
    unit: "G"
  }
  services: {
    /** Basic service code — "A_175_UZL" for standard parcel */
    basic: string
    /** "HA" = házhozszállítás, "PP" = PostaPont / csomagautomata */
    deliveryMode: "HA" | "PP"
    extra?: string[]
    /** Cash-on-delivery amount (HUF), omit if none */
    value?: number
    /** "HUF", present when value is set */
    codCurrency?: string
  }
}

export type MplRecipientAddress = {
  postCode: string
  city: string
  address: string
  /** Postapont ID for PP mode, "0" for home delivery */
  parcelPickupSite?: string
  remark?: string
}

export type MplShipmentPayload = {
  shipment: {
    sender: {
      agreement: string
      accountNo?: string
      contact: {
        name: string
        email: string
        phone: string
        organization?: string
      }
      address: {
        postCode: string
        city: string
        address: string
      }
    }
    shipmentDate: string
    orderId: string
    tag: string
    item: MplShipmentItem[]
    recipient: {
      contact: {
        name: string
        email: string
        phone: string
      }
      address: MplRecipientAddress
      disabled?: boolean
    }
    paymentMode: string
    packageRetention?: number
  }
}

export type MplShipmentResponse = {
  trackingNumber?: string
  barcode?: string
  [key: string]: unknown
}

export type MplTokenResponse = {
  access_token: string
  expires_in: number
  token_type: string
  issued_at?: number
}

export type MplDeliveryPlace = {
  id?: string
  code?: string
  name?: string
  address?: string
  postCode?: string
  city?: string
  county?: string
  type?: string
  [key: string]: unknown
}

// ─── Token cache ──────────────────────────────────────────────────────────────

type CachedToken = {
  token: string
  expiresAt: number
}

/** Module-level in-process token cache (shared across service instances) */
let _tokenCache: CachedToken | null = null

/** Seconds to subtract from expires_in as a safety margin */
const TOKEN_EXPIRY_BUFFER_SECONDS = 300

export function clearMplTokenCache(): void {
  _tokenCache = null
}

// ─── Config builder ──────────────────────────────────────────────────────────

export function buildMplConfig(overrides: Partial<MplConfig> = {}): MplConfig {
  return {
    apiKey: process.env.MPL_API_KEY ?? "",
    apiSecret: process.env.MPL_API_SECRET ?? "",
    agreementCode: process.env.MPL_AGREEMENT_CODE ?? "",
    customerCode: process.env.MPL_CUSTOMER_CODE ?? "",
    baseUrl:
      process.env.MPL_BASE_URL ?? "https://core.api.posta.hu/v2/mplapi",
    tokenUrl:
      process.env.MPL_TOKEN_URL ??
      "https://core.api.posta.hu/oauth2/token",
    timeoutMs: Number(process.env.MPL_TIMEOUT_MS ?? "15000"),
    autoCreate: (process.env.MPL_AUTO_CREATE ?? "false") === "true",
    sender: {
      accountNo: process.env.MPL_SENDER_ACCOUNT_NO ?? "",
      name: process.env.MPL_SENDER_NAME ?? "",
      zip: process.env.MPL_SENDER_ZIP ?? "",
      city: process.env.MPL_SENDER_CITY ?? "",
      address: process.env.MPL_SENDER_ADDRESS ?? "",
      phone: process.env.MPL_SENDER_PHONE ?? "",
      email: process.env.MPL_SENDER_EMAIL ?? "",
    },
    ...overrides,
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function newUuid(): string {
  return crypto.randomUUID()
}

function buildBasicAuth(apiKey: string, apiSecret: string): string {
  return "Basic " + Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")
}

/** Safe JSON parse that returns null on failure */
function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// ─── Token fetch ──────────────────────────────────────────────────────────────

export async function fetchMplToken(
  config: Pick<MplConfig, "apiKey" | "apiSecret" | "tokenUrl" | "timeoutMs">
): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), config.timeoutMs)

  try {
    const res = await fetch(config.tokenUrl, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: buildBasicAuth(config.apiKey, config.apiSecret),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    })

    const text = await res.text()

    if (!res.ok) {
      throw new Error(
        `MPL OAuth token request failed: ${res.status} ${res.statusText} — ${text}`
      )
    }

    const data = safeParseJson(text) as MplTokenResponse | null
    if (!data?.access_token) {
      throw new Error(`MPL OAuth token response missing access_token: ${text}`)
    }

    return data.access_token
  } finally {
    clearTimeout(timer)
  }
}

// ─── Cached token accessor ───────────────────────────────────────────────────

export async function getMplToken(config: MplConfig): Promise<string> {
  const now = Date.now()

  if (_tokenCache && _tokenCache.expiresAt > now) {
    return _tokenCache.token
  }

  const token = await fetchMplToken(config)
  // expires_in = 3599 from live API; cache for (expires_in - buffer) seconds
  const expiresAt =
    now + (3599 - TOKEN_EXPIRY_BUFFER_SECONDS) * 1000

  _tokenCache = { token, expiresAt }
  return token
}

// ─── API request helper ───────────────────────────────────────────────────────

type ApiRequestOptions = {
  method: "GET" | "POST" | "DELETE" | "PATCH"
  path: string
  body?: unknown
  config: MplConfig
  token: string
}

export async function mplRequest<T = unknown>({
  method,
  path,
  body,
  config,
  token,
}: ApiRequestOptions): Promise<{ status: number; data: T; raw: string }> {
  const url = `${config.baseUrl}${path}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), config.timeoutMs)

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "X-Request-Id": newUuid(),
    "X-Accounting-Code": config.agreementCode,
    Accept: "application/json",
  }

  if (body !== undefined) {
    headers["Content-Type"] = "application/json"
  }

  try {
    const res = await fetch(url, {
      method,
      signal: controller.signal,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })

    const raw = await res.text()
    const data = (safeParseJson(raw) ?? raw) as T

    return { status: res.status, data, raw }
  } finally {
    clearTimeout(timer)
  }
}

// ─── Public API client ────────────────────────────────────────────────────────

export type CreateShipmentInput = {
  orderId: string
  orderRef: string
  recipientName: string
  recipientEmail: string
  recipientPhone: string
  recipientPostCode: string
  recipientCity: string
  recipientAddress: string
  /** Delivery mode: "HA" = home, "PP" = PostaPont */
  deliveryMode: "HA" | "PP"
  /** Required when deliveryMode === "PP" */
  parcelPickupSiteId?: string
  parcelPickupSiteName?: string
  /** Weight in grams */
  weightGrams: number
  /** Basic service code; defaults to "A_175_UZL" */
  basicServiceCode?: string
  remark?: string
}

export type CreateShipmentResult = {
  trackingNumber: string
  raw: unknown
  request: MplShipmentPayload
}

export async function createMplShipment(
  input: CreateShipmentInput,
  config: MplConfig
): Promise<CreateShipmentResult> {
  const token = await getMplToken(config)

  const payload: MplShipmentPayload = {
    shipment: {
      sender: {
        agreement: config.agreementCode,
        ...(config.sender.accountNo
          ? { accountNo: config.sender.accountNo }
          : {}),
        contact: {
          name: config.sender.name,
          email: config.sender.email,
          phone: config.sender.phone,
          organization: config.sender.name,
        },
        address: {
          postCode: config.sender.zip,
          city: config.sender.city,
          address: config.sender.address,
        },
      },
      shipmentDate: new Date().toISOString(),
      orderId: input.orderId,
      tag: config.agreementCode,
      item: [
        {
          customData1: input.orderId,
          customData2: input.orderRef,
          weight: {
            value: Math.max(1, Math.round(input.weightGrams)),
            unit: "G",
          },
          services: {
            basic: input.basicServiceCode ?? "A_175_UZL",
            deliveryMode: input.deliveryMode,
            extra: [],
          },
        },
      ],
      recipient: {
        contact: {
          name: input.recipientName,
          email: input.recipientEmail,
          phone: input.recipientPhone,
        },
        address: {
          postCode: input.recipientPostCode,
          city: input.recipientCity,
          address: input.recipientAddress,
          parcelPickupSite:
            input.deliveryMode === "PP"
              ? (input.parcelPickupSiteId ?? "")
              : "0",
          ...(input.remark ? { remark: input.remark } : {}),
        },
        disabled: false,
      },
      paymentMode: "UV_AT",
      packageRetention: 5,
    },
  }

  const { status, data, raw } = await mplRequest<Record<string, unknown>>({
    method: "POST",
    path: "/shipments",
    body: payload,
    config,
    token,
  })

  if (status < 200 || status >= 300) {
    throw new Error(
      `MPL createShipment failed: HTTP ${status} — ${raw}`
    )
  }

  // Response may be an object or an array — unwrap as needed
  const shipmentData: Record<string, unknown> = Array.isArray(data)
    ? ((data[0] as Record<string, unknown>) ?? {})
    : data

  const shipment = (shipmentData.shipment ??
    shipmentData) as Record<string, unknown>
  const trackingNumber =
    typeof shipment.trackingNumber === "string"
      ? shipment.trackingNumber
      : typeof shipmentData.trackingNumber === "string"
        ? shipmentData.trackingNumber
        : ""

  return { trackingNumber, raw: data, request: payload }
}

export async function cancelMplShipment(
  trackingNumber: string,
  config: MplConfig
): Promise<{ status: number; raw: string }> {
  const token = await getMplToken(config)
  const { status, raw } = await mplRequest<unknown>({
    method: "DELETE",
    path: `/shipments/${encodeURIComponent(trackingNumber)}`,
    config,
    token,
  })
  return { status, raw }
}

export async function getMplLabel(
  trackingNumber: string,
  config: MplConfig
): Promise<{ status: number; data: unknown; raw: string }> {
  const token = await getMplToken(config)
  return mplRequest<unknown>({
    method: "GET",
    path: `/shipments/${encodeURIComponent(trackingNumber)}/label`,
    config,
    token,
  })
}

export async function listMplDeliveryPlaces(
  config: MplConfig,
  params: Record<string, string> = {}
): Promise<MplDeliveryPlace[]> {
  const token = await getMplToken(config)
  const qs = new URLSearchParams(params).toString()
  const path = `/deliveryplace${qs ? `?${qs}` : ""}`
  const { data } = await mplRequest<unknown>({
    method: "GET",
    path,
    config,
    token,
  })
  return Array.isArray(data) ? (data as MplDeliveryPlace[]) : []
}
