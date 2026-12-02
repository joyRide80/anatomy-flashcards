export type Category = "bone" | "muscle" | "ligament" | "joint" | "artery";

/** A card subject: one structure (left/right meshes merged) or a composite such as a whole muscle. */
export interface Structure {
  id: string;
  en: string;
  /** Latin terms, preferred term first. */
  la: string[];
  category: Category;
  /** Every atlas mesh belonging to the structure, both sides. */
  parts: string[];
  /** Side the 3D explorer frames on. Cards highlight every part, both sides. */
  focus: string[];
  /** Structure ids of the pieces that make up a composite. */
  members?: string[];
  images: CardImage[];
}

export interface CardImage {
  src: string;
  /** Anatomical viewing direction, e.g. "anterior". */
  view: string;
}

/** A Latin collective term (e.g. "costae") that expands to several structures. */
export interface StructureGroup {
  id: string;
  en: string;
  la: string[];
  members: string[];
}

export interface Catalog {
  version: number;
  sources: string[];
  structures: Structure[];
  groups: StructureGroup[];
}

export type Grade = "again" | "hard" | "good" | "easy";
export type Phase = "learning" | "review" | "relearning";

export interface CardState {
  phase: Phase;
  step: number;
  ease: number;
  /** Days. */
  interval: number;
  reps: number;
  lapses: number;
  /** Epoch milliseconds. */
  due: number;
}

export interface DeckItem {
  structureId: string;
  /** The term as the learner wrote it. */
  label: string;
  note?: string;
}

export interface Deck {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  newPerDay: number;
  items: DeckItem[];
}

export interface DeckProgress {
  deckId: string;
  cards: Record<string, CardState>;
  newToday: { day: string; count: number };
}

export interface ReviewLog {
  id?: number;
  deckId: string;
  structureId: string;
  grade: Grade;
  at: number;
  phase: Phase;
  interval: number;
  due: number;
}

/** An unhighlighted regional picture for "point to it" cards, with a per-pixel map of what is drawn where. */
export interface PointPlate {
  id: string;
  /** The definition this plate was peeled from, when it is one of several layers. */
  group?: string;
  /** Anatomical viewing direction, e.g. "anterior". */
  view: string;
  /** The picture shown to the learner. */
  image: string;
  /** Lossless PNG; a pixel's red + 256 × green is a 1-based index into `parts`, 0 is background. */
  idMap: string;
  size: number;
  /** Atlas mesh ids drawn on the plate. */
  parts: string[];
  /** Catalogue structures large enough to tap here, with their visible pixel count. */
  targets: Record<string, number>;
}

export interface PlateCatalog {
  version: 1;
  plates: PointPlate[];
}
