import { crc32 } from "node:zlib";
import { expect } from "vitest";

export async function exportFiles(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-type")).toBe("application/zip");
  const zip = Buffer.from(await response.arrayBuffer());
  expect(Number(response.headers.get("content-length"))).toBe(zip.length);
  const files: Record<string, string> = {};
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    expect(zip.readUInt16LE(offset + 8)).toBe(0);
    const length = zip.readUInt32LE(offset + 18);
    const nameStart = offset + 30;
    const start = nameStart + zip.readUInt16LE(offset + 26);
    const contents = zip.subarray(start, start + length);
    expect(crc32(contents)).toBe(zip.readUInt32LE(offset + 14));
    files[zip.toString("utf8", nameStart, start)] = contents.toString("utf8");
    offset = start + length;
  }
  expect(zip.readUInt32LE(offset)).toBe(0x02014b50);
  expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
  expect(zip.readUInt16LE(zip.length - 12)).toBe(Object.keys(files).length);
  const manifest = JSON.parse(files["manifest.json"]!);
  const counts = Object.fromEntries(
    Object.entries(files)
      .filter(([name]) => name.endsWith(".json") && name !== "manifest.json")
      .map(([name, contents]) => {
        const rows: unknown = JSON.parse(contents);
        expect(Array.isArray(rows), name).toBe(true);
        return [name.slice(0, -5), (rows as unknown[]).length];
      }),
  );
  expect(manifest.counts).toEqual(counts);
  return files;
}
