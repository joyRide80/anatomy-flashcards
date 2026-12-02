import * as T from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { decodeModelResponse } from "../model-download";
import { alignMirroredWinding } from "../winding";
import {
  DEFAULT_LIGHTING,
  STUDIO_LIGHTS,
  SYSTEMS,
  type Atlas,
  type Part,
} from "../anatomy";
import type { Catalog, Structure } from "@/lib/flashcards/types";
import { vertebralKind } from "@/lib/flashcards/vertebrae";

/** Systems loaded as surrounding anatomy on cards. */
const CONTEXT_SYSTEMS = new Set([
  "skeletal",
  "muscular",
  "connective",
  "arterial",
]);
const NOT_CONTEXT = /tooth|gingiva|papillary/i;

const HIGHLIGHT = "#36FE28";
const BONE = SYSTEMS.find((system) => system.id === "skeletal")!.color;
const MUSCLE_GHOST = SYSTEMS.find((system) => system.id === "muscular")!.color;
const ARTERY = SYSTEMS.find((system) => system.id === "arterial")!.color;

// These small foot bones need surrounding anatomy for orientation instead of an
// isolated close-up. The bilateral third toe needs the full foot span; the
// cuneiform and individual toe phalanges only need their local foot region.
const FULL_CONTEXT_FRAME_IDS = new Set(["distal-phalanx-of-third-toe"]);
const REGIONAL_CONTEXT_FRAME_IDS = new Set([
  "intermediate-cuneiform-bone",
  "patella",
  "proximal-phalanx-of-second-toe",
]);
// Long limb muscles whose pair spans the whole body. Frame one side closely so
// the muscle's shape reads instead of a thin stripe on a full figure.
const CLOSE_FRAME_IDS = new Set([
  "brachioradialis",
  "flexor-carpi-radialis",
  "extensor-indicis",
  "extensor-digiti-minimi",
  "abductor-pollicis-longus",
  "flexor-carpi-ulnaris",
  "palmaris-longus",
  "flexor-digitorum-profundus",
  "flexor-pollicis-longus",
  "extensor-carpi-radialis-longus",
  "extensor-carpi-radialis-brevis",
  "extensor-digitorum",
  "extensor-pollicis-longus",
]);
// The vomer sits deep within the nasal septum. Render its surrounding skull as
// a light cutaway so learners can orient it without losing the highlight.
const CUTAWAY_CARD_IDS = new Set(["vomer", "incus"]);

interface ViewDirection {
  /** Name of this camera direction. */
  name: string;
  dir: T.Vector3;
  up: T.Vector3;
  /** Preference for the conventional atlas views. */
  bias: number;
}
const Y = new T.Vector3(0, 1, 0);
const view = (
  name: string,
  dir: T.Vector3,
  bias: number,
  up = Y,
): ViewDirection => ({ name, dir: dir.normalize(), up, bias });
// The atlas faces +z with the body's right toward -x.
const VIEWS: ViewDirection[] = [
  view("anterior", new T.Vector3(0, 0, 1), 1.1),
  view("posterior", new T.Vector3(0, 0, -1), 1.06),
  view("right lateral", new T.Vector3(-1, 0, 0), 1.03),
  view("left lateral", new T.Vector3(1, 0, 0), 0.92),
  view("right anterolateral", new T.Vector3(-1, 0, 1), 0.98),
  view("right posterolateral", new T.Vector3(-1, 0, -1), 0.96),
  view("left anterolateral", new T.Vector3(1, 0, 1), 0.9),
  view("left posterolateral", new T.Vector3(1, 0, -1), 0.88),
  view("superior", new T.Vector3(0, 1, 0), 0.6, new T.Vector3(0, 0, -1)),
  view("inferior", new T.Vector3(0, -1, 0), 0.55, new T.Vector3(0, 0, 1)),
];

