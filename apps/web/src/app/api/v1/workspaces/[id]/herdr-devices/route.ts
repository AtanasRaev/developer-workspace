import {
  HerdrCredential,
  HerdrDeviceItem,
  HerdrEnrollmentInput,
} from "@devws/contracts/herdr-values";
import { HerdrDeviceWithProfiles } from "@devws/contracts/herdr-profiles";
import { z } from "zod";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { enrollHerdrDevice, listHerdrDevices } from "@/modules/herdr/devices";

const route = "/api/v1/workspaces/[id]/herdr-devices";
const params = z.object({ id: z.string() });

export const GET = apiHandler({
  route,
  params,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  response: HerdrDeviceWithProfiles.array(),
  async handle({ principal, params }) {
    return { data: await listHerdrDevices(principal, params.id, true) };
  },
});

export const POST = apiHandler({
  route,
  params,
  auth: true,
  logRequest: false,
  body: HerdrEnrollmentInput,
  response: HerdrDeviceItem.extend({ credential: HerdrCredential }),
  successStatus: 201,
  async handle({ principal, params, body }) {
    return { data: await enrollHerdrDevice(principal, params.id, body.name) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
