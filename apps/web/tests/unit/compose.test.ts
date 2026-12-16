import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../../..");
const compose = readFileSync(resolve(root, "compose.yaml"), "utf8");
const dockerfile = readFileSync(resolve(root, "apps/web/Dockerfile"), "utf8");
const imagePin = /^[\w./-]+:\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?@sha256:[0-9a-f]{64}$/;

/** Read one service block from the Compose file. */
function service(name: string): string {
  const block = compose.split(/\n(?= {0,2}\S)/).find((part) => part.startsWith(`  ${name}:\n`));
  expect(block, name).toBeDefined();
  return block!;
}

describe("self-hosting with Compose", () => {
  it("pins all external images by exact tag and digest", () => {
    const images = [...compose.matchAll(/^ {4}image: (\S+)$/gm)].map((match) => match[1]);
    expect(images).toHaveLength(1);
    for (const image of images) expect(image).toMatch(imagePin);

    const stages = new Set<string>();
    for (const [, base, name] of dockerfile.matchAll(/^FROM (\S+) AS (\S+)$/gm)) {
      if (!stages.has(base!)) expect(base).toMatch(imagePin);
      stages.add(name!);
    }
    expect(stages).toEqual(new Set(["dependencies", "migrate", "build", "web"]));
    expect(dockerfile.match(/^FROM\s+/gm)).toHaveLength(stages.size);
  });

  it("publishes only the web port on loopback", () => {
    expect(compose.match(/^ {4}ports:/gm)).toHaveLength(1);
    expect(service("postgres")).not.toMatch(/^ {4}(ports|network_mode):/m);
    expect(service("web")).toContain('"127.0.0.1:${WEB_PORT:-3000}:3000"');
  });

  it("uses a separate migration service that must succeed before the web app starts", () => {
    const migrate = service("migrate");
    const web = service("web");
    expect(migrate).toContain("target: migrate");
    expect(web).toContain("target: web");
    for (const dependent of [migrate, web]) {
      expect(dependent).toContain(
        "depends_on:\n      postgres:\n        condition: service_healthy",
      );
    }
    expect(web).toContain("\n      migrate:\n        condition: service_completed_successfully");
    expect(dockerfile.match(/(?:^|\n)CMD .*"migrate", "deploy"/g)).toHaveLength(1);
    expect(dockerfile.split(/^FROM .* AS web$/m)[1]).toMatch(
      /^USER node\nEXPOSE 3000\nCMD \["node", "apps\/web\/server\.js"\]$/m,
    );
  });

  it("requires secrets at runtime without default values", () => {
    const password = "${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}";
    const url = `postgresql://devws:${password}@postgres:5432/devws`;
    expect(service("postgres")).toContain(`      POSTGRES_PASSWORD: ${password}\n`);
    expect(service("migrate")).toContain(`      DIRECT_URL: ${url}\n`);
    expect(service("web")).toContain(`      DATABASE_URL: ${url}\n`);
    expect(service("web")).toContain(
      "      BETTER_AUTH_SECRET: ${BETTER_AUTH_SECRET:?Set BETTER_AUTH_SECRET in .env}\n",
    );
    expect(service("web")).toContain("      AUTH_TRUSTED_PROXY: none\n");
    for (const key of ["GITHUB_PILOT_PRIVATE_KEY", "RESEND_API_KEY"]) {
      expect(service("web")).toContain(`      ${key}: ${"${"}${key}:-}\n`);
    }
    expect(dockerfile).not.toMatch(
      /\b(POSTGRES_PASSWORD|DATABASE_URL|DIRECT_URL|BETTER_AUTH_SECRET)\b/,
    );
  });
});