export interface RenderedView {
  view: string;
  dataUrl: string;
}
/** A "point to it" plate: one region drawn without a highlight. */
export interface PlateDefinition {
  id: string;
  /** Name of a camera direction in VIEWS. */
  view: string;
  /** Keep one side of the body so a limb fills the picture. */
  side?: "left" | "right";
  /** Catalogue structures whose bounds set the framing. */
  frame: string[];
  /** Catalogue structures peeled away to expose a deeper layer. */
  hide?: string[];
  /** Framing margin around `frame`. */
  margin?: number;
  /** Tissues drawn and tappable. Defaults to bone and muscle. */
  layers?: PlateLayer[];
  /** Draw the skeleton as a faint, untappable veil, so vessels behind ribs stay visible. */
  ghostBones?: boolean;
  /** Catalogue structures whose bounds choose the meshes drawn. Defaults to `frame`. */
  region?: string[];
  /** How far beyond `region` meshes are still drawn, in atlas units. */
  pad?: number;
  /** Draw only meshes centred inside the region, so a leg cannot cover the foot below it. */
  within?: boolean;
  /** Smallest framed extent, in atlas units, for tiny structures such as the ossicles. */
  minimum?: number;
  /** Moves the subject off centre, as fractions of the frame width and height. */
  offset?: [number, number];
}
export type PlateLayer = "bone" | "muscle" | "joint" | "artery";
export interface RenderedPlate {
  /** WebP of the plate. */
  image: string;
  /** Lossless PNG; red + 256 × green is a 1-based index into `parts`. */
  idMap: string;
  parts: string[];
  /** Visible pixels per catalogue structure. */
  coverage: Record<string, number>;
}
export interface CardRendererApi {
  ready: boolean;
  error?: string;
  ids(): string[];
  render(
    id: string,
    options?: { views?: number; size?: number; isolatedVertebra?: boolean },
  ): Promise<RenderedView[]>;
  renderPlate(
    definition: PlateDefinition,
    size?: number,
    /** Count visible pixels only, without drawing or encoding the pictures. */
    scoreOnly?: boolean,
  ): Promise<RenderedPlate>;
}
declare global {
  interface Window {
    cardRenderer?: CardRendererApi;
  }
}

export function startCardRenderer(host: HTMLElement) {
  const api: CardRendererApi = {
    ready: false,
    ids: () => [],
    render: async () => [],
    renderPlate: async () => {
      throw new Error("Renderer is not ready");
    },
  };
  window.cardRenderer = api;
  host.textContent = "Loading anatomy for card rendering…";
  load(host, api).catch((e) => {
    api.error = e instanceof Error ? e.message : String(e);
    host.textContent = api.error;
  });
}

function box(p: Part) {
  return new T.Box3(
    new T.Vector3().fromArray(p.bounds[0]),
    new T.Vector3().fromArray(p.bounds[1]),
  );
}

