import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import {
  formatInterval,
  introduce,
  nextDue,
  pickNext,
  schedule,
} from "@/lib/srs";
import { studyDay, type LearningEvent } from "@/lib/flashcards/learning-model";
import { normalizeLatin } from "@/lib/flashcards/latin";
import type {
  CardImage,
  Catalog,
  Deck,
  DeckProgress,
  Grade,
  PointPlate as PointPlateData,
  ReviewLog,
} from "@/lib/flashcards/types";
import { ChoiceList } from "./choice";
import { buildChoices, type Game } from "./choices";
import {
  loadPlates,
  platesFor,
  structureByPart,
  type PointResult,
} from "./point";
import { PointPlate } from "./point-plate";
import { SwipeCard, type Recall } from "./swipe-card";
import {
  ExplorerOverlay,
  Plate,
  capitalize,
  catalogMaps,
  explorerHref,
  latinName,
} from "./shared";
import {
  categoryLabel,
  deckName,
  t,
  vertebralBoneName,
  type StudyLanguage,
} from "./language";
import { structureName } from "./structure-glossary";
import { VERTEBRAL_DECK_ID, vertebralKind } from "@/lib/flashcards/vertebrae";
import isolatedVertebralImages from "@/public/cards/vertebrae/catalog.json";
import { useFeedbackContext } from "../feedback-button";

const vertebralImages: Record<string, CardImage[]> = isolatedVertebralImages;

function currentDay(p: DeckProgress): DeckProgress {
  const day = studyDay();
  return p.newToday.day === day ? p : { ...p, newToday: { day, count: 0 } };
}

function returnsIn(interval: string) {
  return interval === "now"
    ? "Returns in a moment."
    : `Returns in ${interval}.`;
}

function RevealedTerm({
  label,
  official,
  meaning,
  note,
  members,
  language,
}: {
  label: string;
  official: string;
  meaning: string;
  note?: string;
  members?: string;
  language: StudyLanguage;
}) {
  return (
    <>
      <h3 className="latin">{label}</h3>
      {normalizeLatin(label) !== normalizeLatin(official) && (
        <p className="official">
          <span>Terminologia Anatomica</span> {official}
        </p>
      )}
      <p className="english">
        <span className="sr-only">{t(language, "structureName")}: </span>
        {meaning}
      </p>
      {note && <p className="note">{note}</p>}
      {members && (
        <p className="members">
          {t(language, "includes")} {members}
        </p>
      )}
    </>
  );
}

