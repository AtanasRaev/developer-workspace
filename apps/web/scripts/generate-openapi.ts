import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The contracts package uses extensionless TypeScript imports. Use Node's loader
// for the same source, with no application, database, or environment configuration.
const source = pathToFileURL(resolve(process.argv[2] ?? "packages/contracts/src") + "/").href;
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND" &&
        context.parentURL?.startsWith(source) &&
        specifier.startsWith(".")
      ) {
        return next(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});
const { buildOpenApiDocument } = await import(new URL("openapi.ts", source).href);
console.log(JSON.stringify(buildOpenApiDocument("better-auth.session_token")));