async function load(host: HTMLElement, api: CardRendererApi) {
  const [atlas, catalog] = await Promise.all([
    fetch("/models/atlas.json").then((r) => r.json() as Promise<Atlas>),
    fetch("/cards/catalog.json").then((r) => r.json() as Promise<Catalog>),
  ]);
  const wanted = new Set(
    atlas.parts
      .filter((p) => CONTEXT_SYSTEMS.has(p.system) && !NOT_CONTEXT.test(p.name))
      .map((p) => p.id),
  );
  for (const s of catalog.structures) for (const id of s.parts) wanted.add(id);

  const renderer = new T.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = DEFAULT_LIGHTING.exposure;
  host.textContent = "";
  host.appendChild(renderer.domElement);

  const scene = new T.Scene();
  const pmrem = new T.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const env = pmrem.fromScene(room, DEFAULT_LIGHTING.softness);
  scene.environment = env.texture;
  room.traverse((object) => {
    if (object instanceof T.Mesh) {
      object.geometry.dispose();
      const roomMaterials = Array.isArray(object.material)
        ? object.material
        : [object.material];
      roomMaterials.forEach((material) => material.dispose());
    }
  });
  pmrem.dispose();
  scene.add(
    new T.HemisphereLight(
      STUDIO_LIGHTS.hemisphereSky,
      STUDIO_LIGHTS.hemisphereGround,
      DEFAULT_LIGHTING.hemisphere,
    ),
  );
  const camera = new T.PerspectiveCamera(28, 1, 0.005, 20);
  // Same view-locked suns as the studio, so a card matches the atlas lighting.
  const viewLight = (
    color: number,
    intensity: number,
    position: readonly [number, number, number],
  ) => {
    const light = new T.DirectionalLight(color, intensity);
    light.position.set(position[0], position[1], position[2]);
    camera.add(light);
    camera.add(light.target);
    return light;
  };
  viewLight(
    STUDIO_LIGHTS.key.color,
    DEFAULT_LIGHTING.key,
    STUDIO_LIGHTS.key.position,
  );
  viewLight(
    STUDIO_LIGHTS.fill.color,
    DEFAULT_LIGHTING.fill,
    STUDIO_LIGHTS.fill.position,
  );
  viewLight(
    STUDIO_LIGHTS.rim.color,
    DEFAULT_LIGHTING.rim,
    STUDIO_LIGHTS.rim.position,
  );
  scene.add(camera);

  const side = T.DoubleSide;
  const material = {
    highlight: new T.MeshStandardMaterial({
      color: HIGHLIGHT,
      emissive: "#36FE28",
      emissiveIntensity: 0.55,
      roughness: 0.34,
      metalness: 0.02,
      envMapIntensity: DEFAULT_LIGHTING.environment,
      side,
    }),
    mark: new T.MeshStandardMaterial({
      color: "#36FE28",
      roughness: 0.48,
      metalness: 0.04,
      envMapIntensity: DEFAULT_LIGHTING.environment,
      side,
    }),
    bone: new T.MeshStandardMaterial({
      color: BONE,
      roughness: 0.72,
      metalness: 0.02,
      envMapIntensity: DEFAULT_LIGHTING.environment,
      side,
    }),
    boneGhost: new T.MeshStandardMaterial({
      color: BONE,
      roughness: 0.72,
      metalness: 0.02,
      envMapIntensity: DEFAULT_LIGHTING.environment,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side,
    }),
    joint: new T.MeshStandardMaterial({
      color: SYSTEMS.find((system) => system.id === "connective")!.color,
      roughness: 0.5,
      metalness: 0.02,
      envMapIntensity: DEFAULT_LIGHTING.environment,
      side,
    }),
    muscle: new T.MeshStandardMaterial({
      color: MUSCLE_GHOST,
      roughness: 0.6,
      metalness: 0.02,
      envMapIntensity: DEFAULT_LIGHTING.environment,
      side,
    }),
    artery: new T.MeshStandardMaterial({
      color: ARTERY,
      roughness: 0.42,
      metalness: 0.02,
      envMapIntensity: DEFAULT_LIGHTING.environment,
      side,
    }),
    // Ghosted muscles draw in two passes so only their nearest surface is shaded,
    // giving one veil instead of many stacked translucent layers.
    ghostDepth: new T.MeshBasicMaterial({ colorWrite: false, side }),
    ghost: new T.MeshStandardMaterial({
      color: MUSCLE_GHOST,
      roughness: 0.6,
      envMapIntensity: DEFAULT_LIGHTING.environment,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      depthFunc: T.EqualDepth,
      side,
    }),
    idTarget: new T.MeshBasicMaterial({ color: 0xffffff, side }),
    idOccluder: new T.MeshBasicMaterial({ color: 0x000000, side }),
  };

  const parts = new Map(atlas.parts.map((p) => [p.id, p]));
  const meshes = new Map<string, T.Mesh>();
  const chunks = [...new Set([...wanted].map((id) => parts.get(id)!.chunk))];
  let loaded = 0;
  await Promise.all(
    chunks.map(async (ci) => {
      const chunk = atlas.chunks[ci];
      const compressed =
        !!chunk.gzip && typeof DecompressionStream !== "undefined";
      const buffer = await decodeModelResponse(
        await fetch(compressed ? chunk.gzip! : chunk.url),
        chunk.bytes,
        compressed,
      );
      for (const p of atlas.parts) {
        if (p.chunk !== ci || !wanted.has(p.id)) continue;
        const g = new T.BufferGeometry();
        const position = new Float32Array(
          buffer,
          p.positions,
          p.vertexCount * 3,
        );
        const normal = new Int16Array(buffer, p.normals, p.vertexCount * 3);
        const index = new Uint32Array(buffer, p.indices, p.indexCount);
        alignMirroredWinding(position, normal, index);
        g.setAttribute("position", new T.BufferAttribute(position, 3));
        g.setAttribute("normal", new T.BufferAttribute(normal, 3, true));
        g.setIndex(new T.BufferAttribute(index, 1));
        g.boundingBox = box(p);
        g.computeBoundingSphere();
        const mesh = new T.Mesh(g, material.bone);
        mesh.visible = false;
        mesh.matrixAutoUpdate = false;
        scene.add(mesh);
        meshes.set(p.id, mesh);
      }
      host.dataset.progress = String(
        Math.round((++loaded / chunks.length) * 100),
      );
    }),
  );

  const structures = new Map(catalog.structures.map((s) => [s.id, s]));
  const muscleParts = new Set(
    catalog.structures
      .filter((s) => s.category === "muscle")
      .flatMap((s) => s.parts),
  );
  const isMuscle = (p: Part) =>
    p.system === "muscular" || muscleParts.has(p.id);
  const ID_SIZE = 96;
  const idTarget = new T.WebGLRenderTarget(ID_SIZE, ID_SIZE);
  const pixels = new Uint8Array(ID_SIZE * ID_SIZE * 4);

  const meshBox = (ids: string[]) => {
    const b = new T.Box3();
    for (const id of ids) {
      const p = parts.get(id);
      if (p) b.union(box(p));
    }
    return b;
  };

  const longest = (b: T.Box3) => {
    const s = b.getSize(new T.Vector3());
    return Math.max(s.x, s.y, s.z);
  };

  /** A compact regional view for tiny structures that lose their landmarks in isolation. */
  const regionalFrame = (bounds: T.Box3) => bounds.clone().expandByScalar(0.04);

  /** Output framing leaves a wide margin for neighboring anatomy. `score` frames every direction alike so their scores compare fairly. */
  function frame(
    bounds: T.Box3,
    v: ViewDirection,
    score = false,
    margin = 4,
    minimum = 0.12,
    offset: readonly [number, number] = [0, 0],
  ) {
    const center = bounds.getCenter(new T.Vector3());
    const right = new T.Vector3().crossVectors(v.up, v.dir).normalize();
    const up = new T.Vector3().crossVectors(v.dir, right).normalize();
    let w = 0;
    let h = 0;
    for (let i = 0; i < 8; i++) {
      const corner = new T.Vector3(
        i & 1 ? bounds.max.x : bounds.min.x,
        i & 2 ? bounds.max.y : bounds.min.y,
        i & 4 ? bounds.max.z : bounds.min.z,
      ).sub(center);
      w = Math.max(w, Math.abs(corner.dot(right)) * 2);
      h = Math.max(h, Math.abs(corner.dot(up)) * 2);
    }
    const extent = score
      ? bounds.getSize(new T.Vector3()).length()
      : Math.max(w, h) * margin;
    const size = Math.max(minimum, extent);
    // Shift the view so a close-up does not always put its subject dead centre.
    center
      .addScaledVector(right, -offset[0] * size)
      .addScaledVector(up, -offset[1] * size);
    const distance = size / 2 / Math.tan(T.MathUtils.degToRad(camera.fov / 2));
    camera.position.copy(center).addScaledVector(v.dir, distance);
    camera.up.copy(v.up);
    camera.lookAt(center);
    camera.near = Math.max(0.005, distance - size * 2);
    camera.far = distance + size * 3;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  /** Meshes near the structure; distant anatomy is left out so the view reads as a regional dissection. */
  function context(s: Structure, subject: T.Box3, one: T.Box3) {
    const size = one.getSize(new T.Vector3());
    const region = subject
      .clone()
      .expandByScalar(Math.max(Math.max(size.x, size.y, size.z) * 2, 0.18));
    const own = new Set(s.parts);
    const bones: T.Mesh[] = [];
    const muscles: T.Mesh[] = [];
    const arteries: T.Mesh[] = [];
    for (const [id, mesh] of meshes) {
      const p = parts.get(id)!;
      if (own.has(id) || !region.intersectsBox(box(p))) continue;
      if (p.system === "skeletal") bones.push(mesh);
      else if (isMuscle(p)) muscles.push(mesh);
      else if (s.category === "artery" && p.system === "arterial")
        arteries.push(mesh);
    }
    return {
      bones,
      muscles: s.category === "muscle" ? muscles : [],
      arteries,
    };
  }

  function show(visible: T.Mesh[], assign: (m: T.Mesh) => T.Material) {
    for (const mesh of meshes.values()) mesh.visible = false;
    for (const mesh of visible) {
      mesh.visible = true;
      mesh.material = assign(mesh);
    }
  }

  function visiblePixels() {
    renderer.setRenderTarget(idTarget);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(idTarget, 0, 0, ID_SIZE, ID_SIZE, pixels);
    renderer.setRenderTarget(null);
    let n = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 128) n++;
    return n;
  }

  api.ids = () => catalog.structures.map((s) => s.id);
  api.render = async (id, options = {}) => {
    const s = structures.get(id);
    if (!s) throw new Error(`Unknown structure ${id}`);
    const isolatedVertebra =
      !!options.isolatedVertebra && vertebralKind(s) !== null;
    const one = meshBox(s.focus.length ? s.focus : s.parts);
    const subject = meshBox(s.parts);
    // Both sides share the picture when they fit in the usual frame. A fingertip
    // stays a close-up of one side, because the other hand would shrink it to a speck.
    const close = CLOSE_FRAME_IDS.has(s.id);
    const framed = FULL_CONTEXT_FRAME_IDS.has(s.id)
      ? subject
      : close
        ? one
        : s.category === "artery" || REGIONAL_CONTEXT_FRAME_IDS.has(s.id)
          ? regionalFrame(one)
          : longest(subject) <= longest(one) * 4
            ? subject
            : one;
    const targets = s.parts.map((p) => meshes.get(p)!).filter(Boolean);
    const targetSet = new Set(targets);
    // Name practice tests the shape of one vertebra; neighboring ribs and
    // vertebrae would reveal its location before the learner studies the bone.
    const { bones, muscles, arteries } = isolatedVertebra
      ? { bones: [], muscles: [], arteries: [] }
      : context(s, framed, one);
    const cutaway = CUTAWAY_CARD_IDS.has(s.id);
    const frameMargin = isolatedVertebra
      ? 1.35
      : s.id === "incus"
        ? 1.3
        : cutaway
          ? 1.8
          : close
            ? 1.8
            : 4;
    const frameMinimum = isolatedVertebra
      ? 0.075
      : s.id === "incus"
        ? 0.025
        : 0.12;
    const idMaterial = (m: T.Mesh) =>
      targetSet.has(m) ? material.idTarget : material.idOccluder;

    // A close limb view from straight left or right, or from above or below,
    // looks across the trunk and buries the muscle in ribs and pelvis.
    const candidates = close
      ? VIEWS.filter(
          (v) =>
            !/^(left lateral|right lateral|superior|inferior)$/.test(v.name),
        )
      : VIEWS;
    // Score each direction by how much of the structure is visible, both behind
    // the ghosted muscles and with them treated as opaque.
    const scored = candidates
      .map((v) => {
        frame(framed, v, true, frameMargin, frameMinimum);
        show([...targets, ...bones, ...muscles, ...arteries], idMaterial);
        const unobstructed = visiblePixels();
        show([...targets, ...bones, ...arteries], idMaterial);
        const throughGhost = visiblePixels();
        return { v, score: (unobstructed * 0.5 + throughGhost * 0.5) * v.bias };
      })
      .sort((a, b) => b.score - a.score);

    // A superior view exposes the body, vertebral foramen, and processes that
    // distinguish individual vertebrae. Make it the lead image for their
    // isolated study cards; the second image remains the best complementary view.
    const superior = VIEWS.find((v) => v.name === "superior")!;
    const chosen = isolatedVertebra
      ? [{ v: superior, score: Number.POSITIVE_INFINITY }]
      : [scored[0]];
    for (const candidate of scored.slice(1)) {
      if (chosen.length >= (options.views ?? 2)) break;
      const distinct = chosen.every(
        (c) => c.v.dir.angleTo(candidate.v.dir) > T.MathUtils.degToRad(80),
      );
      if (distinct && candidate.score >= scored[0].score * 0.45)
        chosen.push(candidate);
    }

    const size = options.size ?? 720;
    renderer.setSize(size, size, false);
    const ghosts = new Set(muscles);
    const marked = s.category === "muscle" ? material.highlight : material.mark;
    const out: RenderedView[] = [];
    for (const { v } of chosen) {
      frame(framed, v, false, frameMargin, frameMinimum);
      show([...targets, ...bones, ...muscles, ...arteries], (m) => {
        m.renderOrder = ghosts.has(m) ? 1 : 0;
        if (targetSet.has(m)) return isolatedVertebra ? material.bone : marked;
        return arteries.includes(m)
          ? material.artery
          : cutaway
            ? material.boneGhost
            : s.category === "artery"
              ? material.boneGhost
              : ghosts.has(m)
                ? material.ghostDepth
                : material.bone;
      });
      renderer.render(scene, camera);
      if (ghosts.size) {
        show(muscles, () => material.ghost);
        renderer.autoClear = false;
        renderer.render(scene, camera);
        renderer.autoClear = true;
      }
      out.push({
        view: v.name,
        dataUrl: renderer.domElement.toDataURL("image/webp", 0.86),
      });
    }
    return out;
  };
  // Tendon sheaths wrap the tendons a learner should be pointing at.
  const NOT_ON_PLATE = /sheath|synovial|fibrous/i;
  const onSide = (p: Part, side?: "left" | "right") => {
    if (!side) return true;
    const x = (p.bounds[0][0] + p.bounds[1][0]) / 2;
    // The atlas faces +z with the body's right toward -x.
    return side === "right" ? x < 0 : x > 0;
  };
  const partsOf = (ids: string[] = []) =>
    ids.flatMap((id) => {
      const s = structures.get(id);
      if (!s) throw new Error(`Unknown structure ${id}`);
      return s.parts;
    });
  const layerOf = (p: Part): PlateLayer | null =>
    p.system === "skeletal"
      ? "bone"
      : isMuscle(p)
        ? "muscle"
        : p.system === "joints" || p.system === "connective"
          ? "joint"
          : p.system === "arterial"
            ? "artery"
            : null;
  const idVertex = `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  const idFragment = `uniform vec3 id; void main() { gl_FragColor = vec4(id, 1.0); }`;

  api.renderPlate = async (definition, size = 720, scoreOnly = false) => {
    const v = VIEWS.find((view) => view.name === definition.view);
    if (!v) throw new Error(`Unknown view ${definition.view}`);
    const framing = meshBox(
      partsOf(definition.frame).filter((id) =>
        onSide(parts.get(id)!, definition.side),
      ),
    );
    if (framing.isEmpty()) throw new Error(`${definition.id} frames nothing`);
    const region = (
      definition.region
        ? meshBox(
            partsOf(definition.region).filter((id) =>
              onSide(parts.get(id)!, definition.side),
            ),
          )
        : framing.clone()
    ).expandByScalar(definition.pad ?? 0.02);
    const hidden = new Set(partsOf(definition.hide));
    // The framed structures are always drawn, even when the atlas files them
    // under another tissue (the inguinal ligament's meshes are muscular).
    const framedParts = new Set(partsOf(definition.frame));
    const layers = new Set<PlateLayer>(definition.layers ?? ["bone", "muscle"]);
    const drawn: T.Mesh[] = [];
    const drawnIds: string[] = [];
    const veil: T.Mesh[] = [];
    for (const [id, mesh] of meshes) {
      const p = parts.get(id)!;
      if (hidden.has(id) || NOT_ON_PLATE.test(p.name)) continue;
      if (!onSide(p, definition.side) || !region.intersectsBox(box(p)))
        continue;
      if (
        definition.within &&
        !region.containsPoint(box(p).getCenter(new T.Vector3()))
      )
        continue;
      const layer = layerOf(p);
      if (layer === "bone" && definition.ghostBones) veil.push(mesh);
      else if ((layer && layers.has(layer)) || framedParts.has(id)) {
        drawn.push(mesh);
        drawnIds.push(id);
      }
    }
    if (drawn.length > 0xffff)
      throw new Error(`${definition.id} draws too many meshes`);

    frame(
      framing,
      v,
      false,
      definition.margin ?? 1.5,
      definition.minimum ?? 0.12,
      definition.offset,
    );
    renderer.setSize(size, size, false);

    // Every mesh gets a flat, unlit, unblended colour encoding its index.
    const target = new T.WebGLRenderTarget(size, size);
    const idMaterials = drawn.map(
      (_, i) =>
        new T.ShaderMaterial({
          vertexShader: idVertex,
          fragmentShader: idFragment,
          uniforms: {
            id: {
              value: new T.Vector3(
                ((i + 1) & 0xff) / 255,
                ((i + 1) >> 8) / 255,
                0,
              ),
            },
          },
          side,
        }),
    );
    const index = new Map(drawn.map((mesh, i) => [mesh, i]));
    show(drawn, (m) => {
      // Card renders leave ghosted muscles drawing last; plates are all opaque.
      m.renderOrder = 0;
      return idMaterials[index.get(m)!];
    });
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    const raw = new Uint8Array(size * size * 4);
    renderer.readRenderTargetPixels(target, 0, 0, size, size, raw);
    renderer.setRenderTarget(null);
    target.dispose();
    idMaterials.forEach((m) => m.dispose());

    // WebGL rows start at the bottom.
    const ids = new Uint16Array(size * size);
    const counts = new Uint32Array(drawn.length + 1);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const src = ((size - 1 - y) * size + x) * 4;
        const n = raw[src] + raw[src + 1] * 256;
        ids[y * size + x] = n;
        counts[n]++;
      }

    const coverage: Record<string, number> = {};
    const position = new Map(drawnIds.map((id, i) => [id, i + 1]));
    for (const s of catalog.structures) {
      let n = 0;
      for (const p of s.parts) {
        const i = position.get(p);
        if (i) n += counts[i];
      }
      if (n) coverage[s.id] = n;
    }
    if (scoreOnly) return { image: "", idMap: "", parts: drawnIds, coverage };

    const veiled = new Set(veil);
    show([...drawn, ...veil], (m) => {
      if (veiled.has(m)) return material.boneGhost;
      const layer = layerOf(parts.get(drawnIds[index.get(m)!])!);
      return layer === "bone"
        ? material.bone
        : layer === "joint"
          ? material.joint
          : layer === "artery"
            ? material.artery
            : material.muscle;
    });
    renderer.render(scene, camera);

    const canvas = (w: number) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = w;
      return c;
    };
    // Shading alone loses the borders between neighbouring muscles, so draw
    // a hairline wherever the ID map changes between two drawn meshes.
    const picture = canvas(size);
    const pictureContext = picture.getContext("2d", {
      willReadFrequently: true,
    })!;
    pictureContext.drawImage(renderer.domElement, 0, 0, size, size);
    const shaded = pictureContext.getImageData(0, 0, size, size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const here = ids[y * size + x];
        if (!here) continue;
        const right = x + 1 < size ? ids[y * size + x + 1] : here;
        const below = y + 1 < size ? ids[(y + 1) * size + x] : here;
        if ((right && right !== here) || (below && below !== here)) {
          const o = (y * size + x) * 4;
          shaded.data[o] *= 0.55;
          shaded.data[o + 1] *= 0.55;
          shaded.data[o + 2] *= 0.55;
        }
      }
    pictureContext.putImageData(shaded, 0, 0);

    const map = canvas(size);
    const mapContext = map.getContext("2d")!;
    const encoded = mapContext.createImageData(size, size);
    for (let i = 0; i < ids.length; i++) {
      encoded.data[i * 4] = ids[i] & 0xff;
      encoded.data[i * 4 + 1] = ids[i] >> 8;
      encoded.data[i * 4 + 3] = 255;
    }
    mapContext.putImageData(encoded, 0, 0);

    return {
      image: picture.toDataURL("image/webp", 0.9),
      idMap: map.toDataURL("image/png"),
      parts: drawnIds,
      coverage,
    };
  };

  api.ready = true;
  host.dataset.ready = "true";
}
