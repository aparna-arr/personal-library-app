/** `read` is for books the person has read but not marked as owned, such as library loans. */
export type Status = 'owned' | 'wanted' | 'read';

export interface BookInfo {
  title: string;
  /** One or more names, separated by commas. */
  author: string;
  /** Further names from an import, such as co-authors. */
  also?: string;
  /** Always ISBN-13, digits only. */
  isbn?: string;
  year?: number;
  /** Open Library cover number. */
  coverId?: number;
}

export interface NewBook extends BookInfo {
  status: Status;
  /** When the book was added, if the import says so. */
  addedAt?: string;
  /** Set on books from Calibre: its id, and the details it had at the last import. */
  calibre?: { id: string; seen: BookInfo };
  /** The person chose the status in this app, so an import does not change it. */
  statusChosen?: true;
  /** Always a book of its own, even when it looks like one in the library. */
  separate?: true;
  /** Takes a book that is in the library as owned out of the owned ones, because it was only read. */
  notOwned?: true;
  /** What a search for the missing author gave. */
  authorLookup?: AuthorLookup;
}

export interface AuthorLookup {
  /** `found` was filled in by the app and not yet looked at. `checked` was settled by the person. */
  state: 'found' | 'unsure' | 'unknown' | 'checked';
  options: BookInfo[];
}

export interface Book extends NewBook {
  id: string;
  addedAt: string;
}
