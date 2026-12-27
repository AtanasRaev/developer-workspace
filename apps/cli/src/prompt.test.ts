import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { promptToken } from "./prompt.ts";

test("hidden input explains an unsupported key without showing the key or entry", async () => {
  for (const key of ["\x1b[A", "\x1b", "\t", "я", "\x03", "\x04", "a".repeat(101)]) {
    const input = Object.assign(new PassThrough(), {
      isTTY: true,
      isRaw: false,
      setRawMode(on: boolean) {
        this.isRaw = on;
      },
    });
    const stderr = Object.assign(new PassThrough(), { isTTY: true });
    const result = promptToken("Credential", { input, stderr });
    input.end("PLANTED_SECRET" + key);
    await assert.rejects(result, (error: Error) => {
      assert.equal(stderr.read().toString(), "Credential: \n");
      assert.equal(input.isRaw, false);
      assert.ok(!error.message.includes(key));
      assert.doesNotMatch(error.message, /PLANTED/);
      if (key === "\x03" || key === "\x04")
        assert.equal(error.message, "Token entry was cancelled.");
      else if (key.length > 100) assert.match(error.message, /limit is 100/);
      else
        assert.match(
          error.message,
          /key.*letters, digits and symbols.*arrow keys, Esc, Tab.*layouts/,
        );
      return true;
    });
  }
});
