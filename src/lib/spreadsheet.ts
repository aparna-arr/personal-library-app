import type { Table } from './importers';

export interface SheetRows {
  name: string;
  rows: Table;
  /** Rows hidden by a filter or by hand. The person does not see these in Excel. */
  hiddenRows: Table;
  hidden: boolean;
}

/** Reads every sheet of an Excel workbook (.xlsx) as plain text. */
export async function readWorkbook(file: Blob): Promise<SheetRows[]> {
  const [sheets, hidden] = await Promise.all([readCells(file), readHidden(file).catch(() => new Map<string, Hidden>())]);
  const text = (cell: unknown) => (cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? ''));
  return sheets.map(({ sheet: name, data }) => {
    const info = hidden.get(name);
    const cells = data.map((row) => row.map(text));
    for (const merge of info?.merges ?? []) fillDown(cells, merge);
    const filled = cells.map((row, r) => ({ row, hidden: !!info?.rows.has(r + 1) })).filter(({ row }) => row.some((c) => c.trim()));
    return {
      name,
      rows: filled.filter((r) => !r.hidden).map((r) => r.row),
      hiddenRows: filled.filter((r) => r.hidden).map((r) => r.row),
      hidden: !!info?.sheet,
    };
  });
}

/** Reads in the background, or in the foreground on a device where that fails. */
async function readCells(file: Blob) {
  try {
    const { default: read } = await import('read-excel-file/browser');
    const tooSlow = new Promise<never>((_, fail) => setTimeout(() => fail(new Error('No answer')), 20_000));
    return await Promise.race([read(file), tooSlow]);
  } catch {
    const { default: read } = await import('read-excel-file/universal-single-thread');
    return read(file);
  }
}

interface Hidden {
  sheet: boolean;
  /** Row numbers as Excel shows them, from 1. */
  rows: Set<number>;
  merges: Merge[];
}

export interface Merge {
  top: number;
  bottom: number;
  column: number;
}

/** A name in a cell merged over several rows belongs to each of those rows. Counts from 0. */
export function fillDown(rows: Table, { top, bottom, column }: Merge) {
  const value = rows[top]?.[column] ?? '';
  for (let r = top + 1; r <= bottom && r < rows.length; r++) {
    const row = (rows[r] ??= []);
    while (row.length <= column) row.push('');
    row[column] = value;
  }
}

const columnNumber = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** The reader above does not say what is hidden, so look that up in the workbook itself. */
async function readHidden(file: Blob): Promise<Map<string, Hidden>> {
  const open = await openZip(file);
  const parse = async (path: string) => new DOMParser().parseFromString((await open(path)) ?? '', 'application/xml');
  const links = new Map(
    [...(await parse('xl/_rels/workbook.xml.rels')).getElementsByTagNameNS('*', 'Relationship')].map((r) => [r.getAttribute('Id'), r.getAttribute('Target') ?? '']),
  );
  const result = new Map<string, Hidden>();
  for (const sheet of (await parse('xl/workbook.xml')).getElementsByTagNameNS('*', 'sheet')) {
    const id = [...sheet.attributes].find((a) => a.localName === 'id')?.value ?? null;
    const target = links.get(id) ?? '';
    const xml = (await open(target.startsWith('/') ? target.slice(1) : `xl/${target}`)) ?? '';
    const rows = new Set<number>();
    for (const [tag] of xml.matchAll(/<(?:\w+:)?row\s[^>]*>/g)) {
      if (/\shidden="(1|true)"/.test(tag)) rows.add(Number(/\sr="(\d+)"/.exec(tag)?.[1]));
    }
    const merges = [...xml.matchAll(/<(?:\w+:)?mergeCell\s[^>]*ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)]
      .filter(([, from, , to]) => from === to)
      .map(([, column, top, , bottom]) => ({ column: columnNumber(column!), top: Number(top) - 1, bottom: Number(bottom) - 1 }));
    result.set(sheet.getAttribute('name') ?? '', { sheet: /hidden/i.test(sheet.getAttribute('state') ?? ''), rows, merges });
  }
  return result;
}

/** Gives access to the text files inside a zip file, which is what an .xlsx file is. */
async function openZip(file: Blob): Promise<(path: string) => Promise<string | undefined>> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a zip file');
  const entries = new Map<string, { method: number; size: number; at: number }>();
  for (let i = 0, p = view.getUint32(end + 16, true); i < view.getUint16(end + 10, true); i++) {
    const nameLength = view.getUint16(p + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLength));
    entries.set(name, { method: view.getUint16(p + 10, true), size: view.getUint32(p + 20, true), at: view.getUint32(p + 42, true) });
    p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  return async (path) => {
    const entry = entries.get(path);
    if (!entry) return undefined;
    const start = entry.at + 30 + view.getUint16(entry.at + 26, true) + view.getUint16(entry.at + 28, true);
    const data = new Blob([bytes.subarray(start, start + entry.size)]);
    return entry.method === 0 ? data.text() : new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
}
