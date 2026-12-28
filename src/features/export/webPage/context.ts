// What the web page's sections share while they are written (Export as a web page): the credits they set as they print
// what needs one, read once by the footer, and the ids the page makes for itself from counters, never from a name or
// a record's id.

/** The credits the page's sections printed something for. */
export interface Credits {
  /** A forecast was printed: MET Norway's credit. */
  met: boolean;
  /** A place on OpenStreetMap or a hospital from its search was printed: its credit, as the PDF gives it. */
  osm: boolean;
  /** Each map picture's own credit. */
  maps: Set<string>;
}

export const noCredits = (): Credits => ({ met: false, osm: false, maps: new Set() });

/** A section's id on the page, by its place among the sections. */
export const sectionId = (index: number): string => `section-${String(index + 1)}`;

/** A day's call sheet's id on the page, by the day's place among the page's days. */
export const sheetId = (index: number): string => `day-${String(index + 1)}`;
