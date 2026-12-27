// Archivio ZIP minimo (deflate), quanto basta per un file .xlsx.

import { crc32, deflateRawSync } from "node:zlib";

export type ZipEntry = [name: string, text: string];

const VERSION = 20; // 2.0: deflate
const UTF8_NAMES = 0x0800;
const DEFLATE = 8;
/** Data e ora DOS fisse (1980-01-01 00:00): il contenuto non dipende dall'orologio. */
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;
const LOCAL_HEADER_SIZE = 30;

type Entry = { name: Buffer; data: Buffer; rawSize: number; crc: number; offset: number };

/** Campi comuni all'intestazione locale e a quella centrale, dalla versione alla lunghezza del nome. */
function writeEntryFields(header: Buffer, start: number, entry: Entry) {
  header.writeUInt16LE(VERSION, start);
  header.writeUInt16LE(UTF8_NAMES, start + 2);
  header.writeUInt16LE(DEFLATE, start + 4);
  header.writeUInt16LE(DOS_TIME, start + 6);
  header.writeUInt16LE(DOS_DATE, start + 8);
  header.writeUInt32LE(entry.crc, start + 10);
  header.writeUInt32LE(entry.data.length, start + 14);
  header.writeUInt32LE(entry.rawSize, start + 18);
  header.writeUInt16LE(entry.name.length, start + 22);
}

function localHeader(entry: Entry): Buffer {
  const header = Buffer.alloc(LOCAL_HEADER_SIZE);
  header.writeUInt32LE(0x04034b50, 0);
  writeEntryFields(header, 4, entry);
  return header;
}

function centralHeader(entry: Entry): Buffer {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(VERSION, 4);
  writeEntryFields(header, 6, entry);
  header.writeUInt32LE(entry.offset, 42);
  return header;
}

function endRecord(count: number, directorySize: number, directoryOffset: number): Buffer {
  const record = Buffer.alloc(22);
  record.writeUInt32LE(0x06054b50, 0);
  record.writeUInt16LE(count, 8);
  record.writeUInt16LE(count, 10);
  record.writeUInt32LE(directorySize, 12);
  record.writeUInt32LE(directoryOffset, 16);
  return record;
}

export function zip(files: ZipEntry[]): Buffer {
  const contents: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [fileName, text] of files) {
    const raw = Buffer.from(text, "utf8");
    const entry: Entry = { name: Buffer.from(fileName, "utf8"), data: deflateRawSync(raw), rawSize: raw.length, crc: crc32(raw), offset };
    contents.push(localHeader(entry), entry.name, entry.data);
    directory.push(centralHeader(entry), entry.name);
    offset += LOCAL_HEADER_SIZE + entry.name.length + entry.data.length;
  }
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
  return Buffer.concat([...contents, ...directory, endRecord(files.length, directorySize, offset)]);
}
