/** The places there are maps of, in the order the start page lists them. */
export interface Place {
  /** Folder under public/maps/, as written by tools/fetch_area.py. */
  map: string;
  title: string;
  where: string;
  about: string;
}

export const PLACES: Place[] = [
  {
    map: "varingskollen",
    title: "Varingskollen",
    where: "Hakadal, Nittedal",
    about: "The local ski hill in Hakadal, north of Oslo: runs cut through the forest, on 2 m cells.",
  },
  {
    map: "kvitfjell",
    title: "Kvitfjell",
    where: "Gudbrandsdalen",
    about: "The 1994 Olympic downhill and the rest of the resort, Vesleseter included, on 3 m cells.",
  },
];
