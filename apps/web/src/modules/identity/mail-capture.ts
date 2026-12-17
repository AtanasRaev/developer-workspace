import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type MailKind = "verify" | "reset" | "invitation";

export function captureFile(directory: string, kind: MailKind, address: string): string {
  const key = createHash("sha256").update(address.toLowerCase()).digest("hex");
  return join(directory, `${kind}-${key}`);
}

export async function captureMail(directory: string, kind: MailKind, to: string, value: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const destination = captureFile(directory, kind, to);
  const pending = `${destination}-${randomUUID()}`;
  try {
    await writeFile(pending, value, { flag: "wx", mode: 0o600 });
    await rename(pending, destination);
  } finally {
    await rm(pending, { force: true });
  }
}
