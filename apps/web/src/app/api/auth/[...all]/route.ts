import { getAuth } from "@/lib/auth";

// The handler is resolved per request, so the build does not need authentication variables.
export function GET(request: Request): Promise<Response> {
  return getAuth().handler(request);
}

export function POST(request: Request): Promise<Response> {
  return getAuth().handler(request);
}
