import "server-only";
import { ApiError } from "@/lib/api/errors";
import { exportJson } from "./serialization";
import type { ExportZip } from "./zip";

const PAGE_SIZE = 200;
const MAX_RECORDS = 20_000;

type ReadPage<Row> = (page: { skip: number; take: number }) => Promise<Row[]>;

async function* pages<Row>(read: ReadPage<Row>) {
  for (let skip = 0; ; skip += PAGE_SIZE) {
    const rows = await read({ skip, take: PAGE_SIZE });
    if (rows.length === 0) return;
    yield rows;
    if (rows.length < PAGE_SIZE) return;
  }
}

export class ExportRows {
  readonly counts: Record<string, number> = {};
  private total = 0;

  constructor(private zip: ExportZip) {}

  async json<Row>(
    entity: string,
    read: ReadPage<Row>,
    project: (row: Row) => unknown = (row) => row,
  ) {
    let count = 0;
    const countRows = (length: number) => {
      this.total += length;
      if (this.total > MAX_RECORDS) throw new ApiError("DATA_EXPORT_LIMIT");
    };

    await this.zip.add(
      `${entity}.json`,
      (async function* () {
        yield "[";
        for await (const rows of pages(read)) {
          countRows(rows.length);
          yield (
            (count > 0 ? ",\n" : "\n") + rows.map((row) => exportJson(project(row))).join(",\n")
          );
          count += rows.length;
        }
        yield count > 0 ? "\n]\n" : "]\n";
      })(),
    );
    this.counts[entity] = count;
  }

  async csv<Row>(entity: string, header: string, read: ReadPage<Row>, line: (row: Row) => string) {
    await this.zip.add(
      `${entity}.csv`,
      (async function* () {
        yield header;
        for await (const rows of pages(read)) {
          yield rows.map(line).join("");
        }
      })(),
    );
  }
}
