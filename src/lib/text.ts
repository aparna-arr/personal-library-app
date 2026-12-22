/** Lower case, no accents, no punctuation, single spaces. */
export function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/ß/g, 'ss')
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(/ł/g, 'l')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export const words = (s: string): string[] => normalize(s).split(' ').filter(Boolean);

const ARTICLES = new Set(['a', 'an', 'the']);
export const withoutArticle = (tokens: string[]) =>
  tokens.length > 1 && ARTICLES.has(tokens[0]!) ? tokens.slice(1) : tokens;

/** Reads dates that start with the year, as book apps write them. Others could be day or month first, so they are left out. */
export function toTimestamp(s: string | undefined): string | undefined {
  const [, year, month, day, time] = s?.trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](.+))?$/) ?? [];
  if (!year || Number(year) < 1900) return undefined;
  const date = `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}`;
  for (const candidate of time ? [`${date}T${time}`, date] : [date]) {
    const t = new Date(candidate);
    if (!Number.isNaN(t.getTime())) return t.toISOString();
  }
  return undefined;
}

/** How many typing mistakes to forgive in a word of this length. */
export const typosAllowed = (length: number) => (length >= 8 ? 2 : length >= 4 ? 1 : 0);

/** Edit distance where swapping two neighbouring letters counts once. Stops early above `max`. */
export function distance(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      let d = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2]! + 1);
      row.push(d);
      if (d < low) low = d;
    }
    if (low > max) return max + 1;
    before = prev;
    prev = row;
  }
  return prev[b.length]!;
}

/** Returns a clean ISBN-13, or undefined when the text is not a valid ISBN. */
export function toIsbn13(raw: unknown): string | undefined {
  // Goodreads writes ISBNs as ="0441013597" to stop Excel from changing them.
  const s = String(raw ?? '').replace(/[^0-9Xx]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(s)) return checkDigit13(s.slice(0, 12)) === s[12] ? s : undefined;
  // Spreadsheets drop leading zeros from numbers.
  const ten = /^\d{7,8}[\dX]$/.test(s) ? s.padStart(10, '0') : s;
  if (!/^\d{9}[\dX]$/.test(ten)) return undefined;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (ten[i] === 'X' ? 10 : Number(ten[i])) * (10 - i);
  if (sum % 11 !== 0) return undefined;
  const core = '978' + ten.slice(0, 9);
  return core + checkDigit13(core);
}

function checkDigit13(core: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}
