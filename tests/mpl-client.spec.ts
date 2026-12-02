/**
 * Unit tests for MPL HTTP client.
 * fetch is mocked globally; no real HTTP calls are made.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  buildMplConfig,
  clearMplTokenCache,
  fetchMplToken,
  getMplToken,
  createMplShipment,
  cancelMplShipment,
  type MplConfig,
  type CreateShipmentInput,
} from "../src/client/mpl.js"

type MockResponse = {
  ok: boolean
  status: number
  statusText: string
  text: () => Promise<string>
}

const makeResponse = (status: number, body: unknown): MockResponse => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: status < 400 ? "OK" : "Error",
  text: async () => JSON.stringify(body),
})

const TOKEN_RESPONSE = {
  access_token: "mock-access-token-xyz",
  expires_in: 3599,
  token_type: "Bearer",
}

const CFG: MplConfig = buildMplConfig({
  apiKey: "test-key",
  apiSecret: "test-secret",
  agreementCode: "55555555",
  customerCode: "CUST001",
  baseUrl: "https://core.api.posta.hu/v2/mplapi",
  tokenUrl: "https://core.api.posta.hu/oauth2/token",
  timeoutMs: 5000,
  autoCreate: true,
  sender: {
    accountNo: "",
    name: "Test Sender",
    zip: "1051",
    city: "Budapest",
    address: "Vörösmarty tér 1.",
    phone: "+36201234567",
    email: "sender@example.com",
  },
})

const HA_INPUT: CreateShipmentInput = {
  orderId: "ord_01",
  orderRef: "1",
  recipientName: "Anna Kovács",
  recipientEmail: "anna@example.com",
  recipientPhone: "+36301234567",
  recipientPostCode: "1051",
  recipientCity: "Budapest",
  recipientAddress: "Vörösmarty tér 7.",
  deliveryMode: "HA",
  weightGrams: 500,
}

// ─── buildMplConfig ───────────────────────────────────────────────────────────

describe("buildMplConfig", () => {
  it("reads from env vars", () => {
    process.env.MPL_API_KEY = "env-key"
    const cfg = buildMplConfig()
    expect(cfg.apiKey).toBe("env-key")
    delete process.env.MPL_API_KEY
  })

  it("respects overrides", () => {
    const cfg = buildMplConfig({ timeoutMs: 9999 })
    expect(cfg.timeoutMs).toBe(9999)
  })

  it("autoCreate defaults to false", () => {
    delete process.env.MPL_AUTO_CREATE
    const cfg = buildMplConfig()
    expect(cfg.autoCreate).toBe(false)
  })
})

// ─── fetchMplToken ────────────────────────────────────────────────────────────

describe("fetchMplToken", () => {
  afterEach(() => vi.restoreAllMocks())

  it("sends POST with Basic auth and grant_type=client_credentials", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      makeResponse(200, TOKEN_RESPONSE) as unknown as Response
    )
    const token = await fetchMplToken(CFG)
    expect(token).toBe("mock-access-token-xyz")
    const [url, init] = spy.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(CFG.tokenUrl)
    expect(init.method).toBe("POST")
    const auth = (init.headers as Record<string, string>)["Authorization"]
    expect(auth).toMatch(/^Basic /)
    expect(init.body).toBe("grant_type=client_credentials")
  })

  it("throws on non-2xx token response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      makeResponse(401, { error: "Unauthorized" }) as unknown as Response
    )
    await expect(fetchMplToken(CFG)).rejects.toThrow("MPL OAuth token request failed: 401")
  })

  it("throws when access_token missing from response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      makeResponse(200, { expires_in: 3599 }) as unknown as Response
    )
    await expect(fetchMplToken(CFG)).rejects.toThrow("missing access_token")
  })
})

// ─── getMplToken (caching) ────────────────────────────────────────────────────

describe("getMplToken", () => {
  beforeEach(() => clearMplTokenCache())
  afterEach(() => vi.restoreAllMocks())

  it("calls fetch only once for two calls within TTL", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      makeResponse(200, TOKEN_RESPONSE) as unknown as Response
    )
    const t1 = await getMplToken(CFG)
    const t2 = await getMplToken(CFG)
    expect(t1).toBe(t2)
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

// ─── createMplShipment ────────────────────────────────────────────────────────

describe("createMplShipment", () => {
  beforeEach(() => clearMplTokenCache())
  afterEach(() => vi.restoreAllMocks())

  function mockFetchSequence(responses: { status: number; body: unknown }[]) {
    let idx = 0
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      const r = responses[idx++] ?? responses[responses.length - 1]
      return makeResponse(r.status, r.body) as unknown as Response
    })
  }

  it("sends HA shipment payload with correct structure", async () => {
    const spy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE) as unknown as Response)
      .mockResolvedValueOnce(makeResponse(201, { shipment: { trackingNumber: "MP123456789HU" } }) as unknown as Response)

    const result = await createMplShipment(HA_INPUT, CFG)
    expect(result.trackingNumber).toBe("MP123456789HU")

    // Check the shipment POST payload
    const [, init] = spy.mock.calls[1] as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.shipment.item[0].services.deliveryMode).toBe("HA")
    expect(body.shipment.item[0].services.extra).toEqual([])
    expect(body.shipment.recipient.address.parcelPickupSite).toBe("0")
    expect(body.shipment.sender.agreement).toBe(CFG.agreementCode)
  })

  it("builds PP payload with parcelPickupSite set", async () => {
    const spy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE) as unknown as Response)
      .mockResolvedValueOnce(makeResponse(201, { trackingNumber: "PP999" }) as unknown as Response)

    const ppInput: CreateShipmentInput = {
      ...HA_INPUT,
      deliveryMode: "PP",
      parcelPickupSiteId: "12345",
    }
    await createMplShipment(ppInput, CFG)

    const [, init] = spy.mock.calls[1] as [string, RequestInit]
    const body = JSON.parse(init.body as string)
    expect(body.shipment.item[0].services.deliveryMode).toBe("PP")
    expect(body.shipment.recipient.address.parcelPickupSite).toBe("12345")
  })

  it("throws on non-2xx response", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE) as unknown as Response)
      .mockResolvedValueOnce(makeResponse(400, { error: "Bad Request" }) as unknown as Response)

    await expect(createMplShipment(HA_INPUT, CFG)).rejects.toThrow("MPL createShipment failed: HTTP 400")
  })
})

// ─── cancelMplShipment ────────────────────────────────────────────────────────

describe("cancelMplShipment", () => {
  beforeEach(() => clearMplTokenCache())
  afterEach(() => vi.restoreAllMocks())

  it("sends DELETE to /shipments/{trackingNumber}", async () => {
    const spy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE) as unknown as Response)
      .mockResolvedValueOnce(makeResponse(200, {}) as unknown as Response)

    const { status } = await cancelMplShipment("MP123", CFG)
    expect(status).toBe(200)
    const [url, init] = spy.mock.calls[1] as [string, RequestInit]
    expect(url).toContain("/shipments/MP123")
    expect(init.method).toBe("DELETE")
  })
})
