/**
 * MplFulfillmentService — Medusa v2 fulfillment provider for MPL / Magyar Posta.
 *
 * Register in medusa-config.ts:
 *   {
 *     resolve: "@opencue/medusa-mpl",
 *     id: "mpl",
 *   }
 *
 * Required env vars:
 *   MPL_API_KEY, MPL_API_SECRET, MPL_AGREEMENT_CODE, MPL_CUSTOMER_CODE
 *   MPL_SENDER_NAME, MPL_SENDER_ZIP, MPL_SENDER_CITY, MPL_SENDER_ADDRESS
 *   MPL_SENDER_PHONE, MPL_SENDER_EMAIL
 *   MPL_AUTO_CREATE   — set "true" to actually create shipments (default: false)
 *
 * Optional:
 *   MPL_WEIGHT_TIERS  — JSON array [{ max_kg, amount }] for weight-tier pricing
 *                       Default: [{ max_kg:10, amount:1567 },
 *                                 { max_kg:20, amount:2354 },
 *                                 { max_kg:40, amount:4717 }]
 *   MPL_WEIGHT_UNIT   — "g" (default) or "kg" — unit of variant.weight values
 *   MPL_CALCULATED_PRICE_TAX_INCLUSIVE — "true" if prices are tax-inclusive
 */

import { AbstractFulfillmentProviderService } from "@medusajs/framework/utils"
import type {
  CalculatedShippingOptionPrice,
  CalculateShippingOptionPriceContext,
  CreateFulfillmentResult,
  FulfillmentAddressDTO,
  FulfillmentItemDTO,
  FulfillmentOption,
  FulfillmentOrderDTO,
  Logger,
  ValidateFulfillmentDataContext,
} from "@medusajs/types"

import {
  buildMplConfig,
  createMplShipment,
  cancelMplShipment,
  type MplConfig,
  type CreateShipmentInput,
} from "../client/mpl.js"

// ─── Types ─────────────────────────────────────────────────────────────────────

type InjectedDependencies = {
  logger?: Logger
}

type MplFulfillmentOptions = Record<string, unknown>

type WeightTier = {
  max_kg: number
  amount: number
}

// ─── Constants ─────────────────────────────────────────────────────────────────

const DEFAULT_WEIGHT_TIERS: WeightTier[] = [
  { max_kg: 10, amount: 1567 },
  { max_kg: 20, amount: 2354 },
  { max_kg: 40, amount: 4717 },
]

const MPL_TRACKING_URL = (code: string) =>
  `https://www.posta.hu/nyomkovetes/nyitooldal?searchvalue=${encodeURIComponent(code)}`

/** Options that require a pickup point ID */
const PICKUP_OPTIONS = new Set([
  "mpl-csomagautomata",
  "mpl-postapont",
  "mpl-postan-marado",
])

/** Mapping of option ID → human-readable name */
const OPTION_NAMES: Record<string, string> = {
  "mpl-home": "MPL házhozszállítás",
  "mpl-csomagautomata": "MPL csomagautomata",
  "mpl-postapont": "MPL PostaPont",
  "mpl-postan-marado": "MPL postán maradó",
}

// ─── Service ───────────────────────────────────────────────────────────────────

class MplFulfillmentService extends AbstractFulfillmentProviderService {
  static identifier = "mpl"

  protected logger_?: Logger
  protected options_: MplFulfillmentOptions

  constructor(
    { logger }: InjectedDependencies = {},
    options: MplFulfillmentOptions = {}
  ) {
    super()
    this.logger_ = logger
    this.options_ = options
  }

  // ─── Weight-tier helpers ──────────────────────────────────────────────────

