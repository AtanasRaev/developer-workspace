import type { Readable } from "node:stream";

const invalid = Symbol("invalid frame");
const decoder = new TextDecoder("utf-8", { fatal: true });

export async function* readLocalJsonLines(
  input: Readable,
  maxBytes: number,
): AsyncGenerator<unknown> {
  const frame = Buffer.alloc(maxBytes);
  let length = 0;
  let oversized = false;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    for (let offset = 0; offset < bytes.length;) {
      const newline = bytes.indexOf(10, offset);
      const end = newline < 0 ? bytes.length : newline;
      const count = end - offset;
      oversized ||= length + count > maxBytes;
      if (!oversized) {
        bytes.copy(frame, length, offset, end);
        length += count;
      }
      if (newline < 0) break;

      let value: unknown = invalid;
      if (!oversized) {
        try {
          value = JSON.parse(decoder.decode(frame.subarray(0, length))) as unknown;
        } catch {
          // A frame error does not expose the input or the parser error.
        }
      }
      yield value;
      length = 0;
      oversized = false;
      offset = newline + 1;
    }
  }
  if (length || oversized) yield invalid;
}
