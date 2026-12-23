import { fillDown, type Merge, type SheetRows } from './spreadsheet';

/** Thrown for files that are recognised but cannot be read, with the reason. */
export class XlsError extends Error {
  constructor(readonly reason: 'password' | 'too-old' | 'not-excel') {
    super(reason);
  }
}

/**
 * Reads the values in an older Excel file (.xls, Excel 97 to 2003).
 * The format is described in Microsoft's [MS-CFB] and [MS-XLS] documents.
 */
export function readXls(bytes: Uint8Array): SheetRows[] {
  const stream = workbookStream(bytes);
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  if (view.getUint16(0, true) !== 0x0809 || view.getUint16(4, true) !== 0x0600) throw new XlsError('too-old');

  let strings: string[] = [];
  let epoch = Date.UTC(1899, 11, 30);
  const sheets: { name: string; at: number; hidden: boolean }[] = [];
  const cellFormats: number[] = [];
  const dateFormats = new Set([14, 15, 16, 17, 22]);

  for (const { type, at, size, next } of records(view, 0)) {
    if (type === 0x2f) throw new XlsError('password');
    else if (type === 0x22 && view.getUint16(at, true)) epoch = Date.UTC(1904, 0, 1);
    else if (type === 0xe0) cellFormats.push(view.getUint16(at + 2, true));
    else if (type === 0x41e) {
      const pattern = new TextReader(view, [{ from: at + 2, to: at + size }]).read(2).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
      if (/[yd]/i.test(pattern)) dateFormats.add(view.getUint16(at, true));
    } else if (type === 0x85 && view.getUint8(at + 5) === 0) {
      const name = new TextReader(view, [{ from: at + 6, to: at + size }]).read(1);
      sheets.push({ name, at: view.getUint32(at, true), hidden: (view.getUint8(at + 4) & 3) !== 0 });
    } else if (type === 0xfc) {
      const parts = [{ from: at + 8, to: at + size }];
      // A long table of strings goes on in the records that follow.
      for (const more of records(view, next)) {
        if (more.type !== 0x3c) break;
        parts.push({ from: more.at, to: more.at + more.size });
      }
      const reader = new TextReader(view, parts);
      strings = Array.from({ length: view.getUint32(at + 4, true) }, () => reader.read(2));
    }
  }

  const number = (value: number, format: number) => {
    if (!dateFormats.has(cellFormats[format] ?? 0)) return String(value);
    const day = new Date(epoch + value * 86_400_000);
    return Number.isNaN(day.getTime()) ? String(value) : day.toISOString().slice(0, 10);
  };

  return sheets.map(({ name, at: start, hidden }) => {
    const rows: string[][] = [];
    const hiddenRows = new Set<number>();
    const merges: Merge[] = [];
    const put = (r: number, c: number, value: string) => {
      const row = (rows[r] ??= []);
      while (row.length < c) row.push('');
      row[c] = value;
    };
    let waiting: [number, number] | undefined;
    for (const { type, at, size } of records(view, start)) {
      const u16 = (offset: number) => view.getUint16(at + offset, true);
      if (type === 0xfd) put(u16(0), u16(2), strings[view.getUint32(at + 6, true)] ?? '');
      else if (type === 0xe5) {
        for (let i = 0; i < u16(0); i++) {
          const o = 2 + i * 8;
          if (u16(o + 4) === u16(o + 6)) merges.push({ top: u16(o), bottom: u16(o + 2), column: u16(o + 4) });
        }
      } else if (type === 0x204) put(u16(0), u16(2), new TextReader(view, [{ from: at + 6, to: at + size }]).read(2));
      else if (type === 0x203) put(u16(0), u16(2), number(view.getFloat64(at + 6, true), u16(4)));
      else if (type === 0x27e) put(u16(0), u16(2), number(smallNumber(view.getInt32(at + 6, true)), u16(4)));
      else if (type === 0xbd) {
        for (let i = 0; i < (size - 6) / 6; i++) put(u16(0), u16(2) + i, number(smallNumber(view.getInt32(at + 6 + i * 6, true)), u16(4 + i * 6)));
      } else if (type === 0x205 && !view.getUint8(at + 7)) put(u16(0), u16(2), view.getUint8(at + 6) ? 'TRUE' : 'FALSE');
      else if (type === 0x06) {
        if (u16(12) !== 0xffff) put(u16(0), u16(2), number(view.getFloat64(at + 6, true), u16(4)));
        else if (view.getUint8(at + 6) === 0) waiting = [u16(0), u16(2)];
        else if (view.getUint8(at + 6) === 1) put(u16(0), u16(2), view.getUint8(at + 8) ? 'TRUE' : 'FALSE');
      } else if (type === 0x207 && waiting) {
        put(...waiting, new TextReader(view, [{ from: at, to: at + size }]).read(2));
        waiting = undefined;
      } else if (type === 0x208 && u16(12) & 0x20) hiddenRows.add(u16(0));
    }
    for (const merge of merges) fillDown(rows, merge);
    const filled = Array.from(rows, (row, r) => ({ row: row ?? [], hidden: hiddenRows.has(r) })).filter(({ row }) => row.some((c) => c.trim()));
    return {
      name,
      hidden,
      rows: filled.filter((r) => !r.hidden).map((r) => r.row),
      hiddenRows: filled.filter((r) => r.hidden).map((r) => r.row),
    };
  });
}

