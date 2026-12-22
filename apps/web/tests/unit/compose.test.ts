import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
const imagePin =
  /^public\.ecr\.aws\/docker\/library\/[\w-]+:\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?@sha256:[0-9a-f]{64}$/;

describe("self-hosting with Compose", () => {
  it("pins all external images from the ECR Public mirror by exact tag and digest", () => {
    const images = Object.values(services).flatMap(({ image }) => (image ? [image] : []));
    expect(images).toHaveLength(1);
    for (const image of images) expect(image).toMatch(imagePin);

    const defaults = new Map(
      Array.from(dockerfile.matchAll(/^ARG (\w+)=(\S+)$/gm), ([, key, pin]) => [`\${${key}}`, pin]),
    );
    const stages = new Set<string>();
    for (const [, base, name] of dockerfile.matchAll(
      /^[ \t]*FROM[ \t]+(\S+)[ \t]+AS[ \t]+(\S+)[ \t]*$/gim,
    )) {
      if (!stages.has(base!)) expect(defaults.get(base!) ?? base).toMatch(imagePin);
      stages.add(name!);
    }
    expect(stages).toEqual(new Set(["dependencies", "migrate", "build", "web"]));
    expect(dockerfile.match(/^[ \t]*FROM[ \t]+/gim)).toHaveLength(stages.size);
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
      .split(/^[ \t]*FROM .* AS build[ \t]*$/im)[0]!
      .split(/^[ \t]*FROM .* AS migrate[ \t]*$/im);
    const commands = [...(migrationStage ?? "").matchAll(/^[ \t]*CMD[ \t]+(.+)$/gim)];
    expect(commands.map((match) => JSON.parse(match[1]!))).toEqual([
      [
        "sh",
        "-c",
        "./node_modules/.bin/prisma migrate deploy && exec node scripts/self-host-runtime-role.ts",
      ],
    ]);
    for (const stage of [migrationBase, migrationStage]) {
      expect(stage).not.toMatch(/^[ \t]*ENTRYPOINT[ \t]+/im);
    }
    expect(dockerfile.split(/^[ \t]*FROM .* AS web[ \t]*$/im)[1]).toContain(
      'USER node\nEXPOSE 3000\nCMD ["sh", "-c", "node --conditions=react-server startup/scripts/validate-server-env.ts && exec node apps/web/server.js"]',
    );
  });

  it("copies the local imports of both startup commands", () => {
    expect(dockerfile.match(/cp --parents (.+) \/startup/)?.[1]?.split(" ")).toEqual([
      "package.json",
      "scripts/validate-server-env.ts",
      "src/lib/env/server.ts",
      "src/lib/env/production.ts",
      "src/lib/env/mail.ts",
      "src/lib/env/billing.ts",
    ]);
    expect(dockerfile).toContain("COPY apps/web/src/lib/env/production.ts ./src/lib/env/");
    expect(dockerfile).toContain(
      "COPY apps/web/scripts/app-db-role.ts apps/web/scripts/self-host-runtime-role.ts ./scripts/",
    );
  });

  it("requires secrets at runtime without default values", () => {
    const password = "${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}";
    const url = `postgresql://devws:${password}@postgres:5432/devws`;
    expect(postgres.environment?.POSTGRES_PASSWORD).toBe(password);
    expect(migrate.environment?.DIRECT_URL).toBe(url);
    const runtimePassword = "${RUNTIME_DATABASE_PASSWORD:?Set RUNTIME_DATABASE_PASSWORD in .env}";
    expect(migrate.environment?.RUNTIME_DATABASE_PASSWORD).toBe(runtimePassword);
    expect(web.environment?.DATABASE_URL).toBe(
      `postgresql://devws_app_runtime:${runtimePassword}@postgres:5432/devws`,
    );
    expect(JSON.stringify(web)).not.toMatch(/POSTGRES_PASSWORD|DIRECT_URL|postgresql:\/\/devws:/);
    for (const service of [web, migrate]) expect(service).not.toHaveProperty("env_file");
    expect(web.environment?.BETTER_AUTH_SECRET).toBe(
      "${BETTER_AUTH_SECRET:?Set BETTER_AUTH_SECRET in .env}",
    );
    expect(web.environment?.AUTH_TRUSTED_PROXY).toBe("none");
    expect(web.environment?.TRUSTED_PROXY_HOPS).toBe("${TRUSTED_PROXY_HOPS-0}");
    for (const key of [
      "GITHUB_PILOT_PRIVATE_KEY",
      "RESEND_API_KEY",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "STRIPE_PRO_PRICE_ID",
    ]) {
      expect(web.environment?.[key]).toBe(`${"${"}${key}:-}`);
    }
    expect(dockerfile).not.toMatch(
      /\b(POSTGRES_PASSWORD|RUNTIME_DATABASE_PASSWORD|DATABASE_URL|DIRECT_URL|BETTER_AUTH_SECRET|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|STRIPE_PRO_PRICE_ID)\b/,
    );
  });
});

describe("public assets in the web image", () => {
  const check = dockerfile.match(/^RUN (mkdir -p apps\/web\/public[\s\S]+?)\nRUN /m)![1]!;
  let directory: string;
  let nested: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "devws-public-"));
    nested = join(directory, "apps/web/public/one/two");
    mkdirSync(nested, { recursive: true });
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function runCheck() {
    return spawnSync("sh", ["-c", check], { cwd: directory, encoding: "utf8" });
  }

  it(
    "accepts public assets with mixed-case extensions in nested directories",
    { timeout: 30_000 },
    () => {
      for (const name of ["Logo.PNG", "font.woff2", "site.webmanifest", "robots.txt"]) {
        writeFileSync(join(nested, name), "");
      }
      expect(runCheck().status).toBe(0);
    },
  );

  it.each(["backup.DUMP.GZ", "ID_RSA", "ID_ED25519", ".ENV.local", ".hidden.txt"])(
    "rejects the nested file %s",
    { timeout: 30_000 },
    (name) => {
      writeFileSync(join(nested, name), "");
      const result = runCheck();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("apps/web/public");
    },
  );

  it("rejects links and hidden directories", { timeout: 30_000 }, () => {
    const link = join(nested, "logo.png");
    symlinkSync("target.png", link);
    expect(runCheck().status).toBe(1);
    rmSync(link);
    mkdirSync(join(nested, ".hidden"));
    expect(runCheck().status).toBe(1);
  });
});