  private resolveNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return value
    if (typeof value === "string" && value.trim().length) {
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : null
    }
    return null
  }

  private normalizeWeightTiers(value: unknown): WeightTier[] | null {
    if (!Array.isArray(value)) return null
    const tiers = value
      .map((entry) => {
        if (!entry || typeof entry !== "object") return null
        const r = entry as Record<string, unknown>
        const maxKg = this.resolveNumber(r.max_kg ?? r.maxKg)
        const amount = this.resolveNumber(r.amount)
        if (maxKg === null || amount === null) return null
        return { max_kg: maxKg, amount }
      })
      .filter((e): e is WeightTier => Boolean(e))
      .sort((a, b) => a.max_kg - b.max_kg)
    return tiers.length ? tiers : null
  }

  private resolveWeightTiers(optionData: Record<string, unknown>): WeightTier[] {
    const fromOption = this.normalizeWeightTiers(
      optionData.weight_tiers ?? optionData.weightTiers
    )
    if (fromOption) return fromOption

    const fromOptions = this.normalizeWeightTiers(
      this.options_["weight_tiers"] ?? this.options_["weightTiers"]
    )
    if (fromOptions) return fromOptions

    const envTiers = process.env.MPL_WEIGHT_TIERS
    if (envTiers) {
      try {
        const fromEnv = this.normalizeWeightTiers(JSON.parse(envTiers))
        if (fromEnv) return fromEnv
      } catch {
        this.logger_?.warn("MPL: failed to parse MPL_WEIGHT_TIERS — using defaults")
      }
    }

    return DEFAULT_WEIGHT_TIERS
  }

  private resolveWeightUnit(optionData: Record<string, unknown>): "g" | "kg" {
    const unit =
      optionData.weight_unit ??
      this.options_["weight_unit"] ??
      process.env.MPL_WEIGHT_UNIT
    return unit === "kg" ? "kg" : "g"
  }

  private resolveItemWeightKg(weight: number | null, unit: "g" | "kg"): number {
    if (!weight || !Number.isFinite(weight)) return 0
    return unit === "kg" ? weight : weight / 1000
  }

  private resolveTierAmount(weightKg: number, tiers: WeightTier[]): number {
    for (const tier of tiers) {
      if (weightKg <= tier.max_kg) return tier.amount
    }
    return tiers.length ? tiers[tiers.length - 1].amount : 0
  }

  private resolveTieredAmount(
    context: CalculateShippingOptionPriceContext,
    optionData: Record<string, unknown>
  ): number | null {
    const items = Array.isArray(context?.items)
      ? (context.items as Array<{ quantity?: number | null; variant?: { weight?: number | null } | null }>)
      : []
    if (!items.length) return null

    const tiers = this.resolveWeightTiers(optionData)
    const unit = this.resolveWeightUnit(optionData)

    return items.reduce((total, item) => {
      const quantity =
        typeof item.quantity === "number" && Number.isFinite(item.quantity)
          ? item.quantity
          : 1
      const weightKg = this.resolveItemWeightKg(
        item.variant?.weight ?? null,
        unit
      )
      return total + this.resolveTierAmount(weightKg, tiers) * quantity
    }, 0)
  }

  private resolveTaxInclusive(): boolean {
    const v =
      this.options_["is_calculated_price_tax_inclusive"] ??
      process.env.MPL_CALCULATED_PRICE_TAX_INCLUSIVE
    return v === true || v === "true"
  }

  // ─── Config / weight helpers ──────────────────────────────────────────────

  private resolveConfig(): MplConfig {
    return buildMplConfig()
  }

  private resolveItemWeightGrams(
    items: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[]
  ): number {
    let total = 0
    for (const item of items) {
      const qty =
        typeof item.quantity === "number" && Number.isFinite(item.quantity)
          ? item.quantity
          : 1
      const variant = (item as unknown as Record<string, unknown>).variant as
        | Record<string, unknown>
        | undefined
      const weight = this.resolveNumber(variant?.weight ?? null)
      total += (weight ?? 0) * qty
    }
    return total > 0 ? total : 1000
  }

  // ─── AbstractFulfillmentProviderService interface ─────────────────────────

  async getFulfillmentOptions(): Promise<FulfillmentOption[]> {
    return Object.entries(OPTION_NAMES).map(([id, name]) => ({ id, name }))
  }

  async validateOption(_data: Record<string, unknown>): Promise<boolean> {
    return true
  }

  async validateFulfillmentData(
    optionData: Record<string, unknown>,
    data: Record<string, unknown>,
    context: ValidateFulfillmentDataContext
  ): Promise<Record<string, unknown>> {
    const option = context?.option as { id?: string } | undefined
    const optionId =
      (typeof optionData?.id === "string" ? optionData.id : undefined) ??
      option?.id ??
      (typeof data.option_id === "string" ? data.option_id : "")

    if (PICKUP_OPTIONS.has(optionId)) {
      const postalPontId = data.postapont_id
      if (typeof postalPontId !== "string" || !postalPontId.trim()) {
        const name = OPTION_NAMES[optionId] ?? optionId
        throw new Error(
          `${name}: "postapont_id" is required for this delivery method`
        )
      }
      return { ...data, option_id: optionId }
    }

    return data
  }

  async canCalculate(): Promise<boolean> {
    return true
  }

  async calculatePrice(
    optionData: Record<string, unknown>,
    _data: Record<string, unknown>,
    context: CalculateShippingOptionPriceContext
  ): Promise<CalculatedShippingOptionPrice> {
    const safeOptionData = optionData ?? {}
    const safeContext = (context ?? {}) as CalculateShippingOptionPriceContext

    const taxInclusive = this.resolveTaxInclusive()
    const tieredAmount = this.resolveTieredAmount(safeContext, safeOptionData)

    return {
      calculated_amount: tieredAmount ?? 0,
      is_calculated_price_tax_inclusive: taxInclusive,
    }
  }

  async createFulfillment(
    data: Record<string, unknown>,
    items: Partial<Omit<FulfillmentItemDTO, "fulfillment">>[],
    order: Partial<FulfillmentOrderDTO> | undefined,
    fulfillment: Record<string, unknown>
  ): Promise<CreateFulfillmentResult> {
    const fulfillmentData = (fulfillment.data ?? data) as Record<string, unknown>
    const optionId =
      (data.option_id as string | undefined) ??
      (fulfillmentData.option_id as string | undefined) ??
      ""

    // Manual-dispatch modes — return a marker so the merchant handles them
    if (optionId === "mpl-csomagautomata" || optionId === "mpl-postan-marado") {
      return {
        data: { ...fulfillmentData, option_id: optionId, manual_dispatch: true },
        labels: [],
      }
    }

    const config = this.resolveConfig()
    const isPostaPont = optionId === "mpl-postapont"
    const deliveryMode: "HA" | "PP" = isPostaPont ? "PP" : "HA"

    const parcelPickupSiteId =
      typeof fulfillmentData.postapont_id === "string"
        ? fulfillmentData.postapont_id
        : typeof data.postapont_id === "string"
          ? data.postapont_id
          : undefined

    const deliveryAddress = (fulfillment.delivery_address ??
      {}) as unknown as Partial<FulfillmentAddressDTO>
    const firstName = typeof deliveryAddress.first_name === "string" ? deliveryAddress.first_name : ""
    const lastName = typeof deliveryAddress.last_name === "string" ? deliveryAddress.last_name : ""
    const recipientName =
      `${firstName} ${lastName}`.trim() ||
      (typeof deliveryAddress.company === "string" ? deliveryAddress.company : "Unknown")

    const recipientEmail = typeof order?.email === "string" ? order.email : ""
    const recipientPhone = typeof deliveryAddress.phone === "string" ? deliveryAddress.phone : ""
    const recipientPostCode = typeof deliveryAddress.postal_code === "string" ? deliveryAddress.postal_code : ""
    const recipientCity = typeof deliveryAddress.city === "string" ? deliveryAddress.city : ""
    const recipientAddress = typeof deliveryAddress.address_1 === "string" ? deliveryAddress.address_1 : ""

    const orderId = typeof order?.id === "string" ? order.id : ""
    const orderRef =
      typeof order?.display_id !== "undefined" ? String(order.display_id) : orderId

    const weightGrams = this.resolveItemWeightGrams(items)

    const shipmentInput: CreateShipmentInput = {
      orderId,
      orderRef,
      recipientName,
      recipientEmail,
      recipientPhone,
      recipientPostCode,
      recipientCity,
      recipientAddress,
      deliveryMode,
      parcelPickupSiteId,
      weightGrams,
    }

    if (!config.autoCreate) {
      this.logger_?.info(
        `MPL: MPL_AUTO_CREATE=false — skipping shipment creation for order ${orderId}`
      )
      return {
        data: {
          option_id: optionId,
          auto_create_disabled: true,
          input: shipmentInput,
        },
        labels: [],
      }
    }

    try {
      const result = await createMplShipment(shipmentInput, config)
      this.logger_?.info(
        `MPL: created shipment for order ${orderId}, tracking: ${result.trackingNumber}`
      )
      return {
        data: {
          option_id: optionId,
          tracking_number: result.trackingNumber,
          tracking_url: result.trackingNumber
            ? MPL_TRACKING_URL(result.trackingNumber)
            : undefined,
          delivery_mode: deliveryMode,
          ...(isPostaPont && parcelPickupSiteId
            ? {
                postapont_id: parcelPickupSiteId,
                postapont_name: fulfillmentData.postapont_name,
                postapont_address: fulfillmentData.postapont_address,
              }
            : {}),
          mpl_request: result.request,
          mpl_response: result.raw,
        },
        labels: [],
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.logger_?.error(`MPL: createFulfillment failed for order ${orderId}: ${message}`)
      throw err
    }
  }

  async cancelFulfillment(
    data: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const trackingNumber =
      typeof data.tracking_number === "string"
        ? data.tracking_number
        : typeof (data.data as Record<string, unknown> | undefined)?.tracking_number === "string"
          ? ((data.data as Record<string, unknown>).tracking_number as string)
          : undefined

    if (!trackingNumber) {
      this.logger_?.info("MPL: cancelFulfillment — no tracking number stored, nothing to cancel")
      return {}
    }

    const config = this.resolveConfig()

    if (!config.autoCreate) {
      this.logger_?.info(
        `MPL: MPL_AUTO_CREATE=false — skipping cancel for tracking ${trackingNumber}`
      )
      return {}
    }

    try {
      const { status, raw } = await cancelMplShipment(trackingNumber, config)
      if (status >= 200 && status < 300) {
        this.logger_?.info(`MPL: cancelled shipment ${trackingNumber}`)
      } else {
        this.logger_?.warn(
          `MPL: cancel returned HTTP ${status} for ${trackingNumber}: ${raw}`
        )
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.logger_?.warn(
        `MPL: cancelFulfillment failed for ${trackingNumber}: ${message} — continuing`
      )
    }

    return {}
  }

  async createReturnFulfillment(): Promise<CreateFulfillmentResult> {
    return { data: {}, labels: [] }
  }
}

export default MplFulfillmentService
