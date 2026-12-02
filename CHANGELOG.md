# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2024-12-02

### Added
- Initial release
- `MplFulfillmentService` implementing `AbstractFulfillmentProviderService`
- Four fulfillment options: `mpl-home`, `mpl-csomagautomata`, `mpl-postapont`, `mpl-postan-marado`
- Shipment creation gated by `MPL_AUTO_CREATE` env var (default: `false`)
- Shipment cancellation (`DELETE /shipments/{trackingNumber}`)
- Label retrieval (`GET /shipments/{trackingNumber}/label`)
- OAuth 2.0 token caching (5-minute safety buffer before expiry)
- PartnerExtra XML feed parser for csomagautomata, PostaPont, and postán maradó points
- `isPostPoint="0"` filtering
- WGS coordinate support (comma decimal format)
- 15-minute in-memory feed cache with 24-hour stale fallback
- Route handlers: `GET /store/shipping-pickup/mpl-lockers` and `GET /store/shipping-pickup/mpl-postapont`
- Weight-tier based pricing configurable via `MPL_WEIGHT_TIERS` env var
