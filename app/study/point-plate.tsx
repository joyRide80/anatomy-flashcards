import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { PointPlate as Plate } from "@/lib/flashcards/types";
import { judgeTap, loadIdMap, type IdMap, type PointResult } from "./point";
import { t, viewName, type StudyLanguage } from "./language";

/** How far from the target a tap still counts, in CSS pixels. */
const TAP_TOLERANCE = 14;
const TARGET = [54, 254, 40, 150];
const MISS = [200, 62, 38, 120];

/** An unlabelled regional plate. The learner taps where the named structure is. */
export function PointPlate({
  plate,
  target,
  result,
  revealTarget,
  onTap,
  onUnavailable,
  explore,
  language,
}: {
  plate: Plate;
  /** Atlas mesh ids that count as the structure. */
  target: ReadonlySet<string>;
  result: PointResult | null;
  /** Light up the target. False while a wrong tap waits for another try. */
  revealTarget: boolean;
  onTap: (result: PointResult) => void;
  /** The ID map could not be loaded, so this card cannot be answered by pointing. */
  onUnavailable: () => void;
  explore?: () => void;
  language: StudyLanguage;
}) {
  const [map, setMap] = useState<IdMap | null>(null);
  const image = useRef<HTMLImageElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let live = true;
    setMap(null);
    loadIdMap(plate).then(
      (m) => live && setMap(m),
      () => live && onUnavailable(),
    );
    return () => {
      live = false;
    };
  }, [plate, onUnavailable]);

  const tap = (e: MouseEvent<HTMLImageElement>) => {
    if (result || !map || !image.current) return;
    // The image is letterboxed by object-fit: contain.
    const r = image.current.getBoundingClientRect();
    const scale = Math.min(r.width, r.height) / plate.size;
    const x = (e.clientX - r.left - (r.width - plate.size * scale) / 2) / scale;
    const y = (e.clientY - r.top - (r.height - plate.size * scale) / 2) / scale;
    if (x < 0 || y < 0 || x >= plate.size || y >= plate.size) return;
    onTap(judgeTap(map, x, y, target, TAP_TOLERANCE / scale));
  };

  // After a tap, tint the wrong structure if any, the target once it is
  // revealed, and mark where the tap landed.
  useEffect(() => {
    const canvas = overlay.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!result || !map) return;
    const tint = context.createImageData(map.size, map.size);
    for (let i = 0; i < map.ids.length; i++) {
      const n = map.ids[i];
      if (!n) continue;
      const part = map.parts[n - 1];
      const color = target.has(part)
        ? revealTarget
          ? TARGET
          : null
        : part === result.tappedPart
          ? MISS
          : null;
      if (color) tint.data.set(color, i * 4);
    }
    context.putImageData(tint, 0, 0);
    const radius = map.size * 0.018;
    context.lineWidth = map.size * 0.006;
    context.beginPath();
    context.arc(result.x, result.y, radius, 0, Math.PI * 2);
    context.strokeStyle = "#ffffff";
    context.stroke();
    context.beginPath();
    context.arc(result.x, result.y, radius + context.lineWidth, 0, Math.PI * 2);
    context.strokeStyle = "#1d2427";
    context.stroke();
  }, [result, map, target, revealTarget]);

  const pointing = !result && !!map;
  return (
    <figure className="plate point-plate">
      <div
        className={result?.correct ? "plate-frame is-correct" : "plate-frame"}
      >
        <img
          ref={image}
          key={plate.image}
          src={plate.image}
          alt={`${t(language, "unlabelledPlate")}, ${viewName(language, plate.view)}`}
          className={pointing ? "is-pointing" : undefined}
          draggable={false}
          onClick={tap}
        />
        <canvas
          ref={overlay}
          className="point-overlay"
          width={plate.size}
          height={plate.size}
          aria-hidden="true"
        />
        {result?.correct && (
          <p className="choice-stamp" aria-hidden="true">
            <strong>{t(language, "correct")}</strong>
          </p>
        )}
        {result && explore && (
          <button type="button" className="plate-explore" onClick={explore}>
            {t(language, "explore3d")}
          </button>
        )}
      </div>
    </figure>
  );
}
