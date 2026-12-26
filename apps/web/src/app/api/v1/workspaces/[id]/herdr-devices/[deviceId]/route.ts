import { HerdrDeviceItem, HerdrId, RenameHerdrDeviceInput } from "@devws/contracts/herdr-values";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { renameHerdrDevice, revokeHerdrDevice } from "@/modules/herdr/devices";

const route = "/api/v1/workspaces/[id]/herdr-devices/[deviceId]";

const params = z.object({ id: z.string(), deviceId: HerdrId });

export const PATCH = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params,
  body: RenameHerdrDeviceInput,
  response: HerdrDeviceItem,
  async handle({ principal, params, body }) {
    return { data: await renameHerdrDevice(principal, params.id, params.deviceId, body.name) };
  },
});

export const DELETE = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params,
  body: z.strictObject({}),
  response: HerdrDeviceItem.omit({ name: true }),
  async handle({ principal, params }) {
    return { data: await revokeHerdrDevice(principal, params.id, params.deviceId) };
  },
});

export const { OPTIONS, GET, HEAD, POST, PUT } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, PATCH, DELETE",
);
