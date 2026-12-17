import "server-only";
import { mkdtemp, open, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import { ApiError } from "@/lib/api/errors";

export const MAX_ZIP_BYTES = 4_000_000;

interface ZipEntry {
  name: Buffer;
  start: number;
  size: number;
  crc: number;
}

// ZIP storage method 0. File sizes and CRCs go in the local headers and central directory.
export class ExportZip {
  private size = 0;
  private entries: ZipEntry[] = [];

  private constructor(
    private file: FileHandle,
    private signal: AbortSignal,
  ) {}

  static async create(signal: AbortSignal) {
    const directory = await mkdtemp(join(tmpdir(), "devws-export-"));
    const path = join(directory, "archive");
    let file: FileHandle | undefined;
    try {
      file = await open(path, "wx+", 0o600);
      // The OS frees storage when the last descriptor closes, also if the process stops.
      await unlink(path);
      await rmdir(directory);
      return new ExportZip(file, signal);
    } catch (error) {
      await file?.close();
      await unlink(path).catch(() => undefined);
      await rmdir(directory).catch(() => undefined);
      throw error;
    }
  }

  private async write(buffer: Buffer, position: number) {
    this.signal.throwIfAborted();
    if (position + buffer.length > MAX_ZIP_BYTES) throw new ApiError("DATA_EXPORT_LIMIT");
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesWritten } = await this.file.write(
        buffer,
        offset,
        buffer.length - offset,
        position + offset,
      );
      if (bytesWritten === 0) throw new Error("Export write stopped");
      offset += bytesWritten;
    }
    this.size = Math.max(this.size, position + offset);
  }

  async add(name: string, chunks: AsyncIterable<string> | Iterable<string>) {
    const entry: ZipEntry = { name: Buffer.from(name), start: this.size, size: 0, crc: 0 };
    const header = Buffer.alloc(30 + entry.name.length);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12); // 1980-01-01. The manifest supplies the actual export time.
    header.writeUInt16LE(entry.name.length, 26);
    entry.name.copy(header, 30);
    await this.write(header, this.size);
    for await (const chunk of chunks) {
      if (Buffer.byteLength(chunk) > MAX_ZIP_BYTES - this.size) {
        throw new ApiError("DATA_EXPORT_LIMIT");
      }
      const bytes = Buffer.from(chunk);
      await this.write(bytes, this.size);
      entry.crc = crc32(bytes, entry.crc);
      entry.size += bytes.length;
    }
    header.writeUInt32LE(entry.crc, 14);
    header.writeUInt32LE(entry.size, 18);
    header.writeUInt32LE(entry.size, 22);
    await this.write(header, entry.start);
    this.entries.push(entry);
  }

  async finish() {
    const start = this.size;
    for (const entry of this.entries) {
      const header = Buffer.alloc(46 + entry.name.length);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(20, 6);
      header.writeUInt16LE(33, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(entry.size, 20);
      header.writeUInt32LE(entry.size, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt32LE(entry.start, 42);
      entry.name.copy(header, 46);
      await this.write(header, this.size);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(this.size - start, 12);
    end.writeUInt32LE(start, 16);
    await this.write(end, this.size);
    return this.size;
  }

  stream(): ReadableStream<Uint8Array> {
    const stream = this.file.createReadStream({ start: 0, signal: this.signal });
    return Readable.toWeb(stream, { type: "bytes" }) as ReadableStream<Uint8Array>;
  }

  close() {
    return this.file.close();
  }
}
