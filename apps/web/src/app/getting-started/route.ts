import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function GET() {
  const guide = await readFile(resolve(process.cwd(), "../../docs/getting-started.md"), "utf8");
  return new Response(guide, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
