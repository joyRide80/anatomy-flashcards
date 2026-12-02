import assert from "node:assert/strict";
import { readFile, readdir, access } from "node:fs/promises";
import {
  buildLatinIndex,
  normalizeLatin,
  parseUpload,
} from "../lib/flashcards/latin.ts";
import { preferredLatinByPart } from "../lib/flashcards/catalog.ts";
import { introduce, schedule, pickNext, LEARNING_STEPS } from "../lib/srs.ts";
import { vertebralKind } from "../lib/flashcards/vertebrae.ts";

const atlas = JSON.parse(
  await readFile(new URL("../public/models/atlas.json", import.meta.url)),
);
const catalog = JSON.parse(
  await readFile(new URL("../public/cards/catalog.json", import.meta.url)),
);
const meshes = new Set(atlas.parts.map((p) => p.id));
const ids = new Set();
const referenced = new Set();

for (const s of catalog.structures) {
  assert.ok(!ids.has(s.id), `Duplicate structure ${s.id}`);
  ids.add(s.id);
  assert.ok(
    ["bone", "muscle", "ligament", "joint", "artery"].includes(s.category),
    `${s.id} category`,
  );
  assert.ok(
    s.parts.length && s.parts.every((p) => meshes.has(p)),
    `${s.id} parts`,
  );
  assert.ok(
    s.focus.length && s.focus.every((p) => s.parts.includes(p)),
    `${s.id} focus`,
  );
  assert.ok(
    s.images.length,
    `${s.id} has no rendered image; run scripts/render-cards.mjs`,
  );
  for (const img of s.images) {
    await access(new URL(`../public${img.src}`, import.meta.url));
    referenced.add(img.src.split("/").pop());
  }
}
for (const s of catalog.structures)
  for (const m of s.members ?? []) assert.ok(ids.has(m), `${s.id} member ${m}`);
for (const g of catalog.groups) {
  assert.ok(g.la.length && g.members.length > 1, `${g.id} group`);
  for (const m of g.members) assert.ok(ids.has(m), `${g.id} member ${m}`);
}
const files = (
  await readdir(new URL("../public/cards/img/", import.meta.url))
).filter((f) => f.endsWith(".webp"));
const orphans = files.filter((f) => !referenced.has(f));
assert.deepEqual(orphans, [], "Unreferenced card images");

// The vertebral deck has isolated views; the main catalogue keeps its
// contextual views for the whole-body and custom decks.
const isolated = JSON.parse(
  await readFile(
    new URL("../public/cards/vertebrae/catalog.json", import.meta.url),
  ),
);
const vertebralIds = catalog.structures
  .filter(vertebralKind)
  .map((s) => s.id)
  .sort();
assert.deepEqual(Object.keys(isolated).sort(), vertebralIds);
const isolatedFiles = new Set();
for (const [id, images] of Object.entries(isolated)) {
  assert.ok(images.length, `${id} has no isolated image`);
  for (const image of images) {
    assert.ok(image.src.startsWith(`/cards/vertebrae/${id}-`));
    await access(new URL(`../public${image.src}`, import.meta.url));
    isolatedFiles.add(image.src.split("/").pop());
  }
}
assert.deepEqual(
  (
    await readdir(new URL("../public/cards/vertebrae/", import.meta.url))
  ).filter((name) => name.endsWith(".webp") && !isolatedFiles.has(name)),
  [],
  "Unreferenced isolated vertebra images",
);

