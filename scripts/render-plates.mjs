// Renders "point to it" plates from scripts/data/point-plates.json into public/cards/plates/.
// Each plate is an unhighlighted picture plus a lossless ID map of what is drawn at each pixel.
// Usage: node scripts/render-plates.mjs [--only id,id] [--size 720]
import { readFile, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const only = option("only", "")?.split(",").filter(Boolean);
const size = Number(option("size", 720));

const root = fileURLToPath(new URL("..", import.meta.url));
const definitions = JSON.parse(
  await readFile(new URL("./data/point-plates.json", import.meta.url)),
);
const plateDir = new URL("../public/cards/plates/", import.meta.url);
const catalogUrl = new URL("catalog.json", plateDir);
await mkdir(plateDir, { recursive: true });
const previous = await readFile(catalogUrl).then(
  (b) => JSON.parse(b),
  () => ({ version: 1, plates: [] }),
);

const server = await createServer({
  root: `${root}web`,
  configFile: `${root}vite.config.ts`,
  server: { port: 3918, strictPort: false, host: "127.0.0.1" },
  logLevel: "warn",
});
await server.listen();
const base = server.resolvedUrls.local[0].replace(/\/$/, "");
const browser = await chromium.launch({
  args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
});

try {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
  });
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(`${base}/render-cards`);
  await page.waitForFunction(
    () => window.cardRenderer?.ready || window.cardRenderer?.error,
    null,
    { timeout: 300_000 },
  );
  const error = await page.evaluate(() => window.cardRenderer.error);
  if (error) throw new Error(error);

  const catalog = JSON.parse(
    await readFile(new URL("../public/cards/catalog.json", import.meta.url)),
  );
  const category = new Map(catalog.structures.map((s) => [s.id, s.category]));
  // A plate asks for the tissue it is about; bones there are only landmarks.
  const CATEGORIES = {
    bone: ["bone"],
    muscle: ["muscle"],
    joint: ["ligament", "joint"],
    artery: ["artery"],
  };
  const askable = (layers) => {
    const about =
      layers.length > 1 ? layers.filter((l) => l !== "bone") : layers;
    return new Set(about.flatMap((l) => CATEGORIES[l]));
  };

  // The best showing of every structure on any plate, to explain the misses.
  const best = new Map();
  const previousByGroup = Map.groupBy(previous.plates, (p) => p.group ?? p.id);
  const plates = [];
  for (const definition of definitions.plates) {
    if (only?.length && !only.includes(definition.id)) {
      plates.push(...(previousByGroup.get(definition.id) ?? []));
      continue;
    }
    const layers = definition.layers ?? ["bone", "muscle"];
    const wanted = askable(layers);
    // Each peel hides everything tappable on the layer above it.
    const hide = [...(definition.hide ?? [])];
    for (let layer = 1; layer <= (definition.peel ?? 1); layer++) {
      const id =
        layer === 1 ? definition.id : `${definition.id}-layer-${layer}`;
      const plate = await page.evaluate(
        ([d, s]) => window.cardRenderer.renderPlate(d, s),
        [{ ...definition, id, hide }, size],
      );
      for (const [sid, n] of Object.entries(plate.coverage))
        if (wanted.has(category.get(sid)) && n > (best.get(sid)?.[0] ?? 0))
          best.set(sid, [n, id]);
      const floor = Math.round(
        (definition.minTargetShare ?? definitions.minTargetShare) * size * size,
      );
      const targets = Object.fromEntries(
        Object.entries(plate.coverage)
          .filter(([sid, n]) => n >= floor && wanted.has(category.get(sid)))
          .sort((a, b) => b[1] - a[1]),
      );
      if (layer > 1 && !Object.keys(targets).length) break;
      const write = (file, dataUrl) =>
        writeFile(
          new URL(file, plateDir),
          Buffer.from(dataUrl.split(",")[1], "base64"),
        );
      await write(`${id}.webp`, plate.image);
      await write(`${id}.png`, plate.idMap);
      plates.push({
        id,
        group: definition.id,
        view: definition.view,
        image: `/cards/plates/${id}.webp`,
        idMap: `/cards/plates/${id}.png`,
        size,
        parts: plate.parts,
        targets,
      });
      console.log(
        `${id}: ${plate.parts.length} meshes, ${Object.keys(targets).length} tappable`,
      );
      hide.push(...Object.keys(targets));
    }
  }

  // Close-ups for deck cards no regional plate shows well enough: frame the
  // structure among its neighbours, try each direction, and peel away what
  // covers it. The framing is shifted so the answer is not always centred.
  const { curatedDecks: decksForSpots } =
    await import("../lib/flashcards/decks.ts");
  const atlas = JSON.parse(
    await readFile(new URL("../public/models/atlas.json", import.meta.url)),
  );
  const centerX = new Map(
    atlas.parts.map((p) => [p.id, (p.bounds[0][0] + p.bounds[1][0]) / 2]),
  );
  const byId = new Map(catalog.structures.map((s) => [s.id, s]));
  const LAYERS = {
    bone: ["bone"],
    muscle: ["bone", "muscle"],
    ligament: ["bone", "joint"],
    joint: ["bone", "joint"],
    artery: ["artery"],
  };
  const FLOOR = { artery: 0.0008, ligament: 0.0015, joint: 0.0015 };
  const hash = (text) => {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++)
      h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  const shown = new Set(plates.flatMap((p) => Object.keys(p.targets)));
  const uncovered = [
    ...new Set(
      decksForSpots(catalog).flatMap((d) => d.items.map((i) => i.structureId)),
    ),
  ].filter(
    (id) => !shown.has(id) && (!only?.length || only.includes(`spot-${id}`)),
  );
  const VIEWS = [
    "anterior",
    "posterior",
    "right lateral",
    "left lateral",
    "superior",
    "inferior",
  ];
  let spotted = 0;
  for (const sid of uncovered) {
    const s = byId.get(sid);
    const kind = s.category;
    const xs = s.parts.map((p) => centerX.get(p));
    const side = xs.some((x) => x < -0.01)
      ? "right"
      : xs.some((x) => x > 0.01)
        ? "left"
        : undefined;
    const h = hash(sid);
    const base = {
      frame: [sid],
      ...(side ? { side } : {}),
      layers: LAYERS[kind],
      ...(kind === "artery" ? { ghostBones: true } : {}),
      margin: 5,
      minimum: 0.1,
      pad: 0.03,
      offset: [
        ((h & 255) / 255 - 0.5) * 0.4,
        (((h >> 8) & 255) / 255 - 0.5) * 0.4,
      ],
    };
    const floor = Math.round(
      (FLOOR[kind] ?? definitions.minTargetShare) * size * size,
    );
    const wanted = new Set(
      kind === "joint" || kind === "ligament" ? ["ligament", "joint"] : [kind],
    );
    const own = new Set(s.parts);
    let bestFound = null;
    // Prefer a wider view with landmarks; zoom closer only when the structure is too small in it.
    for (const [minimum, margin] of [
      [0.1, 5],
      [0.05, 4],
    ]) {
      if (bestFound && bestFound.n >= floor) break;
      bestFound = null;
      for (const view of VIEWS) {
        const hide = [];
        for (let layer = 1; layer <= 3; layer++) {
          const definition = {
            ...base,
            minimum,
            margin,
            id: `spot-${sid}`,
            view,
            hide: [...hide],
          };
          const scored = await page.evaluate(
            ([d, sz]) => window.cardRenderer.renderPlate(d, sz, true),
            [definition, size],
          );
          const n = scored.coverage[sid] ?? 0;
          if (n > (bestFound?.n ?? 0)) bestFound = { n, definition };
          // Peel what is in front, never anything that shares the target's meshes.
          const covering = Object.entries(scored.coverage)
            .filter(
              ([other, m]) =>
                other !== sid && m >= floor && wanted.has(category.get(other)),
            )
            .map(([other]) => other)
            .filter(
              (other) =>
                !byId.get(other).parts.some((p) => own.has(p)) &&
                !hide.includes(other),
            );
          if (n >= floor * 4 || !covering.length) break;
          hide.push(...covering);
        }
      }
    }
    if (!bestFound || bestFound.n < floor) continue;
    const plate = await page.evaluate(
      ([d, sz]) => window.cardRenderer.renderPlate(d, sz),
      [bestFound.definition, size],
    );
    const id = `spot-${sid}`;
    const write = (file, dataUrl) =>
      writeFile(
        new URL(file, plateDir),
        Buffer.from(dataUrl.split(",")[1], "base64"),
      );
    await write(`${id}.webp`, plate.image);
    await write(`${id}.png`, plate.idMap);
    const targets = Object.fromEntries(
      Object.entries(plate.coverage)
        .filter(([other, n]) => n >= floor && wanted.has(category.get(other)))
        .sort((a, b) => b[1] - a[1]),
    );
    plates.push({
      id,
      group: id,
      view: bestFound.definition.view,
      image: `/cards/plates/${id}.webp`,
      idMap: `/cards/plates/${id}.png`,
      size,
      parts: plate.parts,
      targets,
    });
    for (const [other, n] of Object.entries(plate.coverage))
      if (n > (best.get(other)?.[0] ?? 0)) best.set(other, [n, id]);
    spotted++;
  }
  console.log(`Close-ups: ${spotted} of ${uncovered.length} uncovered cards.`);
  if (only?.length)
    plates.push(
      ...previous.plates.filter(
        (p) => p.id.startsWith("spot-") && !plates.some((q) => q.id === p.id),
      ),
    );

  // Plates no longer produced are removed from disk too.
  const kept = new Set(plates.map((p) => p.id));
  for (const file of await readdir(plateDir)) {
    const id = file.replace(/\.(webp|png)$/, "");
    if (file !== "catalog.json" && !kept.has(id))
      await rm(new URL(file, plateDir), { force: true });
  }
  await writeFile(catalogUrl, JSON.stringify({ version: 1, plates }) + "\n");

  // Which deck cards still have no plate to be asked on.
  const { curatedDecks } = await import("../lib/flashcards/decks.ts");
  const covered = new Set(plates.flatMap((p) => Object.keys(p.targets)));
  let missing = 0;
  for (const deck of curatedDecks(catalog)) {
    const ids = deck.items.map((i) => i.structureId);
    const without = ids.filter((id) => !covered.has(id));
    missing += without.length;
    console.log(
      `${deck.id}: ${ids.length - without.length}/${ids.length}` +
        (without.length && !only?.length
          ? `\n    missing: ${without.map((id) => `${id} (${best.get(id)?.[0] ?? 0}px ${best.get(id)?.[1] ?? "-"})`).join(", ")}`
          : ""),
    );
  }
  console.log(
    `${plates.length} plates; ${missing} deck cards without a plate.`,
  );
} finally {
  await browser.close();
  await server.close();
}
