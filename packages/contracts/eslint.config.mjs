import { defineConfig } from "eslint/config";
import nextTs from "eslint-config-next/typescript";

// The package uses the same TypeScript rules as apps/web. It has no React or Next.js code.
export default defineConfig([...nextTs]);
