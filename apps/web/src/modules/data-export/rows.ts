import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { exportJson } from "./serialization";
import { MAX_ZIP_BYTES, type ExportZip } from "./zip";

const SIZE_PAGE_ROWS = 200;
const FIXED_PAGE_ROWS = 50;
const MAX_RECORDS = 20_000;
const BATCH_BYTES = 256 * 1024;
const FIXED_ROW_BYTES = 512;

type Page = { skip: number; take: number };
type ReadPage<Row> = (page: Page) => Promise<Row[]>;
type MeasurePage = (page: Page) => Promise<{ bytes: number }[]>;

// The size query must use the same snapshot, filter, and order as the data query.
export function measureRows(db: Prisma.TransactionClient, query: Prisma.Sql): MeasurePage {
  return ({ skip, take }) => db.$queryRaw(Prisma.sql`${query} LIMIT ${take} OFFSET ${skip}`);
}

async function* pages<Row>(read: ReadPage<Row>, measure?: MeasurePage) {
  let skip = 0;
  for (;;) {
    if (!measure) {
      // These selections contain scalars with bounded lengths.
      const rows = await read({ skip, take: FIXED_PAGE_ROWS });
      yield rows;
      if (rows.length < FIXED_PAGE_ROWS) return;
      skip += rows.length;
      continue;
    }

    const sizes = await measure({ skip, take: SIZE_PAGE_ROWS });
    let start = 0;
    while (start < sizes.length) {
      let end = start;
      let bytes = 0;
      while (end < sizes.length) {
        const fieldBytes = sizes[end]!.bytes;
        if (fieldBytes > MAX_ZIP_BYTES) throw new ApiError("DATA_EXPORT_LIMIT");
        const rowBytes = fieldBytes + FIXED_ROW_BYTES;
        // A row above the batch budget is read on its own.
        if (end > start && bytes + rowBytes > BATCH_BYTES) break;
        bytes += rowBytes;
        end++;
      }
      yield await read({ skip: skip + start, take: end - start });
      start = end;
    }
    if (sizes.length < SIZE_PAGE_ROWS) return;
    skip += sizes.length;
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
    measure?: MeasurePage,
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
        for await (const rows of pages(read, measure)) {
          countRows(rows.length);
          for (const row of rows) {
            yield (count > 0 ? ",\n" : "\n") + exportJson(project(row));
            count++;
          }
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
          for (const row of rows) yield line(row);
        }
      })(),
    );
  }
}
