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

const UNITS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

const RUN_TOGETHER = new RegExp(`^(${TENS.join('|')})(${UNITS.slice(1, 10).join('|')})$`);

/** Writes numbers one way: "nineteen eighty four" becomes "1984" and "slaughterhouse five" becomes "slaughterhouse 5". */
export function withDigits(given: string[]): string[] {
  // "eightyfour"
  const tokens = given.flatMap((t) => t.match(RUN_TOGETHER)?.slice(1) ?? [t]);
  const out: string[] = [];
  let i = 0;
  /** Reads a number below 100. */
  const small = (): number | undefined => {
    const ten = TENS.indexOf(tokens[i] ?? '');
    if (ten >= 0) {
      i++;
      const unit = UNITS.indexOf(tokens[i] ?? '');
      if (unit > 0 && unit < 10) {
        i++;
        return (ten + 2) * 10 + unit;
      }
      return (ten + 2) * 10;
    }
    const unit = UNITS.indexOf(tokens[i] ?? '');
    if (unit < 0) return undefined;
    i++;
    return unit;
  };
  while (i < tokens.length) {
    let value = small();
    if (value === undefined) {
      out.push(tokens[i++]!);
      continue;
    }
    if (tokens[i] === 'hundred' || tokens[i] === 'thousand') {
      value *= tokens[i++] === 'hundred' ? 100 : 1000;
      const more = small();
      if (more !== undefined) value += more;
    } else if (value >= 10 && value < 100) {
      // Years are read in two halves.
      const start = i;
      const half = small();
      if (half !== undefined && half >= 10) value = value * 100 + half;
      else i = start;
    }
    out.push(String(value));
  }
  return out;
}

const NOT_NAMES = new Set('mr mrs ms dr the a an and or of in on to at for with from my your his her our their edition volume vol book part novel stories series'.split(' '));

/** Whether words look like a person: "Jane Austen", "J.R.R. Tolkien", "Ursula K. Le Guin". */
export function looksLikeName(s: string): boolean {
  const parts = s.trim().split(/\s+/);
  return (
    parts.length >= 2 &&
    parts.length <= 5 &&
    /^\p{Lu}/u.test(parts[0]!) &&
    /^\p{Lu}/u.test(parts.at(-1)!) &&
    parts.every((p) => /^(\p{L}[\p{L}.'’-]*)$/u.test(p) && (/^\p{Lu}/u.test(p) || /^(de|la|le|du|van|von|der|den|di|da|del|bin|al)$/.test(p)) && !NOT_NAMES.has(p.toLowerCase().replace(/\.$/, '')))
  );
}

/** Excel takes the title "11/22/63" for a date and stores 1963-11-22. Gives back what was typed. */
export function undate(title: string): string {
  const [, y1, m1, d1, m2, d2, y2] = title.trim().match(/^(?:(\d{4})-(\d\d)-(\d\d)|(\d{1,2})\/(\d{1,2})\/(\d{4}))$/) ?? [];
  const [year, month, day] = [y1 ?? y2, m1 ?? m2, d1 ?? d2];
  return year ? `${Number(month)}/${Number(day)}/${year.slice(2)}` : title;
}

const BRITISH: Record<string, string> = { colour: 'color', colours: 'colors', centre: 'center', grey: 'gray', honour: 'honor', favourite: 'favorite', neighbour: 'neighbor', theatre: 'theater', goodnight: 'good night', armour: 'armor', harbour: 'harbor', labour: 'labor', jewellery: 'jewelry', saviour: 'savior', travellers: 'travelers', traveller: 'traveler' };
/** Spells words one way, so "The Colour of Magic" is "The Color of Magic". */
export const oneSpelling = (tokens: string[]) => tokens.flatMap((t) => (Object.hasOwn(BRITISH, t) ? BRITISH[t]!.split(' ') : [t]));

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
