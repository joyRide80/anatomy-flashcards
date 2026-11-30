import { useEffect } from "react";
import { MessageSquare } from "lucide-react";

/**
 * Temporary trial-period feedback button. To remove it: delete this file, the
 * `<FeedbackButton />` in web/main.tsx, the `useFeedbackContext` calls, and the
 * `.feedback-fab` styles in app/globals.css.
 */
const FORM_URL =
  "https://docs.google.com/forms/d/e/1FAIpQLSdBY6YqQKy5Zix7Z5O-R88T0NeFHe21Rb5BJrxWSSS6miz3Aw/viewform";
/** Entry id of the form's "Page" short-answer question, used to prefill where the visitor was. */
const PAGE_ENTRY = "1056826099";

const contexts = new Map<number, string>();

/**
 * Describe what the visitor is looking at. Pages use level 0 and nested views (a study session,
 * a selected structure) use higher levels, so the tag reads "Session · Arteries · Card: …".
 */
export function useFeedbackContext(text: string, level = 0) {
  useEffect(() => {
    if (!text) return;
    contexts.set(level, text);
    return () => {
      if (contexts.get(level) === text) contexts.delete(level);
    };
  }, [text, level]);
}

function pageTag() {
  const { pathname, search } = window.location;
  const area = pathname.startsWith("/atlas") ? "Atlas" : "Flashcards";
  const detail = [...contexts].sort(([a], [b]) => a - b).map(([, text]) => text);
  return [area, ...detail, `${pathname}${search}`].filter(Boolean).join(" · ").slice(0, 500);
}

export function FeedbackButton() {
  return (
    <button
      type="button"
      data-slot="feedback"
      className="feedback-fab"
      onClick={() => {
        const url = new URL(FORM_URL);
        if (PAGE_ENTRY) {
          url.searchParams.set("usp", "pp_url");
          url.searchParams.set(`entry.${PAGE_ENTRY}`, pageTag());
        }
        window.open(url, "_blank", "noopener");
      }}
    >
      <MessageSquare size={17} aria-hidden="true" />
      <span>Send feedback</span>
    </button>
  );
}