// Latin matching.
assert.equal(
  normalizeLatin("M. Biceps-Brachii dexter"),
  normalizeLatin("musculus bicepsbrachii"),
);
assert.equal(normalizeLatin("Costa 1"), "costa i");
const index = buildLatinIndex(catalog);
const latinByPart = preferredLatinByPart(catalog);
assert.equal(latinByPart.get("FJ3413"), "pars ascendens aortae");
assert.equal(latinByPart.get("FJ3411"), "arcus aortae");
const expect = (term, status, id) => {
  const r = index.match(term);
  assert.equal(r.status, status, `${term}: ${r.status}`);
  if (id)
    assert.equal(r.candidates[0].id, id, `${term}: ${r.candidates[0]?.id}`);
};
expect("M. biceps brachii", "exact", "biceps-brachii");
expect("musculus deltoideus", "exact", "deltoid");
expect("Os femoris", "exact", "femur");
expect("Lig. plantare longum", "exact", "long-plantar-ligament");
expect("Costa 1", "exact", "first-rib");
expect("Costae", "group", "group-rib");
expect("m. bizeps brachi", "suggested", "biceps-brachii");
expect("Caput longum", "ambiguous");
expect("qwertz", "none");
assert.deepEqual(
  parseUpload("Latin;Note\nM. biceps brachii; arm\n\n# comment\nFemur"),
  [{ term: "M. biceps brachii", note: "arm" }, { term: "Femur" }],
);

// Scheduling.
const t = 1_000_000;
let card = introduce(t);
assert.equal(card.due, t + LEARNING_STEPS[0]);
card = schedule(card, "good", card.due);
assert.equal(card.phase, "learning");
card = schedule(card, "good", card.due);
assert.equal(card.phase, "review");
assert.equal(card.interval, 1);
const lapsed = schedule(schedule(card, "good", card.due), "again", card.due);
assert.equal(lapsed.phase, "relearning");
assert.equal(lapsed.lapses, 1);
const deck = catalog.structures.slice(0, 3);
assert.equal(pickNext(deck, {}, t, 0), null);
assert.equal(pickNext(deck, {}, t, 5).kind, "learn");

// "Point to it" plates: every pixel of an ID map must name a mesh on its plate.
const { inflateSync } = await import("node:zlib");
/** Decodes the 8-bit RGBA PNGs a canvas writes. */
function decodePng(buffer) {
  assert.equal(buffer.toString("latin1", 1, 4), "PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      assert.ok(
        body[8] === 8 && body[9] === 6 && body[12] === 0,
        "ID map must be 8-bit RGBA, not interlaced",
      );
    } else if (type === "IDAT") data.push(body);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= 4 ? out[y * stride + x - 4] : 0;
      const b = y ? out[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y ? out[(y - 1) * stride + x - 4] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const predictor = [
        0,
        a,
        b,
        (a + b) >> 1,
        pa <= pb && pa <= pc ? a : pb <= pc ? b : c,
      ][filter];
      out[y * stride + x] = (v + predictor) & 0xff;
    }
  }
  return { width, height, pixels: out };
}

const plates = JSON.parse(
  await readFile(
    new URL("../public/cards/plates/catalog.json", import.meta.url),
  ),
).plates;
const structureIds = new Set(catalog.structures.map((s) => s.id));
for (const plate of plates) {
  await access(new URL(`../public${plate.image}`, import.meta.url));
  assert.ok(
    plate.parts.every((p) => meshes.has(p)),
    `${plate.id} parts`,
  );
  assert.ok(
    Object.keys(plate.targets).length,
    `${plate.id} has nothing to point at`,
  );
  for (const id of Object.keys(plate.targets))
    assert.ok(structureIds.has(id), `${plate.id} target ${id}`);
  const map = decodePng(
    await readFile(new URL(`../public${plate.idMap}`, import.meta.url)),
  );
  assert.ok(
    map.width === plate.size && map.height === plate.size,
    `${plate.id} ID map size`,
  );
  for (let i = 0; i < map.pixels.length; i += 4)
    assert.ok(
      map.pixels[i] + map.pixels[i + 1] * 256 <= plate.parts.length &&
        map.pixels[i + 2] === 0,
      `${plate.id} ID map has a pixel outside its parts`,
    );
}

console.log(
  `Validated ${catalog.structures.length} structures, ${catalog.groups.length} groups, ${files.length} images, ${plates.length} point plates.`,
);
