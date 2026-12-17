import { notFoundHandler, UNKNOWN_V1_ROUTE } from "@/lib/api/fallback";
import { checkUnknownPlatformRoute } from "@/modules/plans/authorization";

// Check the same scope as known admin endpoints before returning the shared response.
const handler = notFoundHandler(UNKNOWN_V1_ROUTE, checkUnknownPlatformRoute);

export const GET = handler;
export const HEAD = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
export const OPTIONS = handler;
