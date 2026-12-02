/**
 * Unit tests for MplFulfillmentService.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import MplFulfillmentService from "../src/provider/service.js"
import { clearMplTokenCache } from "../src/client/mpl.js"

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
  access_token: "mock-token",
  expires_in: 3599,
  token_type: "Bearer",
}

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}

function withConfig(overrides: Record<string, string> = {}) {
  setEnv({
    MPL_API_KEY: "key",
    MPL_API_SECRET: "secret",
    MPL_AGREEMENT_CODE: "55555555",
    MPL_CUSTOMER_CODE: "CUST",
    MPL_SENDER_NAME: "Test Sender",
    MPL_SENDER_ZIP: "1051",
    MPL_SENDER_CITY: "Budapest",
    MPL_SENDER_ADDRESS: "Vörösmarty tér 1.",
    MPL_SENDER_PHONE: "+36201234567",
    MPL_SENDER_EMAIL: "sender@example.com",
    ...overrides,
  })
}

function clearConfig() {
  setEnv({
    MPL_API_KEY: undefined,
    MPL_API_SECRET: undefined,
    MPL_AGREEMENT_CODE: undefined,
    MPL_CUSTOMER_CODE: undefined,
    MPL_AUTO_CREATE: undefined,
    MPL_WEIGHT_TIERS: undefined,
  })
}

// ─── getFulfillmentOptions ────────────────────────────────────────────────────

describe("MplFulfillmentService.getFulfillmentOptions", () => {
  it("returns four options", async () => {
    const svc = new MplFulfillmentService()
    const opts = await svc.getFulfillmentOptions()
    const ids = opts.map((o) => o.id)
    expect(ids).toContain("mpl-home")
    expect(ids).toContain("mpl-csomagautomata")
    expect(ids).toContain("mpl-postapont")
    expect(ids).toContain("mpl-postan-marado")
    expect(ids).toHaveLength(4)
  })
})

// ─── validateFulfillmentData ──────────────────────────────────────────────────

describe("MplFulfillmentService.validateFulfillmentData", () => {
  it("accepts mpl-home without postapont_id", async () => {
    const svc = new MplFulfillmentService()
    await expect(
      svc.validateFulfillmentData({ id: "mpl-home" }, {}, {} as never)
    ).resolves.not.toThrow()
  })

  it("accepts mpl-postapont with postapont_id", async () => {
    const svc = new MplFulfillmentService()
    const result = await svc.validateFulfillmentData(
      { id: "mpl-postapont" },
      { postapont_id: "12345" },
      {} as never
    )
    expect(result.postapont_id).toBe("12345")
  })

  it("throws for mpl-postapont without postapont_id", async () => {
    const svc = new MplFulfillmentService()
    await expect(
      svc.validateFulfillmentData({ id: "mpl-postapont" }, {}, {} as never)
    ).rejects.toThrow("postapont_id")
  })

  it("throws for mpl-csomagautomata without postapont_id", async () => {
    const svc = new MplFulfillmentService()
    await expect(
      svc.validateFulfillmentData({ id: "mpl-csomagautomata" }, {}, {} as never)
    ).rejects.toThrow("postapont_id")
  })
})

// ─── canCalculate ─────────────────────────────────────────────────────────────

describe("MplFulfillmentService.canCalculate", () => {
  it("always returns true", async () => {
    const svc = new MplFulfillmentService()
    expect(await svc.canCalculate()).toBe(true)
  })
})

// ─── calculatePrice ───────────────────────────────────────────────────────────

describe("MplFulfillmentService.calculatePrice", () => {
  it("uses default weight tiers when no items", async () => {
    const svc = new MplFulfillmentService()
    const result = await svc.calculatePrice({}, {}, {} as never)
    expect(result.calculated_amount).toBe(0)
  })

  it("applies correct weight tier for 5kg item", async () => {
    const svc = new MplFulfillmentService()
    const ctx = {
      items: [{ quantity: 1, variant: { weight: 5000 } }], // 5000g = 5kg → tier 1 (≤10kg) = 1567
    } as never
    const result = await svc.calculatePrice({}, {}, ctx)
    expect(result.calculated_amount).toBe(1567)
  })

  it("applies correct weight tier for 15kg item", async () => {
    const svc = new MplFulfillmentService()
    const ctx = {
      items: [{ quantity: 1, variant: { weight: 15000 } }], // 15kg → tier 2 (≤20kg) = 2354
    } as never
    const result = await svc.calculatePrice({}, {}, ctx)
    expect(result.calculated_amount).toBe(2354)
  })

  it("multiplies by quantity", async () => {
    const svc = new MplFulfillmentService()
    const ctx = {
      items: [{ quantity: 3, variant: { weight: 5000 } }],
    } as never
    const result = await svc.calculatePrice({}, {}, ctx)
    expect(result.calculated_amount).toBe(1567 * 3)
  })

  it("respects custom weight tiers from env", async () => {
    process.env.MPL_WEIGHT_TIERS = JSON.stringify([{ max_kg: 5, amount: 999 }, { max_kg: 20, amount: 1999 }])
    const svc = new MplFulfillmentService()
    const ctx = { items: [{ quantity: 1, variant: { weight: 3000 } }] } as never
    const result = await svc.calculatePrice({}, {}, ctx)
    expect(result.calculated_amount).toBe(999)
    delete process.env.MPL_WEIGHT_TIERS
  })
})

// ─── createFulfillment – dry-run ─────────────────────────────────────────────

describe("MplFulfillmentService.createFulfillment – dry-run", () => {
  beforeEach(() => { withConfig(); clearMplTokenCache() })
  afterEach(() => { clearConfig(); vi.restoreAllMocks() })

  it("returns dry-run data without calling fetch when MPL_AUTO_CREATE=false", async () => {
    const spy = vi.spyOn(globalThis, "fetch")
    const svc = new MplFulfillmentService()
    const result = await svc.createFulfillment(
      { option_id: "mpl-home" },
      [],
      { id: "ord_01", display_id: 1, email: "test@example.com" } as never,
      {
        id: "ful_01",
        delivery_address: { first_name: "Test", last_name: "User", postal_code: "1051", city: "Budapest", address_1: "Fő utca 1.", phone: "+361" },
      } as never
    )
    expect(spy).not.toHaveBeenCalled()
    expect(result.data?.auto_create_disabled).toBe(true)
    expect(result.labels).toHaveLength(0)
  })

  it("returns manual_dispatch=true for mpl-csomagautomata", async () => {
    const spy = vi.spyOn(globalThis, "fetch")
    const svc = new MplFulfillmentService()
    const result = await svc.createFulfillment(
      { option_id: "mpl-csomagautomata" },
      [],
      undefined,
      { id: "ful_01" } as never
    )
    expect(spy).not.toHaveBeenCalled()
    expect(result.data?.manual_dispatch).toBe(true)
  })

  it("returns manual_dispatch=true for mpl-postan-marado", async () => {
    const svc = new MplFulfillmentService()
    const result = await svc.createFulfillment(
      { option_id: "mpl-postan-marado" },
      [],
      undefined,
      { id: "ful_01" } as never
    )
    expect(result.data?.manual_dispatch).toBe(true)
  })
})

// ─── createFulfillment – live ─────────────────────────────────────────────────

describe("MplFulfillmentService.createFulfillment – live", () => {
  beforeEach(() => { withConfig({ MPL_AUTO_CREATE: "true" }); clearMplTokenCache() })
  afterEach(() => { clearConfig(); vi.restoreAllMocks() })

  it("calls MPL API and returns tracking number", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE) as unknown as Response)
      .mockResolvedValueOnce(makeResponse(201, { shipment: { trackingNumber: "MP987654321HU" } }) as unknown as Response)

    const svc = new MplFulfillmentService()
    const result = await svc.createFulfillment(
      { option_id: "mpl-home" },
      [],
      { id: "ord_01", display_id: 1, email: "test@example.com" } as never,
      {
        id: "ful_01",
        delivery_address: { first_name: "Test", last_name: "User", postal_code: "1051", city: "Budapest", address_1: "Fő utca 1.", phone: "+361" },
      } as never
    )
    expect(result.data?.tracking_number).toBe("MP987654321HU")
    expect(result.data?.tracking_url).toContain("MP987654321HU")
  })
})

// ─── cancelFulfillment ───────────────────────────────────────────────────────

describe("MplFulfillmentService.cancelFulfillment", () => {
  beforeEach(() => { withConfig(); clearMplTokenCache() })
  afterEach(() => { clearConfig(); vi.restoreAllMocks() })

  it("no-ops when MPL_AUTO_CREATE=false", async () => {
    const spy = vi.spyOn(globalThis, "fetch")
    const svc = new MplFulfillmentService()
    await svc.cancelFulfillment({ tracking_number: "MP123" })
    expect(spy).not.toHaveBeenCalled()
  })

  it("no-ops when no tracking number", async () => {
    withConfig({ MPL_AUTO_CREATE: "true" })
    const spy = vi.spyOn(globalThis, "fetch")
    const svc = new MplFulfillmentService()
    await svc.cancelFulfillment({})
    expect(spy).not.toHaveBeenCalled()
  })

  it("calls DELETE when autoCreate=true and tracking number present", async () => {
    withConfig({ MPL_AUTO_CREATE: "true" })
    const spy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(200, TOKEN_RESPONSE) as unknown as Response)
      .mockResolvedValueOnce(makeResponse(200, {}) as unknown as Response)

    const svc = new MplFulfillmentService()
    await svc.cancelFulfillment({ tracking_number: "MP123456" })
    expect(spy).toHaveBeenCalledTimes(2)
    const [url] = spy.mock.calls[1] as [string]
    expect(url).toContain("/shipments/MP123456")
  })
})

describe("MplFulfillmentService.createReturnFulfillment", () => {
  it("returns empty data and labels", async () => {
    const svc = new MplFulfillmentService()
    const result = await svc.createReturnFulfillment()
    expect(result).toEqual({ data: {}, labels: [] })
  })
})
