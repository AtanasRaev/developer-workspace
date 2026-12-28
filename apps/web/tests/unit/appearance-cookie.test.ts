import { expect, it } from "vitest";
import { appendSignInAppearanceCookie, readAppearance } from "@/lib/security/appearance-cookie";

it.each(["dark", "light"])("reads the exact %s value with the configured host prefix", (theme) => {
  const local = "http://localhost:3000";
  const secure = "https://workspace.example.invalid";
  const pair = "devws-appearance=" + theme;
  expect(readAppearance(local, "other=a; " + pair + "; next=b")).toBe(theme);
  expect(readAppearance(secure, "__Host-" + pair)).toBe(theme);
  expect(readAppearance(secure, pair)).toBeUndefined();
  expect(readAppearance(local, "__Host-" + pair)).toBeUndefined();
});

it.each([null, "", "LIGHT", "system", "%64ark", "dark=", " light", "dark ", "dark<script>"])(
  "ignores an absent or invalid appearance (%s)",
  (value) => {
    expect(
      readAppearance("http://localhost:3000", value === null ? null : "devws-appearance=" + value),
    ).toBeUndefined();
  },
);

it("omits the cookie on a failed response even with a recorded sign-in choice", () => {
  const response = new Response(null, { status: 401 });
  appendSignInAppearanceCookie(response, "http://localhost:3000", "DARK");
  expect(response.headers.getSetCookie()).toEqual([]);
});

it("omits the cookie on a successful response without a sign-in", () => {
  const response = new Response(null, { status: 200 });
  appendSignInAppearanceCookie(response, "http://localhost:3000", undefined);
  expect(response.headers.getSetCookie()).toEqual([]);
});
