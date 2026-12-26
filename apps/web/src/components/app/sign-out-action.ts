"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth";
import { getAuthEnv } from "@/lib/env/server";
import { withPageErrors } from "@/lib/page-errors";
import { sessionCookieName } from "@/lib/security/session-cookie";

// A native HTML form cannot send the JSON body that Better Auth requires.
// Keep the original Origin, cookie and forwarding headers for the guarded handler.
export async function signOutWithoutScripts() {
  await withPageErrors(async () => {
    const origin = getAuthEnv().BETTER_AUTH_URL;
    const incoming = await headers();
    if (incoming.get("origin") !== origin) throw new Error();
    const forwarded = new Headers(incoming);
    forwarded.delete("content-length");
    forwarded.set("content-type", "application/json");
    const result = await getAuth().handler(
      new Request(new URL("/api/auth/sign-out", origin), {
        method: "POST",
        headers: forwarded,
        body: "{}",
      }),
    );
    if (!result.ok) throw new Error();
    (await cookies()).delete({
      name: sessionCookieName(origin),
      path: "/",
      secure: origin.startsWith("https://"),
      httpOnly: true,
      sameSite: "lax",
    });
  });
  redirect("/sign-in");
}
