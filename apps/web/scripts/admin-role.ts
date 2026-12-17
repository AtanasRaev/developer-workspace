import { parseArgs } from "node:util";

async function readEmail() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024) throw new Error();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const blocked = [
    "CI",
    "VERCEL",
    "DEVWS_RUNTIME",
    "DEVWS_STANDALONE",
    "__NEXT_PRIVATE_STANDALONE_CONFIG",
  ];
  if (blocked.some((name) => process.env[name] !== undefined)) {
    console.error("Run the role command from a local checkout.");
    process.exitCode = 1;
    return;
  }

  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const { values } = parseArgs({
    args,
    options: {
      role: { type: "string" },
      apply: { type: "boolean", default: false },
    },
  });
  const { role, apply } = values;
  const url = process.env.ADMIN_ROLE_DATABASE_URL;
  const confirmTarget = process.env.ADMIN_ROLE_CONFIRM_TARGET;
  if ((role !== "ADMIN" && role !== "USER") || !url || !confirmTarget) throw new Error();

  const email = await readEmail();
  const { changePlatformRole } = await import("./admin-role-operation.ts");
  const ids = await changePlatformRole({ url, confirmTarget, email, role, apply });
  console.log(JSON.stringify(ids));
}

main().catch(() => {
  console.error(
    "Role operation failed. Check standard input, the arguments, target confirmation, and database access.",
  );
  process.exitCode = 1;
});
