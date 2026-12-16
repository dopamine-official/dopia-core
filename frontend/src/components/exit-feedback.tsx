"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  exitFeedbackMinTurns,
  track,
  trackExitFeedbackViewed,
} from "@/lib/analytics";
import { useSession } from "./providers";
import { Modal } from "./ui";

// Feedback asked once, right before a long chat is left (CHAT web 2-2-2 나가기 전 피드백).
const COMMENT_MAX = 500;
const seenKey = (accountId: string) => `exit_feedback_shown:${accountId}`;
function seen(accountId: string) {
  try {
    return localStorage.getItem(seenKey(accountId)) !== null;
  } catch {
    return false;
  }
}

type Trigger = "logo" | "room" | "link" | "back";
type Leaving = { trigger: Trigger; href: string | null };

export function ExitFeedback({
  roomId,
  characterId,
  characterName,
  turns,
}: {
  roomId: string;
  characterId: string;
  characterName: string;
  turns: number;
}) {
  const { t, account } = useSession();
  const router = useRouter();
  // The least turns the flag asks for; null until it answers, and when it is off.
  const [minTurns, setMinTurns] = useState<number | null>(null);
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const [score, setScore] = useState(0);
  const [comment, setComment] = useState("");
  const asked = useRef(false);
  // The flag is read once the room has a completed turn, the least it can ask for.
  const ready = turns >= 1;
  const armed = minTurns !== null && turns >= minTurns;
  const ids = { room_id: roomId, character_id: characterId, turns };
  const idsRef = useRef(ids);
  useLayoutEffect(() => {
    idsRef.current = ids;
  });

  useEffect(() => {
    if (!ready || asked.current || seen(account.account_id)) return;
    asked.current = true;
    let live = true;
    void exitFeedbackMinTurns().then((least) => live && setMinTurns(least));
    return () => {
      live = false;
      asked.current = false;
    };
  }, [ready, account.account_id]);

  useEffect(() => {
    if (!armed) return;
    const open = (next: Leaving) => {
      try {
        localStorage.setItem(seenKey(account.account_id), "1");
      } catch {}
      trackExitFeedbackViewed({ ...idsRef.current, trigger: next.trigger });
      setLeaving(next);
    };
    // A duplicate of this page's entry: the browser's back lands on it and stays here.
    history.pushState(history.state, "", location.href);
    let opened = false;
    const onClick = (event: MouseEvent) => {
      if (opened || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target) return;
      const url = new URL(anchor.href);
      if (url.origin !== location.origin || url.pathname === location.pathname)
        return;
      // Not stopped: the link's own handler still runs, and next/link skips its navigation.
      event.preventDefault();
      opened = true;
      open({
        trigger: anchor.classList.contains("brand")
          ? "logo"
          : url.pathname.startsWith("/chats/")
            ? "room"
            : "link",
        href: url.pathname + url.search,
      });
    };
    const onPop = () => {
      if (opened) {
        // Back again with the modal up: the browser is already leaving.
        track("exit_feedback_skipped", "chat_room", {
          ...idsRef.current,
          method: "back",
        });
        setLeaving(null);
        return;
      }
      opened = true;
      open({ trigger: "back", href: null });
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPop);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPop);
    };
  }, [armed, account.account_id]);

  if (!leaving) return null;
  const go = () => {
    setMinTurns(null);
    setLeaving(null);
    // Over the duplicate entry, so the next page's back returns here only once.
    if (leaving.href) router.replace(leaving.href);
    else history.back();
  };
  const skip = (method: "button" | "backdrop" | "escape") => {
    track("exit_feedback_skipped", "chat_room", { ...ids, method });
    go();
  };
  return (
    <Modal
      className="exit_feedback_modal"
      title={t("chat.exit_feedback.title")}
      closeButton={false}
      onClose={(reason) => skip(reason === "outside" ? "backdrop" : reason)}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!score) return;
          track("exit_feedback_submitted", "chat_room", {
            ...ids,
            character_name: characterName,
            score,
            comment: comment.trim(),
          });
          go();
        }}
      >
        <div
          className="exit_feedback_stars"
          role="radiogroup"
          aria-label={t("chat.exit_feedback.title")}
        >
          {[1, 2, 3, 4, 5].map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={score === value}
              aria-label={t("chat.exit_feedback.score", { n: value })}
              className={value <= score ? "on" : undefined}
              autoFocus={value === 1}
              onClick={() => setScore(value)}
            >
              ★
            </button>
          ))}
        </div>
        <label className="field">
          <textarea
            rows={3}
            maxLength={COMMENT_MAX}
            aria-label={t("chat.exit_feedback.comment")}
            placeholder={t("chat.exit_feedback.comment")}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
        </label>
        <div className="modal_actions">
          <button
            type="button"
            className="button"
            onClick={() => skip("button")}
          >
            {t("chat.exit_feedback.skip")}
          </button>
          <button className="button primary" disabled={!score}>
            {t("chat.exit_feedback.submit")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
