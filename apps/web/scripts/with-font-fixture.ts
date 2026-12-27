import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command) throw new Error("Specify a build or test command.");
  const require = createRequire(import.meta.url);
  const font = await readFile(
    require.resolve("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"),
  );
  const directory = await mkdtemp(join(tmpdir(), "devws-font-"));
  const server = createServer((request, response) => {
    if (request.url !== "/inter.woff2") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "font/woff2" }).end(font);
  });

  try {
    await once(server.listen(0, "127.0.0.1"), "listening");
    const { port } = server.address() as AddressInfo;
    const fixture = join(directory, "fixture.cjs");
    const css = `/* latin */
@font-face {
  font-family: 'Inter';
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
  src: url(http://127.0.0.1:${port}/inter.woff2) format('woff2');
}`;
    const url = "https://fonts.googleapis.com/css2?family=Inter:wght@100..900&display=swap";
    await writeFile(fixture, `module.exports = ${JSON.stringify({ [url]: css })};\n`);
    const child = spawn(command, args, {
      stdio: "inherit",
      env: { ...process.env, NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fixture },
    });
    const [exitCode] = await once(child, "exit");
    process.exitCode = exitCode ?? 1;
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
}

main().catch(() => {
  console.error("Could not run the command with the local font fixture.");
  process.exitCode = 1;
});
