import { expect, it } from "vitest";
import { readAppearance } from "@/lib/security/appearance-cookie";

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
