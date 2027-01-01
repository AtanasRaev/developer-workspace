import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { join, parse, resolve, sep } from "node:path";

export type MailKind = "verify" | "reset" | "invitation";

export function captureDirectory(address: string): string {
  const url = new URL(address);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return `/tmp/devws-mail-${process.getuid!()}-${port}`;
}

export function captureFile(directory: string, kind: MailKind, address: string): string {
  const key = createHash("sha256").update(address.toLowerCase()).digest("hex");
  return join(directory, `${kind}-${key}`);
}

async function ensurePrivateDirectory(directory: string) {
  const uid = process.getuid!();
  const absolute = resolve(directory);
  let current = parse(absolute).root;
  const components = absolute.slice(current.length).split(sep);
  for (const component of ["", ...components]) {
    current = join(current, component);
    const leaf = current === absolute;
    if (leaf) {
      await mkdir(current, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    }
    const info = await lstat(current);
    const mode = info.mode & 0o7777;
    // A root-owned sticky directory can contain the app directory. Other users cannot replace it.
    const trustedParent =
      (info.uid === 0 || info.uid === uid) &&
      ((mode & 0o022) === 0 || (info.uid === 0 && (mode & 0o1000) !== 0));
    if (!info.isDirectory() || (leaf ? info.uid !== uid || mode !== 0o700 : !trustedParent)) {
      throw new Error("Unsafe mail capture directory.");
    }
  }
}

export async function captureMail(directory: string, kind: MailKind, to: string, value: string) {
  await ensurePrivateDirectory(directory);
  const destination = captureFile(directory, kind, to);
  const pending = `${destination}-${randomUUID()}`;
  const file = await open(
    pending,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      await file.writeFile(value);
    } finally {
      await file.close();
    }
    await rename(pending, destination);
  } finally {
    await rm(pending, { force: true });
  }
}
