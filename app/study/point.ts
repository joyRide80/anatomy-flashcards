import type {
  Catalog,
  PlateCatalog,
  PointPlate,
  Structure,
} from "@/lib/flashcards/types";

/** The decoded per-pixel map of a plate: 0 is background, n is plate.parts[n - 1]. */
export interface IdMap {
  size: number;
  ids: Uint16Array;
  parts: string[];
}

export interface PointResult {
  correct: boolean;
  /** Where the learner tapped, in plate pixels. */
  x: number;
  y: number;
  /** The atlas mesh under the tap, when it is not the target. */
  tappedPart?: string;
}

let plateCatalog: Promise<PlateCatalog> | undefined;

/** Plates are optional: without them, cards keep to recall and multiple choice. */
export function loadPlates() {
  plateCatalog ??= fetch("/cards/plates/catalog.json")
    .then((r) =>
      r.ok
        ? (r.json() as Promise<PlateCatalog>)
        : { version: 1 as const, plates: [] },
    )
    .catch(() => ({ version: 1 as const, plates: [] }));
  return plateCatalog;
}

/** How many of a structure's plates rotate through its reviews. */
const PLATES_PER_STRUCTURE = 3;

/** The plates that show this structure best, largest target first. */
export function platesFor(plates: readonly PointPlate[], structureId: string) {
  return plates
    .filter((p) => p.targets[structureId])
    .sort((a, b) => b.targets[structureId] - a.targets[structureId])
    .slice(0, PLATES_PER_STRUCTURE);
}

const maps = new Map<string, Promise<IdMap>>();

export function loadIdMap(plate: PointPlate) {
  let map = maps.get(plate.id);
  if (!map) {
    map = (async () => {
      const img = new Image();
      img.src = plate.idMap;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = plate.size;
      canvas.height = plate.size;
      // The map is data, not a picture: no colour conversion and no smoothing.
      const context = canvas.getContext("2d", {
        willReadFrequently: true,
        colorSpace: "srgb",
      })!;
      context.imageSmoothingEnabled = false;
      context.drawImage(img, 0, 0, plate.size, plate.size);
      const data = context.getImageData(0, 0, plate.size, plate.size).data;
      const ids = new Uint16Array(plate.size * plate.size);
      for (let i = 0; i < ids.length; i++) {
        const n = data[i * 4] + data[i * 4 + 1] * 256;
        ids[i] = n <= plate.parts.length ? n : 0;
      }
      return { size: plate.size, ids, parts: plate.parts };
    })();
    map.catch(() => maps.delete(plate.id));
    maps.set(plate.id, map);
  }
  return map;
}

export function partAt(map: IdMap, x: number, y: number) {
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (px < 0 || py < 0 || px >= map.size || py >= map.size) return undefined;
  const n = map.ids[py * map.size + px];
  return n ? map.parts[n - 1] : undefined;
}

/**
 * A tap counts when it lands on the target or within `tolerance` plate pixels
 * of it, because a fingertip covers more than the point it reports.
 */
export function judgeTap(
  map: IdMap,
  x: number,
  y: number,
  target: ReadonlySet<string>,
  tolerance: number,
): PointResult {
  const tapped = partAt(map, x, y);
  if (tapped && target.has(tapped)) return { correct: true, x, y };
  const r = Math.ceil(tolerance);
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > tolerance * tolerance) continue;
      const near = partAt(map, x + dx, y + dy);
      if (near && target.has(near)) return { correct: true, x, y };
    }
  return { correct: false, x, y, tappedPart: tapped };
}

/** The most specific catalogue structure for each mesh, e.g. a muscle head before the whole muscle. */
export function structureByPart(catalog: Catalog) {
  const byPart = new Map<string, Structure>();
  for (const s of catalog.structures)
    for (const part of s.parts) {
      const current = byPart.get(part);
      if (!current || s.parts.length < current.parts.length)
        byPart.set(part, s);
    }
  return byPart;
}
