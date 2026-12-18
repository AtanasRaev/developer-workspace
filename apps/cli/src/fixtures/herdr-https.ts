import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import type { RequestListener } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export async function syntheticHttps(
  t: { after: (cleanup: () => void | Promise<void>) => void },
  directory: string,
  receive: RequestListener,
) {
  const key = join(directory, "synthetic.pem");
  const cert = join(directory, "synthetic-cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  const server = createServer({ key: await readFile(key), cert: await readFile(cert) }, receive);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await ready;
  return { cert, origin: `https://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}
