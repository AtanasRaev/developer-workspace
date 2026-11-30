import { buildOpenApiDocument } from "@devws/contracts";
import { apiHandler } from "@/lib/api/handler";

export const GET = apiHandler({
  route: "/api/v1/openapi.json",
  auth: false,
  async handle() {
    return Response.json(buildOpenApiDocument());
  },
});
