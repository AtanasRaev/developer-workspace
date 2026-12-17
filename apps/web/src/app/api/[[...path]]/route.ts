import { notFoundHandler } from "@/lib/api/fallback";

// Each `/api` path that no other route matches, also `/api` itself. Each method gets
// 404 NOT_FOUND in the error envelope before any session check or database use. OPTIONS is
// exported too, so an unknown path does not get the automatic 204 answer of Next.js.
const handler = notFoundHandler("/api/[[...path]]");

export const GET = handler;
export const HEAD = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
export const OPTIONS = handler;
