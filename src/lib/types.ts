export type Status = 'owned' | 'wanted';

export interface BookInfo {
  title: string;
  /** One or more names, separated by commas. */
  author: string;
  /** Always ISBN-13, digits only. */
  isbn?: string;
  year?: number;
  /** Open Library cover number. */
  coverId?: number;
}

export interface NewBook extends BookInfo {
  status: Status;
}

export interface Book extends NewBook {
  id: string;
  addedAt: string;
}
