import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Request = {
  id: string;
  method: string;
  params: { subscriptions?: { type: string; pane_id?: string }[] };
};
type Call = { request: Request; socket: Socket };

export async function fakeHerdr(
  t: { after: (cleanup: () => void | Promise<void>) => void },
  endpoint?: string,
) {
  if (!endpoint) {
    const directory = await mkdtemp(join(tmpdir(), "devws-herdr-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    endpoint = join(directory, "SENSITIVE_herdr.sock");
  }

  const sockets = new Set<Socket>();
  const calls: Call[] = [];
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    let input = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      input += chunk;
      const newline = input.indexOf("\n");
      if (newline < 0) return;
      calls.push({ request: JSON.parse(input.slice(0, newline)) as Request, socket });
      input = input.slice(newline + 1);
    });
  });
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  t.after(close);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, resolve);
  });
  await chmod(endpoint, 0o600);

  return { endpoint, calls, close };
}

export function reply({ request, socket }: Call, result: unknown, stream = false) {
  const line = JSON.stringify({ id: request.id, result }) + "\n";
  if (stream) socket.write(line);
  else socket.end(line);
}

export async function until(predicate: () => boolean) {
  const end = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error("TEST_CONDITION_TIMEOUT");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