export function Session({
  deck,
  catalog,
  initial,
  onExit,
  onRecord,
  language,
}: {
  deck: Deck;
  catalog: Catalog;
  initial: DeckProgress;
  onExit: () => void;
  onRecord: (event: LearningEvent) => Promise<DeckProgress>;
  language: StudyLanguage;
}) {
  const maps = useMemo(() => catalogMaps(catalog), [catalog]);
  const items = useMemo(
    () => deck.items.filter((i) => maps.structures.has(i.structureId)),
    [deck, maps],
  );
  const itemById = useMemo(
    () => new Map(items.map((i) => [i.structureId, i])),
    [items],
  );
  const structures = useMemo(
    () => items.map((i) => maps.structures.get(i.structureId)!),
    [items, maps],
  );
  const inDeck = useCallback(
    (p: DeckProgress): DeckProgress => ({
      ...currentDay(p),
      cards: Object.fromEntries(
        items
          .filter((i) => p.cards[i.structureId])
          .map((i) => [i.structureId, p.cards[i.structureId]]),
      ),
    }),
    [items],
  );
  const [progress, setProgress] = useState(() => inDeck(initial));
  const [now, setNow] = useState(() => Date.now());
  const [lastId, setLastId] = useState<string>();
  const [revealed, setRevealed] = useState(false);
  const [round, setRound] = useState(0);
  const [nudge, setNudge] = useState<Recall | null>(null);
  const [viewChoice, setViewChoice] = useState<{ id: string; index: number }>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveAttempt, setSaveAttempt] = useState(0);
  const savingRef = useRef(false);
  const pendingEvent = useRef<LearningEvent | null>(null);
  const [explore, setExplore] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const pickedRef = useRef<string | null>(null);
  const [plates, setPlates] = useState<PointPlateData[]>([]);
  const [pointResult, setPointResult] = useState<PointResult | null>(null);
  const pointRef = useRef<PointResult | null>(null);
  // A wrong tap keeps the target hidden so the learner can point again.
  // Any miss still schedules the card as forgotten.
  const missedRef = useRef(false);
  const [missed, setMissed] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const byPart = useMemo(() => structureByPart(catalog), [catalog]);

  useEffect(() => {
    let live = true;
    void loadPlates().then((c) => live && setPlates(c.plates));
    return () => {
      live = false;
    };
  }, []);

  const newRemaining = Math.max(0, deck.newPerDay - progress.newToday.count);
  const next = useMemo(
    () => pickNext(structures, progress.cards, now, newRemaining, lastId),
    [structures, progress, now, newRemaining, lastId],
  );
  const structure = next?.structure;
  const item = structure ? itemById.get(structure.id) : undefined;
  const kind =
    deck.id === VERTEBRAL_DECK_ID && structure
      ? vertebralKind(structure)
      : null;
  const meaning = structure
    ? kind
      ? vertebralBoneName(language, kind)
      : structureName(structure, language)
    : "";
  const cardImages = structure
    ? kind
      ? (vertebralImages[structure.id] ?? structure.images)
      : structure.images
    : [];
  const card = structure ? progress.cards[structure.id] : undefined;
  // Each card is recall, multiple choice, or pointing, chosen once so a re-render cannot switch it.
  const structureId = structure?.id;
  const gameKey = `${structureId ?? ""}:${round}`;
  const [gamePick, setGamePick] = useState<{ key: string; game: Game }>({
    key: "",
    game: "recall",
  });
  // Pointing asks for the reverse of recognition, so it waits until the learner
  // has seen the card highlighted at least once.
  const pointPlates = useMemo(
    () => (structureId ? platesFor(plates, structureId) : []),
    [plates, structureId],
  );
  const canPoint = next?.kind === "practice" && pointPlates.length > 0;
  let game: Game = gamePick.game;
  if (!structureId) game = "recall";
  else if (gamePick.key !== gameKey) {
    // The vertebral deck names vertebrae by kind, which recall cannot check.
    const games: Game[] = [
      ...(deck.id === VERTEBRAL_DECK_ID ? [] : (["recall"] as const)),
      "choice",
      ...(canPoint ? (["point"] as const) : []),
    ];
    game = games[Math.floor(Math.random() * games.length)];
    setGamePick({ key: gameKey, game });
  }
  // Reviews rotate through the plates, as recall rotates through views.
  const pointPlate = pointPlates.length
    ? pointPlates[(card?.reps ?? 0) % pointPlates.length]
    : undefined;
  if (game === "point" && !pointPlate) game = "choice";
  // The vertebral deck asks for a kind ("vertebra thoracica"), so any
  // vertebra of that kind is a right answer.
  const pointTarget = useMemo(
    () =>
      new Set(
        kind
          ? catalog.structures
              .filter((s) => vertebralKind(s) === kind)
              .flatMap((s) => s.parts)
          : (structure?.parts ?? []),
      ),
    [structure, kind, catalog],
  );
  const switchToChoice = useCallback(
    () => setGamePick({ key: gameKey, game: "choice" }),
    [gameKey],
  );
  const deckPool = useMemo(
    () =>
      items.flatMap((entry) => {
        const subject = maps.structures.get(entry.structureId);
        if (!subject) return [];
        return [
          {
            id: subject.id,
            label: entry.label,
            english: capitalize(subject.en),
            category: subject.category,
          },
        ];
      }),
    [items, maps],
  );
  const catalogPool = useMemo(
    () =>
      catalog.structures.map((subject) => ({
        id: subject.id,
        label: latinName(subject),
        english: capitalize(subject.en),
        category: subject.category,
      })),
    [catalog],
  );
  const options = useMemo(() => {
    if (game !== "choice" || !structure || !item) return [];
    return buildChoices(
      {
        id: structure.id,
        label: item.label,
        english: capitalize(structure.en),
        category: structure.category,
      },
      deckPool,
      catalogPool,
      `${structure.id}:${round}`,
      kind ? 5 : 4,
    );
  }, [game, structure, item, deckPool, catalogPool, round, kind]);

  // Reviews rotate through the rendered views so the shape is learned, not one picture.
  const view =
    viewChoice && viewChoice.id === structure?.id
      ? viewChoice.index
      : (card?.reps ?? 0);
  const setView = (index: number) =>
    structure && setViewChoice({ id: structure.id, index });

  useEffect(() => {
    if (next) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [next]);

  const commit = useCallback(
    async (_updated: DeckProgress, id: string, log?: ReviewLog) => {
      if (savingRef.current) return;
      savingRef.current = true;
      setSaving(true);
      setError("");
      // Retain the event ID if a save/read is interrupted, so retry cannot double-count it.
      const event = pendingEvent.current ?? {
        id:
          globalThis.crypto?.randomUUID?.() ??
          `review-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`,
        cardId: id,
        deckId: deck.id,
        at: log?.at ?? Date.now(),
        action: log?.grade ?? "introduce",
        mode: game,
        schedulerVersion: 1 as const,
      };
      pendingEvent.current = event;
      try {
        const saved = await onRecord(event);
        setProgress(inDeck(saved));
        pendingEvent.current = null;
        setLastId(id);
        setRevealed(false);
        setViewChoice(undefined);
        setNudge(null);
        pickedRef.current = null;
        setPicked(null);
        pointRef.current = null;
        setPointResult(null);
        missedRef.current = false;
        setMissed(false);
        setGaveUp(false);
        setRound((n) => n + 1);
        setNow(Date.now());
      } catch (e) {
        setError(
          `${e instanceof Error ? e.message : "Progress could not be saved."} Your answer has not advanced. Try again.`,
        );
        setNudge(null);
        setSaveAttempt((n) => n + 1);
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [onRecord, deck.id, game, inDeck],
  );

  const learn = useCallback(() => {
    if (!structure) return;
    const t = Date.now();
    const p = currentDay(progress);
    const updated: DeckProgress = {
      ...p,
      cards: { ...p.cards, [structure.id]: introduce(t) },
      newToday: { day: p.newToday.day, count: p.newToday.count + 1 },
    };
    commit(updated, structure.id);
  }, [structure, progress, commit]);

  const grade = useCallback(
    (g: Grade) => {
      if (!structure || !card) return;
      const t = Date.now();
      const updatedCard = schedule(card, g, t);
      const updated: DeckProgress = {
        ...currentDay(progress),
        cards: { ...progress.cards, [structure.id]: updatedCard },
      };
      commit(updated, structure.id, {
        deckId: deck.id,
        structureId: structure.id,
        grade: g,
        at: t,
        phase: updatedCard.phase,
        interval: updatedCard.interval,
        due: updatedCard.due,
      });
    },
    [structure, card, progress, deck.id, commit],
  );

  const choose = useCallback((id: string) => {
    if (pickedRef.current) return;
    pickedRef.current = id;
    setPicked(id);
  }, []);

  /** Multiple choice and pointing are graded by the answer, not by the learner. */
  const gradeAnswer = useCallback(
    (correct: boolean) => {
      if (!structure) return;
      const t = Date.now();
      const p = currentDay(progress);
      const existing = p.cards[structure.id];
      const g: Grade = correct ? "good" : "again";
      const updatedCard = schedule(existing ?? introduce(t), g, t);
      const updated: DeckProgress = {
        ...p,
        cards: { ...p.cards, [structure.id]: updatedCard },
        newToday: existing
          ? p.newToday
          : { day: p.newToday.day, count: p.newToday.count + 1 },
      };
      commit(updated, structure.id, {
        deckId: deck.id,
        structureId: structure.id,
        grade: g,
        at: t,
        phase: updatedCard.phase,
        interval: updatedCard.interval,
        due: updatedCard.due,
      });
    },
    [structure, progress, deck.id, commit],
  );

  const advanceChoice = useCallback(() => {
    if (!structure || !pickedRef.current) return;
    gradeAnswer(pickedRef.current === structure.id);
  }, [structure, gradeAnswer]);

  const point = useCallback((result: PointResult) => {
    if (pointRef.current) return;
    pointRef.current = result;
    setPointResult(result);
    if (!result.correct) {
      missedRef.current = true;
      setMissed(true);
    }
  }, []);

  const advancePoint = useCallback(() => {
    if (pointRef.current)
      gradeAnswer(!missedRef.current && pointRef.current.correct);
  }, [gradeAnswer]);

  /** Clear a wrong tap so the learner can point again. */
  const tryAgain = useCallback(() => {
    pointRef.current = null;
    setPointResult(null);
  }, []);

  useEffect(() => {
    setExplore(false);
    pickedRef.current = null;
    setPicked(null);
    pointRef.current = null;
    setPointResult(null);
    missedRef.current = false;
        setMissed(false);
    setGaveUp(false);
  }, [structure?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (explore || savingRef.current || pendingEvent.current) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      if (!next || !structure) return;
      if (game === "choice") {
        if (e.repeat) return;
        const digit = "12345".indexOf(e.key);
        const letter = "abcde".indexOf(e.key.toLowerCase());
        const index = digit >= 0 ? digit : letter;
        if (!picked && index >= 0) {
          const option = options[index];
          if (!option) return;
          e.preventDefault();
          choose(option.id);
          return;
        }
        if ((e.key === " " || e.key === "Enter") && picked) {
          e.preventDefault();
          advanceChoice();
        }
        return;
      }
      if (game === "point") {
        if (
          (e.key === " " || e.key === "Enter") &&
          pointRef.current &&
          !e.repeat
        ) {
          e.preventDefault();
          if (!pointRef.current.correct && !gaveUp) tryAgain();
          else advancePoint();
        }
        return;
      }
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        if (next.kind === "learn") learn();
        else if (!revealed) setRevealed(true);
      } else if (next.kind === "practice" && revealed && !e.repeat) {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          setNudge("good");
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          setNudge("again");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    explore,
    next,
    revealed,
    learn,
    structure,
    game,
    picked,
    options,
    choose,
    advanceChoice,
    advancePoint,
    tryAgain,
    gaveUp,
  ]);

  // A wrong tap waits for another try until the learner asks to see the answer.
  const pointDone = !!pointResult && (pointResult.correct || gaveUp);
  const showAnswer =
    game === "choice"
      ? picked !== null
      : game === "point"
        ? pointDone
        : next?.kind === "learn" || revealed;
  const official = kind
    ? (item?.label ?? "")
    : structure
      ? latinName(structure)
      : "";

  const upcoming = nextDue(progress.cards);
  const canSwipe = next?.kind === "practice" && revealed && !!card;
  const rememberedIn = card
    ? formatInterval(Math.max(0, schedule(card, "good", now).due - now))
    : "";
  const forgottenIn = card
    ? formatInterval(Math.max(0, schedule(card, "again", now).due - now))
    : "";
  const choiceCorrect = picked !== null && picked === structure?.id;
  const answerCorrect =
    game === "point" ? !missed && !!pointResult?.correct : choiceCorrect;
  const choiceReturn =
    ((game === "choice" && picked) || (game === "point" && pointDone)) &&
    structure
      ? returnsIn(
          formatInterval(
            Math.max(
              0,
              schedule(
                card ?? introduce(now),
                answerCorrect ? "good" : "again",
                now,
              ).due - now,
            ),
          ),
        )
      : "";
  const tapped = pointResult?.tappedPart
    ? byPart.get(pointResult.tappedPart)
    : undefined;

  useFeedbackContext(structure ? `Card: ${structure.en}` : "", 2);

  const retryActions = (
    <div className="retry-actions">
      <button type="button" className="action" onClick={tryAgain}>
        {t(language, "tryAgain")}
      </button>
      <button type="button" className="ghost" onClick={() => setGaveUp(true)}>
        {t(language, "showAnswer")}
      </button>
    </div>
  );

  return (
    <div
      className={
        game === "choice"
          ? "session is-choice"
          : game === "point"
            ? "session is-point"
            : "session"
      }
    >
      <header className="session-bar">
        <button
          type="button"
          className="back"
          onClick={() => {
            if (
              !pendingEvent.current ||
              confirm("This answer hasn’t been saved. Leave without saving it?")
            )
              onExit();
          }}
          disabled={saving}
          aria-label={t(language, "backToDecks")}
        >
          <ArrowLeft size={18} />
        </button>
        <div className="session-heading">
          <h2>{deckName(language, deck.id, deck.name)}</h2>
          {game === "choice" && (
            <p className="session-game">{t(language, "multipleChoice")}</p>
          )}
          {game === "point" && (
            <p className="session-game">{t(language, "pointMode")}</p>
          )}
        </div>
      </header>

      {error && (
        <div className="study-error" role="alert">
          {error}
          <button
            className="ghost"
            disabled={saving}
            onClick={() => {
              if (pendingEvent.current)
                void commit(progress, pendingEvent.current.cardId);
            }}
          >
            Retry saving answer
          </button>
        </div>
      )}

      {!structure || !item ? (
        <section className="session-done">
          <p className="eyebrow-serif">{t(language, "sessionComplete")}</p>
          <h3>{t(language, "nothingDue")}</h3>
          <p>
            {upcoming
              ? `The next card returns in ${formatInterval(Math.max(0, upcoming - now))}.`
              : t(language, "addCards")}
            {newRemaining === 0 &&
              items.some((i) => !progress.cards[i.structureId]) &&
              ` You have reached today's limit of ${deck.newPerDay} new cards.`}
          </p>
          <button type="button" className="action" onClick={onExit}>
            {t(language, "backToDecks")}
          </button>
        </section>
      ) : (
        <SwipeCard
          key={`${structure.id}-${round}-${saveAttempt}`}
          enabled={game === "recall" && canSwipe && !saving && !error}
          intent={nudge}
          yesWhen={rememberedIn}
          noWhen={forgottenIn}
          onDecide={grade}
        >
          {game === "point" && pointPlate ? (
            <PointPlate
              plate={pointPlate}
              target={pointTarget}
              result={pointResult}
              revealTarget={pointDone}
              onTap={point}
              onUnavailable={switchToChoice}
              explore={pointDone ? () => setExplore(true) : undefined}
              language={language}
            />
          ) : (
            <Plate
              structure={{ ...structure, images: cardImages }}
              isolated={!!kind}
              view={view}
              explore={showAnswer ? () => setExplore(true) : undefined}
              onView={game === "choice" || showAnswer ? setView : undefined}
              praise={game === "choice" && choiceCorrect}
              language={language}
            />
          )}
          <div className="answer">
            {next!.kind === "learn" && game === "recall" && (
              <p className="badge-new">{t(language, "newCard")}</p>
            )}
            {game === "point" ? (
              <>
                <p className="eyebrow-serif">
                  {categoryLabel(language, structure.category)}
                </p>
                {!pointResult ? (
                  <>
                    <p className="prompt-lead">{t(language, "pointTo")}</p>
                    <h3 className="latin">{item.label}</h3>
                    <p className="hint">{t(language, "tapOnPicture")}</p>
                    <button
                      type="button"
                      className="ghost point-fallback"
                      onClick={switchToChoice}
                    >
                      {t(language, "chooseNameInstead")}
                    </button>
                  </>
                ) : !pointDone ? (
                  <>
                    <p className="verdict verdict-no" role="status">
                      {tapped
                        ? `${t(language, "youTapped")} ${structureName(tapped, language)}`
                        : t(language, "notThere")}
                    </p>
                    <p className="prompt-lead">{t(language, "pointTo")}</p>
                    <h3 className="latin">{item.label}</h3>
                    <p className="hint">{t(language, "tryAgainHint")}</p>
                    {retryActions}
                  </>
                ) : (
                  <>
                    <p
                      className={
                        pointResult.correct
                          ? "verdict verdict-yes"
                          : "verdict verdict-no"
                      }
                      role="status"
                    >
                      {pointResult.correct
                        ? t(language, "correct")
                        : tapped
                          ? `${t(language, "youTapped")} ${structureName(tapped, language)}`
                          : t(language, "notThere")}
                    </p>
                    <RevealedTerm
                      label={item.label}
                      official={official}
                      meaning={meaning}
                      note={item.note}
                      language={language}
                    />
                    <p className="hint">{choiceReturn}</p>
                    <button
                      type="button"
                      className="action"
                      onClick={advancePoint}
                      disabled={saving || !!error}
                    >
                      {t(language, "next")}
                    </button>
                  </>
                )}
              </>
            ) : game === "choice" ? (
              <>
                {next!.kind === "learn" && !picked && (
                  <p className="badge-new">{t(language, "newCard")}</p>
                )}
                <p className="eyebrow-serif">
                  {categoryLabel(language, structure.category)}
                </p>
                {!picked ? (
                  <>
                    <h3 className="prompt">
                      {t(
                        language,
                        kind ? "vertebraQuestion" : "whichStructure",
                      )}
                    </h3>
                    <p className="hint">{t(language, "chooseLatin")}</p>
                  </>
                ) : (
                  <>
                    <p
                      className={
                        choiceCorrect
                          ? "verdict verdict-yes"
                          : "verdict verdict-no"
                      }
                      role="status"
                    >
                      {choiceCorrect
                        ? t(language, "correct")
                        : t(language, "notThis")}
                    </p>
                    <RevealedTerm
                      label={item.label}
                      official={official}
                      meaning={meaning}
                      note={item.note}
                      members={
                        structure.members
                          ?.map((m) => {
                            const member = maps.structures.get(m);
                            return member
                              ? structureName(member, language)
                              : undefined;
                          })
                          .filter(Boolean)
                          .join(", ") || undefined
                      }
                      language={language}
                    />
                    <p className="hint">{choiceReturn}</p>
                  </>
                )}
                <ChoiceList
                  options={options}
                  pickedId={picked}
                  correctId={structure.id}
                  onPick={choose}
                />
                {picked && (
                  <button
                    type="button"
                    className="action"
                    onClick={advanceChoice}
                    disabled={saving || !!error}
                  >
                    {t(language, "next")}
                  </button>
                )}
              </>
            ) : !showAnswer ? (
              <>
                <p className="eyebrow-serif">
                  {categoryLabel(language, structure.category)}
                </p>
                <h3 className="prompt">{t(language, "nameStructure")}</h3>
                <p className="hint">{t(language, "sayLatin")}</p>
                <button
                  type="button"
                  className="action"
                  onClick={() => setRevealed(true)}
                >
                  {t(language, "showAnswer")}
                </button>
              </>
            ) : (
              <>
                <p className="eyebrow-serif">
                  {categoryLabel(language, structure.category)}
                </p>
                <RevealedTerm
                  label={item.label}
                  official={official}
                  meaning={meaning}
                  note={item.note}
                  members={
                    structure.members
                      ?.map((m) => {
                        const member = maps.structures.get(m);
                        return member
                          ? structureName(member, language)
                          : undefined;
                      })
                      .filter(Boolean)
                      .join(", ") || undefined
                  }
                  language={language}
                />
                {next!.kind === "learn" && (
                  <button
                    type="button"
                    className="action"
                    onClick={learn}
                    disabled={saving || !!error}
                  >
                    {t(language, "gotIt")}
                  </button>
                )}
              </>
            )}
          </div>
        </SwipeCard>
      )}
      {structure && (
        <ExplorerOverlay
          open={explore}
          src={explorerHref(
            structure,
            cardImages[view % Math.max(1, cardImages.length)]?.view,
            { skeletonOnly: deck.id === VERTEBRAL_DECK_ID },
          )}
          title={meaning}
          onClose={() => setExplore(false)}
        />
      )}
    </div>
  );
}