/** Goes through one part of the workbook, up to its end mark. */
function* records(view: DataView, at: number) {
  while (at + 4 <= view.byteLength) {
    const type = view.getUint16(at, true);
    const size = view.getUint16(at + 2, true);
    if (type === 0x0a) return;
    yield { type, at: at + 4, size, next: at + 4 + size };
    at += 4 + size;
  }
}

/** Whole numbers and short decimals are packed into four bytes. */
function smallNumber(packed: number): number {
  let value: number;
  if (packed & 2) value = packed >> 2;
  else {
    const double = new DataView(new ArrayBuffer(8));
    double.setInt32(0, packed & ~3);
    value = double.getFloat64(0);
  }
  return packed & 1 ? value / 100 : value;
}

/** Reads text that may be split over several records. */
class TextReader {
  private part = 0;
  private at: number;

  constructor(private view: DataView, private parts: { from: number; to: number }[]) {
    this.at = parts[0]!.from;
  }

  /** Moves to the next record when this one is used up. */
  private step(): boolean {
    if (this.at < this.parts[this.part]!.to || this.part + 1 >= this.parts.length) return false;
    this.at = this.parts[++this.part]!.from;
    return true;
  }

  private skip(count: number) {
    while (count > 0) {
      this.step();
      const here = Math.min(count, this.parts[this.part]!.to - this.at);
      if (here <= 0) return;
      this.at += here;
      count -= here;
    }
  }

  read(lengthBytes: 1 | 2): string {
    this.step();
    const { view } = this;
    let left = lengthBytes === 1 ? view.getUint8(this.at) : view.getUint16(this.at, true);
    let flags = view.getUint8(this.at + lengthBytes);
    this.at += lengthBytes + 1;
    const styles = flags & 8 ? view.getUint16(this.at, true) : 0;
    if (flags & 8) this.at += 2;
    const extra = flags & 4 ? view.getUint32(this.at, true) : 0;
    if (flags & 4) this.at += 4;
    let text = '';
    while (left > 0) {
      // The rest of a split text starts by saying again how wide its letters are.
      if (this.step()) flags = view.getUint8(this.at++);
      const wide = flags & 1 ? 2 : 1;
      const count = Math.min(left, Math.floor((this.parts[this.part]!.to - this.at) / wide));
      if (count <= 0) break;
      for (let i = 0; i < count; i++, this.at += wide) text += String.fromCharCode(wide === 2 ? view.getUint16(this.at, true) : view.getUint8(this.at));
      left -= count;
    }
    this.skip(styles * 4 + extra);
    return text;
  }
}

/** Finds the workbook inside the container that older Office files use, which works like a small disk. */
function workbookStream(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (at: number) => view.getUint32(at, true);
  const LAST = 0xfffffffa;
  const sectorSize = 1 << view.getUint16(30, true);
  const miniSize = 1 << view.getUint16(32, true);
  const place = (sector: number) => (sector + 1) * sectorSize;

  const tableSectors: number[] = [];
  for (let i = 0; i < 109; i++) tableSectors.push(u32(76 + i * 4));
  for (let sector = u32(68), i = 0; sector < LAST && i < u32(72); i++) {
    for (let j = 0; j < sectorSize / 4 - 1; j++) tableSectors.push(u32(place(sector) + j * 4));
    sector = u32(place(sector) + sectorSize - 4);
  }
  const next: number[] = [];
  for (const sector of tableSectors.filter((s) => s < LAST)) for (let j = 0; j < sectorSize / 4; j++) next.push(u32(place(sector) + j * 4));

  const join = (start: number, links: number[], source: Uint8Array, size: number, from: (n: number) => number) => {
    const parts: Uint8Array[] = [];
    for (let s = start; s < LAST && parts.length <= links.length; s = links[s] ?? LAST) parts.push(source.subarray(from(s), from(s) + size));
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    return all;
  };
  const large = (start: number) => join(start, next, bytes, sectorSize, place);

  const folder = large(u32(48));
  const entries = new DataView(folder.buffer);
  const find = (match: (name: string, type: number) => boolean) => {
    for (let at = 0; at + 128 <= folder.length; at += 128) {
      const length = Math.max(0, entries.getUint16(at + 64, true) - 2);
      const name = new TextDecoder('utf-16le').decode(folder.subarray(at, at + length));
      if (match(name, folder[at + 66]!)) return { start: entries.getUint32(at + 116, true), size: entries.getUint32(at + 120, true) };
    }
    return undefined;
  };
  if (find((name) => name === 'EncryptedPackage')) throw new XlsError('password');
  const workbook = find((name) => name === 'Workbook');
  if (!workbook) throw new XlsError(find((name) => name === 'Book') ? 'too-old' : 'not-excel');
  if (workbook.size >= u32(56)) return large(workbook.start).subarray(0, workbook.size);

  // Small files are kept in smaller blocks inside another stream.
  const links = new DataView(large(u32(60)).buffer);
  const miniNext = Array.from({ length: links.byteLength / 4 }, (_, i) => links.getUint32(i * 4, true));
  const root = large(find((_, type) => type === 5)!.start);
  return join(workbook.start, miniNext, root, miniSize, (n) => n * miniSize).subarray(0, workbook.size);
}
