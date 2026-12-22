import { execFileSync } from "node:child_process";

function docsOnly(base, head) {
  if (![base, head].every((sha) => /^[0-9a-f]{40}$/.test(sha))) return false;
  // Include deletions and both sides of renames. Paths can contain newlines.
  const diff = execFileSync(
    "git",
    ["diff", "--ignore-submodules=none", "--no-renames", "--raw", "-z", `${base}...${head}`, "--"],
    { encoding: "utf8" },
  );
  if (!diff.endsWith("\0")) return false;
  // With --no-renames each raw record has one header and one path.
  const fields = diff.slice(0, -1).split("\0");
  if (fields.length % 2 !== 0) return false;
  for (let i = 0; i < fields.length; i += 2) {
    // Each side must be a regular file or absent (addition or deletion).
    if (!/^:(000000|100644|100755) (000000|100644|100755) /.test(fields[i])) return false;
    const path = fields[i + 1];
    if (path === "docs/getting-started.md") return false;
    if (!path.startsWith("docs/") && (path.includes("/") || !path.endsWith(".md"))) return false;
  }
  return true;
}

try {
  console.log(`docs_only=${docsOnly(process.env.PR_BASE_SHA, process.env.PR_HEAD_SHA)}`);
} catch {
  console.log("docs_only=false");
}
