import {
  DeleteHerdrProfile,
  DeletedHerdrProfile,
  HerdrProfile,
  UpdateHerdrProfile,
} from "@devws/contracts/herdr-profiles";
import { HerdrId } from "@devws/contracts/herdr-values";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { updateProfile, deleteProfile } from "@/modules/herdr/profiles";
const route = "/api/v1/workspaces/[id]/herdr-profiles/[profileId]";
const params = z.object({ id: z.string(), profileId: HerdrId });
export const PATCH = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params,
  body: UpdateHerdrProfile,
  response: HerdrProfile,
  async handle({ principal, params, body }) {
    return { data: await updateProfile(principal, params.id, params.profileId, body) };
  },
});
export const DELETE = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params,
  body: DeleteHerdrProfile,
  response: DeletedHerdrProfile,
  async handle({ principal, params, body }) {
    return { data: await deleteProfile(principal, params.id, params.profileId, body.revision) };
  },
});
export const { OPTIONS, GET, HEAD, POST, PUT } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, PATCH, DELETE",
);
