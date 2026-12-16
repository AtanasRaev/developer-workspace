import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Service = {
  image?: string;
  build?: { target?: string };
  depends_on?: Record<string, { condition: string }>;
  environment?: Record<string, string>;
  ports?: unknown[];
};

const root = resolve(import.meta.dirname, "../../../..");
const compose = parse(readFileSync(resolve(root, "compose.yaml"), "utf8"), { merge: true }) as {
  services: Record<"postgres" | "migrate" | "web", Service>;
};
const { services } = compose;
const { postgres, migrate, web } = services;
const dockerfile = readFileSync(resolve(root, "apps/web/Dockerfile"), "utf8");
const imagePin = /^[\w./-]+:\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?@sha256:[0-9a-f]{64}$/;

describe("self-hosting with Compose", () => {
  it("pins all external images by exact tag and digest", () => {
    const images = Object.values(services).flatMap(({ image }) => (image ? [image] : []));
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
    expect(compose).not.toHaveProperty("include");
    const publishedPorts = Object.fromEntries(
      Object.entries(services).map(([name, service]) => [name, service.ports ?? []]),
    );
    expect(publishedPorts).toEqual({
      postgres: [],
      migrate: [],
      web: ["127.0.0.1:${WEB_PORT:-3000}:3000"],
    });
    for (const service of Object.values(services)) {
      expect(service).not.toHaveProperty("network_mode");
      expect(service).not.toHaveProperty("extends");
    }
  });

  it("uses a separate migration service that must succeed before the web app starts", () => {
    expect(migrate.build?.target).toBe("migrate");
    expect(web.build?.target).toBe("web");
    for (const dependent of [migrate, web]) {
      expect(dependent.depends_on?.postgres?.condition).toBe("service_healthy");
      expect(dependent).not.toHaveProperty("command");
      expect(dependent).not.toHaveProperty("entrypoint");
    }
    expect(web.depends_on?.migrate?.condition).toBe("service_completed_successfully");

    const [migrationBase, migrationStage] = dockerfile
      .split(/^FROM .* AS build$/m)[0]!
      .split(/^FROM .* AS migrate$/m);
    expect(migrationStage?.match(/^CMD .+$/gm)).toEqual([
      'CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]',
    ]);
    for (const stage of [migrationBase, migrationStage]) {
      expect(stage).not.toMatch(/^ENTRYPOINT /m);
    }
    expect(dockerfile.split(/^FROM .* AS web$/m)[1]).toContain(
      'USER node\nEXPOSE 3000\nCMD ["sh", "-c", "node --conditions=react-server startup/scripts/validate-server-env.ts && exec node apps/web/server.js"]',
    );
  });

  it("requires secrets at runtime without default values", () => {
    const password = "${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}";
    const url = `postgresql://devws:${password}@postgres:5432/devws`;
    expect(postgres.environment?.POSTGRES_PASSWORD).toBe(password);
    expect(migrate.environment?.DIRECT_URL).toBe(url);
    expect(web.environment?.DATABASE_URL).toBe(url);
    expect(web.environment?.BETTER_AUTH_SECRET).toBe(
      "${BETTER_AUTH_SECRET:?Set BETTER_AUTH_SECRET in .env}",
    );
    expect(web.environment?.AUTH_TRUSTED_PROXY).toBe("none");
    for (const key of ["GITHUB_PILOT_PRIVATE_KEY", "RESEND_API_KEY"]) {
      expect(web.environment?.[key]).toBe(`${"${"}${key}:-}`);
    }
    expect(dockerfile).not.toMatch(
      /\b(POSTGRES_PASSWORD|DATABASE_URL|DIRECT_URL|BETTER_AUTH_SECRET)\b/,
    );
  });
});
