import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import MplFulfillmentService from "./service.js"

export default ModuleProvider(Modules.FULFILLMENT, {
  services: [MplFulfillmentService],
})
