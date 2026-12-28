import { expect } from "vitest";

// Require CRLF between records. Preserve commas, quotes and line breaks inside quoted fields.
export async function parseCsv(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const input = await response.text();
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n)/y;
  const rows: string[][] = [];
  let row: string[] = [];
  while (field.lastIndex < input.length) {
    const match = field.exec(input);
    if (!match) throw new Error("Invalid CSV field or line ending");
    row.push(match[1]?.replaceAll('""', '"') ?? match[2]!);
    if (match[3] === "\r\n") {
      rows.push(row);
      row = [];
    }
  }
  expect(row).toEqual([]);
  return rows;
}

export const csvNames = ["=", "+", "-", "@", "\t"].map((prefix) => prefix + 'Büro, "München"\n🦊');
