import { HerdrDeviceItem, HerdrId } from "@devws/contracts/herdr-values";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { revokeHerdrDevice } from "@/modules/herdr/devices";

const route = "/api/v1/workspaces/[id]/herdr-devices/[deviceId]";

export const DELETE = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params: z.object({ id: z.string(), deviceId: HerdrId }),
  body: z.strictObject({}),
  response: HerdrDeviceItem,
  async handle({ principal, params }) {
    return { data: await revokeHerdrDevice(principal, params.id, params.deviceId) };
  },
});

export const { OPTIONS, GET, HEAD, POST, PUT, PATCH } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, DELETE",
);
