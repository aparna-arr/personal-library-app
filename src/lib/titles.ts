import { words } from './text';

/** Books sold under more than one English title. The first entry is a word of the author's name. */
const KNOWN: [string, ...string[]][] = [
  ['rowling', "Harry Potter and the Philosopher's Stone", "Harry Potter and the Sorcerer's Stone"],
  ['pullman', 'Northern Lights', 'The Golden Compass'],
  ['turton', 'The Seven Deaths of Evelyn Hardcastle', 'The 7½ Deaths of Evelyn Hardcastle'],
  ['handford', "Where's Wally?", "Where's Waldo?"],
  ['swarup', 'Q & A', 'Slumdog Millionaire'],
  ['rankin', 'Fleshmarket Close', 'Fleshmarket Alley'],
  ['bester', 'The Stars My Destination', 'Tiger! Tiger!'],
  ['wyndham', 'The Chrysalids', 'Re-Birth'],
  ['wyndham', 'The Kraken Wakes', 'Out of the Deeps'],
  ['camus', 'The Stranger', 'The Outsider', "L'Étranger"],
  ['proust', 'In Search of Lost Time', 'Remembrance of Things Past'],
  ['levi', 'If This Is a Man', 'Survival in Auschwitz'],
  ['levi', 'The Truce', 'The Reawakening'],
  ['dostoevsky', 'Demons', 'The Devils', 'The Possessed'],
  ['dostoyevsky', 'Demons', 'The Devils', 'The Possessed'],
  ['dostoevsky', 'Notes from Underground', 'Notes from the Underground'],
  ['dostoyevsky', 'Notes from Underground', 'Notes from the Underground'],
  ['høeg', "Miss Smilla's Feeling for Snow", "Smilla's Sense of Snow"],
  ['christie', 'And Then There Were None', 'Ten Little Indians'],
  ['christie', 'Murder on the Orient Express', 'Murder in the Calais Coach'],
  ['christie', 'Lord Edgware Dies', 'Thirteen at Dinner'],
  ['christie', 'Three Act Tragedy', 'Murder in Three Acts'],
  ['christie', 'Death in the Clouds', 'Death in the Air'],
  ['christie', 'The ABC Murders', 'The A.B.C. Murders', 'The Alphabet Murders'],
  ['christie', 'Dumb Witness', 'Poirot Loses a Client'],
  ['christie', "Hercule Poirot's Christmas", 'Murder for Christmas', 'A Holiday for Murder'],
  ['christie', 'One, Two, Buckle My Shoe', 'The Patriotic Murders'],
  ['christie', 'Five Little Pigs', 'Murder in Retrospect'],
  ['christie', 'Sparkling Cyanide', 'Remembered Death'],
  ['christie', 'Taken at the Flood', 'There Is a Tide'],
  ['christie', 'They Do It with Mirrors', 'Murder with Mirrors'],
  ['christie', 'After the Funeral', 'Funerals Are Fatal'],
  ['christie', '4.50 from Paddington', 'What Mrs. McGillicuddy Saw!'],
  ['christie', 'The Sittaford Mystery', 'The Murder at Hazelmoor'],
  ['christie', 'Destination Unknown', 'So Many Steps to Death'],
  ['christie', 'Hickory Dickory Dock', 'Hickory Dickory Death'],
  ['christie', "The Mirror Crack'd from Side to Side", "The Mirror Crack'd"],
  ['christie', "Why Didn't They Ask Evans?", 'The Boomerang Clue'],
  ['christie', 'The Hollow', 'Murder After Hours'],
  ['christie', 'Murder Is Easy', 'Easy to Kill'],
];

const plain = (title: string) => words(title).filter((w) => !/^(the|an?)$/.test(w)).join(' ');
const byTitle = new Map<string, { author: string; titles: string[] }[]>();
for (const [author, ...titles] of KNOWN) {
  for (const t of titles) byTitle.set(plain(t), [...(byTitle.get(plain(t)) ?? []), { author: words(author)[0]!, titles }]);
}

/** Other titles that the same book is sold under. */
export function otherTitles(title: string, author: string): string[] {
  const bare = title.replace(/\s*\([^)]*\)\s*$/, '');
  const entries = byTitle.get(plain(bare));
  if (!entries) return [];
  const names = words(author);
  return entries.filter((e) => names.includes(e.author)).flatMap((e) => e.titles.filter((t) => plain(t) !== plain(bare)));
}
