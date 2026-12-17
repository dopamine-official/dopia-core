"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { api, readStream, request } from "@/lib/api";
import { ApiError, roomSchema, type Message, type Room } from "@/lib/contracts";
import { errorCode, track } from "@/lib/analytics";
import { errorMessageKey } from "@/lib/errors";
import {
  markStatusChanges,
  splitStatusWindow,
  visibleWhileStreaming,
} from "@/lib/status-window";
import {
  holdBackSceneImage,
  splitSceneImages,
  type SceneImage,
  type ScenePart,
} from "@/lib/scene-images";
import { ModelPicker } from "./model-picker";
import { Screen } from "./page";
import { useMembersOnly, useSession } from "./providers";
import { ErrorState, Icon, Loading, Modal, ProfileMenu } from "./ui";
import { type RecentChat } from "./recent-chats";
import { ExitFeedback } from "./exit-feedback";
import { ReportModal } from "./report";
import { Sidebar, useSidebar } from "./sidebar";
import { StillImage } from "./still-image";

type Pending = { client_message_id: string; content: string };
function readPending(key: string): Pending | null {
  try {
    const saved = JSON.parse(
      sessionStorage.getItem(key) ?? "null",
    ) as Pending | null;
    if (saved?.client_message_id && typeof saved.content === "string")
      return saved;
  } catch {
    sessionStorage.removeItem(key);
  }
  return null;
}
/** 1-based order of a user message among this room's saved user messages (TRACKING-PLAN 5-4). */
// The count after the regenerating notice; nothing when the backend sent no counts.
function attempts(data: { attempt?: number; max_attempts?: number }) {
  return data.attempt && data.max_attempts
    ? ` (${data.attempt}/${data.max_attempts})`
    : "";
}

function turnIndex(room: Room | undefined, clientMessageId: string) {
  const users = (room?.messages ?? []).filter(
    (message) => message.role === "user" && message.turn_status !== "failed",
  );
  const found = users.findIndex(
    (message) => message.client_message_id === clientMessageId,
  );
  return found === -1 ? users.length + 1 : found + 1;
}
/**
 * Asked once per room, before its first message: what the character calls the user.
 * Closing it without a name starts the room with the account's nickname (CHAT web 2-2-2).
 */
function UserNameModal({
  roomId,
  characterId,
  onSaved,
}: {
  roomId: string;
  characterId: string;
  onSaved: () => Promise<void>;
}) {
  const { t } = useSession();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const ids = { room_id: roomId, character_id: characterId };
  // The dialog opens in the modal's layout effect and takes the focus to its close button.
  useEffect(() => input.current?.focus(), []);
  // Once per showing; React's dev double mount must not count it twice.
  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    track("user_name_modal_viewed", "chat_room", {
      room_id: roomId,
      character_id: characterId,
    });
  }, [roomId, characterId]);
  /** `typed` null: no name was given, so the server saves the nickname. */
  async function save(typed: string | null) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await request(`/chats/${roomId}/user-name`, {
        method: "PUT",
        body: JSON.stringify(typed === null ? {} : { user_name: typed }),
      });
      track("user_name_saved", "chat_room", {
        ...ids,
        used_nickname: typed === null,
      });
    } catch (error) {
      // Named meanwhile (another tab) or gone: the room read that follows settles both.
      const settled =
        error instanceof ApiError &&
        (error.code === "user_name_already_set" ||
          [401, 403, 404].includes(error.status));
      if (!settled) {
        track("user_name_save_failed", "chat_room", {
          ...ids,
          code: errorCode(error),
        });
        setBusy(false);
        setFailed(true);
        return;
      }
    }
    // Stays up only if the room read fails; unlocked so another press reads the room again.
    await onSaved();
    setBusy(false);
  }
  const typed = name.trim();
  return (
    <Modal
      className="user_name_modal"
      title={t("chat.user_name.title")}
      onClose={(reason) => {
        if (busy) return;
        track("user_name_modal_closed", "chat_room", {
          ...ids,
          method: reason === "outside" ? "backdrop" : reason,
        });
        void save(null);
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!typed || busy) return;
          track("user_name_submit_clicked", "chat_room", {
            ...ids,
            name_length: [...typed].length,
          });
          void save(typed);
        }}
      >
        <label className="field">
          <input
            ref={input}
            aria-label={t("chat.user_name.title")}
            autoComplete="off"
            maxLength={20}
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              // Enter that ends a Korean composition is not a submit.
              if (event.key === "Enter" && event.nativeEvent.isComposing)
                event.preventDefault();
            }}
          />
        </label>
        {failed && (
          <p className="inline_error" role="alert">
            {t("chat.user_name.failed")}
          </p>
        )}
        <div className="modal_actions">
          <button className="button primary" disabled={busy || !typed}>
            {t("chat.user_name.start")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function Chat({ roomId }: { roomId: string }) {
  // Chat is for members: a guest goes to the login modal over home and comes back here.
  const member = useMembersOnly(`/chats/${roomId}`);
  if (!member) return null;
  return (
    <Screen page="chat_room">
      <ChatRoom roomId={roomId} />
    </Screen>
  );
}
function ChatRoom({ roomId }: { roomId: string }) {
  const { account, locale, t, notice } = useSession();
  const query = useQueryClient();
  const router = useRouter();
  const sidebar = useSidebar();
  const storageKey = `dopia:draft:${account.account_id}:${roomId}`;
  const pendingKey = `${storageKey}:pending`;
  // Chat is keyed by room and sits under a subtree keyed by account, so these keys never
  // change for one instance: read what this tab saved once, at mount.
  const [saved] = useState(() => ({
    draft: sessionStorage.getItem(storageKey) ?? "",
    pending: readPending(pendingKey),
  }));
  const [draft, setDraft] = useState(saved.draft);
  const [pending, setPending] = useState<Pending | null>(saved.pending);
  const [partial, setPartial] = useState("");
  // The id of the user message the arriving reply answers: it settles which picture of a
  // bundle the reply shows, as it does on the server (lib/scene-images.ts).
  const [seed, setSeed] = useState("");
  // The model refused and the reply is being asked for again; told only on a live stream.
  // false while not regenerating; otherwise what follows the notice, e.g. " (2/3)".
  const [regenerating, setRegenerating] = useState<string | false>(false);
  const [error, setError] = useState("");
  // The last reply is being generated again at this member's request; it is hidden meanwhile.
  const [redoing, setRedoing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const pendingRef = useRef<Pending | null>(saved.pending);
  const draftRef = useRef(saved.draft);
  const sending = useRef(saved.pending !== null);
  const disposed = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const follow = useRef(true);
  const firstScroll = useRef(true);
  const restored = useRef(saved.pending !== null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const scene = useRef<HTMLElement>(null);
  const composing = useRef(false);
  const viewed = useRef(false);
  const redirected = useRef(false);
  const retrying = useRef(false);
  const key = ["room", account.account_id, roomId, locale];
  const result = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api(`/chats/${roomId}`, roomSchema, { signal }),
    refetchInterval: (query) =>
      query.state.data?.generating || pendingRef.current ? 600 : false,
  });
  // Turned off by an admin: nothing is sent until the member picks another model.
  const modelOff = result.data?.model?.enabled === false;
  // Once the room has its name, typing can begin: the modal no longer holds the focus.
  const unnamed = result.data?.user_name === null;
  const asked = useRef(false);
  useEffect(() => {
    if (unnamed) asked.current = true;
    else if (asked.current) {
      asked.current = false;
      textarea.current?.focus();
    }
  }, [unnamed]);
  /** Sent once however the room turns out gone: first read, a later refetch, or a send. */
  const recordRedirect = useCallback(
    (code: string) => {
      if (redirected.current) return;
      redirected.current = true;
      track("chat_room_redirected", "chat_room", { room_id: roomId, code });
    },
    [roomId],
  );
  function updateDraft(value: string) {
    draftRef.current = value;
    setDraft(value);
    sessionStorage.setItem(storageKey, value);
  }
  function finishPending(
    failed: boolean,
    message = "chat.failed",
    code = "unknown",
  ) {
    const current = pendingRef.current;
    if (!current) return;
    // Runs once per send: pendingRef is cleared right below.
    if (failed)
      track("message_reply_failed", "chat_room", { room_id: roomId, code });
    else
      track("message_reply_completed", "chat_room", {
        room_id: roomId,
        character_id: result.data?.character.id ?? null,
        turn_index: turnIndex(result.data, current.client_message_id),
      });
    pendingRef.current = null;
    restored.current = false;
    sending.current = false;
    setPending(null);
    setPartial("");
    setRegenerating(false);
    void query.invalidateQueries({ queryKey: ["credits"] });
    sessionStorage.removeItem(pendingKey);
    if (failed) {
      updateDraft(
        current.content + (draftRef.current ? `\n${draftRef.current}` : ""),
      );
      setError(message);
    }
    void query.invalidateQueries({ queryKey: ["recent"] });
    // A reply may have shown a new picture: read while in sight, else when next shown.
    void query.invalidateQueries({ queryKey: ["collection"] });
  }
  useEffect(() => {
    disposed.current = false;
    firstScroll.current = true;
    return () => {
      disposed.current = true;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    const current = pendingRef.current;
    const user = result.data?.messages.find(
      (value) =>
        value.client_message_id === current?.client_message_id &&
        value.role === "user",
    );
    if (user?.turn_status === "failed")
      finishPending(
        true,
        errorMessageKey(new ApiError(user.error_code ?? "", 0), "chat.failed"),
        user.error_code ?? "unknown",
      );
    else if (user?.turn_status === "completed") finishPending(false);
    else if (result.data && current && restored.current && !user)
      finishPending(true);
    // Pending is reconciled with persisted turn state, independently of the live stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result.data]);
  useEffect(() => {
    // The first settled read of this room (TRACKING-PLAN 5-1, 5-2); later refetches are not views.
    if (viewed.current || result.isPending) return;
    viewed.current = true;
    // A room that is gone or not this account's is recorded as a redirect below, not a view.
    if (!(
      result.error instanceof ApiError &&
      [401, 403, 404].includes(result.error.status)
    ))
      track("chat_room_viewed", "chat_room", {
        room_id: roomId,
        character_id: result.data?.character.id ?? null,
        load_result: result.isError ? "failed" : "loaded",
      });
  }, [result.isPending, result.isError, result.error, result.data, roomId]);
  useEffect(() => {
    // A manual retry of a failed room read settles here (TRACKING-PLAN 3-19).
    if (!retrying.current || result.isFetching) return;
    retrying.current = false;
    track("retry_finished", "chat_room", {
      target: "chat_room",
      result: result.isError ? "failed" : "loaded",
    });
  }, [result.isFetching, result.isError]);
  useEffect(() => {
    if (
      result.error instanceof ApiError &&
      [401, 403, 404].includes(result.error.status)
    ) {
      if (result.error.status !== 401) recordRedirect(result.error.code);
      controller.current?.abort();
      sessionStorage.removeItem(storageKey);
      sessionStorage.removeItem(pendingKey);
      notice(t(errorMessageKey(result.error)));
      router.replace("/");
    }
  }, [result.error, router, storageKey, pendingKey, notice, t, recordRedirect]);
  useEffect(() => {
    const element = scene.current;
    if (element && result.data && (follow.current || firstScroll.current)) {
      element.scrollTop = element.scrollHeight;
      firstScroll.current = false;
    }
  }, [result.data, partial, pending]);
  /** The room generates with another model from its next reply (CHAT web 4-1-6). */
  async function pickModel(id: string) {
    const room = result.data;
    if (picking || !room?.model) return;
    setPicking(true);
    try {
      await request(`/chats/${roomId}/model`, {
        method: "PUT",
        body: JSON.stringify({ model_id: id }),
      });
      track("chat_model_changed", "chat_room", {
        room_id: roomId,
        character_id: room.character.id,
        from_model_id: room.model.id,
        to_model_id: id,
      });
    } catch (error) {
      notice(t(errorMessageKey(error)));
    }
    // Read again either way: a refused pick means the list on screen is out of date.
    await query.invalidateQueries({ queryKey: key });
    if (!disposed.current) setPicking(false);
  }
  async function send(method: "button" | "enter") {
    const content = draftRef.current.trim();
    if (
      modelOff ||
      !content ||
      content.length > 4000 ||
      sending.current ||
      redoing ||
      result.data?.generating ||
      !result.data
    )
      return;
    track("message_send_clicked", "chat_room", {
      room_id: roomId,
      character_id: result.data.character.id,
      method,
      // Characters as people see them: an emoji counts once, not as two UTF-16 units.
      length: Array.from(
        new Intl.Segmenter(locale, { granularity: "grapheme" }).segment(
          content,
        ),
      ).length,
    });
    const current = { client_message_id: crypto.randomUUID(), content };
    pendingRef.current = current;
    restored.current = false;
    sending.current = true;
    setPending(current);
    setPartial("");
    setError("");
    updateDraft("");
    follow.current = true;
    sessionStorage.setItem(pendingKey, JSON.stringify(current));
    const abort = new AbortController();
    controller.current = abort;
    try {
      const response = await request(`/chats/${roomId}/messages`, {
        method: "POST",
        body: JSON.stringify(current),
        signal: abort.signal,
      });
      await readStream(response, (event) => {
        if (
          disposed.current ||
          pendingRef.current?.client_message_id !== current.client_message_id
        )
          return;
        if (event.event === "accepted") {
          setSeed(event.data.user_message_id);
          void query.invalidateQueries({
            queryKey: ["room", account.account_id, roomId],
          });
        } else if (event.event === "retrying")
          setRegenerating(attempts(event.data));
        else if (event.event === "token") {
          setRegenerating(false);
          setPartial((value) => value + event.data.text);
        } else if (event.event === "completed") {
          setPartial(event.data.content);
          void query.invalidateQueries({
            queryKey: ["room", account.account_id, roomId],
          });
        } else if (event.event === "failed") {
          finishPending(
            true,
            errorMessageKey(new ApiError(event.data.code, 0), "chat.failed"),
            event.data.code,
          );
          void query.invalidateQueries({
            queryKey: ["room", account.account_id, roomId],
          });
        }
      });
    } catch (error) {
      if (disposed.current || abort.signal.aborted) return;
      // The stream is gone, and with it the word on whether the model is still being asked again.
      setRegenerating(false);
      const message = errorMessageKey(error, "chat.failed");
      if (error instanceof ApiError && error.status === 401) {
        // Identity recovery already failed or switched users; do not start
        // another request for the previous account's pending work.
        if (error.code !== "account_changed")
          finishPending(true, message, error.code);
        return;
      }
      if (error instanceof ApiError && [403, 404].includes(error.status)) {
        recordRedirect(error.code);
        controller.current?.abort();
        sessionStorage.removeItem(storageKey);
        sessionStorage.removeItem(pendingKey);
        notice(t(message));
        router.replace("/");
        return;
      }
      if (
        error instanceof ApiError &&
        [402, 409, 422, 429].includes(error.status)
      ) {
        finishPending(true, message, error.code);
        if (error.status === 409)
          void query.invalidateQueries({ queryKey: key });
        return;
      }
      try {
        const saved = await api(`/chats/${roomId}`, roomSchema);
        if (disposed.current) return;
        query.setQueryData(key, saved);
        const user = saved.messages.find(
          (message) =>
            message.client_message_id === current.client_message_id &&
            message.role === "user",
        );
        if (!user || user.turn_status === "failed")
          finishPending(true, message, user?.error_code ?? errorCode(error));
        else if (user.turn_status === "completed") finishPending(false);
        // A generating turn stays locked and is polled until its terminal state.
      } catch {
        if (!disposed.current) finishPending(true, message, errorCode(error));
      }
    }
  }
  /** Asks for the last reply again; the reply it replaces stays if this fails. */
  async function regenerate() {
    if (sending.current || redoing || !result.data || result.data.generating)
      return;
    track("reply_regenerate_clicked", "chat_room", {
      room_id: roomId,
      character_id: result.data.character.id,
    });
    const room = ["room", account.account_id, roomId];
    // Also holds off a send and a second click until this one settles.
    sending.current = true;
    setRedoing(true);
    setPartial("");
    setError("");
    follow.current = true;
    const abort = new AbortController();
    controller.current = abort;
    let failure = "";
    try {
      const response = await request(`/chats/${roomId}/regenerate`, {
        method: "POST",
        signal: abort.signal,
      });
      await readStream(response, (event) => {
        if (disposed.current) return;
        if (event.event === "accepted") setSeed(event.data.user_message_id);
        else if (event.event === "retrying")
          setRegenerating(attempts(event.data));
        else if (event.event === "token") {
          setRegenerating(false);
          setPartial((value) => value + event.data.text);
        } else if (event.event === "completed") setPartial(event.data.content);
        else if (event.event === "failed") failure = "chat.regenerate_failed";
      });
    } catch (error) {
      if (disposed.current || abort.signal.aborted) return;
      failure =
        error instanceof ApiError &&
        [
          "generation_in_progress",
          "insufficient_credits",
          "model_disabled",
        ].includes(error.code)
          ? errorMessageKey(error)
          : "chat.regenerate_failed";
    }
    if (disposed.current) return;
    // The room is read before the reply is shown again, so the old one never flashes back.
    await query.invalidateQueries({ queryKey: room });
    if (disposed.current) return;
    // Only the stream was lost: the reply is still being written and the room is polled for it.
    if (query.getQueryData<{ generating: boolean }>(key)?.generating)
      failure = "";
    sending.current = false;
    setRedoing(false);
    setRegenerating(false);
    setPartial("");
    setError(failure);
    void query.invalidateQueries({ queryKey: ["recent"] });
    void query.invalidateQueries({ queryKey: ["collection"] });
    void query.invalidateQueries({ queryKey: ["credits"] });
  }
  /** Marks a reply good or bad; the same mark again takes it back. */
  async function rate(message: Message, mark: "up" | "down") {
    const rating = message.rating === mark ? null : mark;
    const put = (value: Message["rating"]) =>
      query.setQueryData<Room>(key, (room) =>
        room
          ? {
              ...room,
              messages: room.messages.map((item) =>
                item.id === message.id ? { ...item, rating: value } : item,
              ),
            }
          : room,
      );
    put(rating);
    try {
      await request(`/chats/${roomId}/messages/${message.id}/rating`, {
        method: "PUT",
        body: JSON.stringify({ rating }),
      });
    } catch (error) {
      if (disposed.current) return;
      put(message.rating);
      setError(errorMessageKey(error));
    }
  }
  function addAction() {
    const input = textarea.current;
    if (!input) return;
    track("action_button_clicked", "chat_room", { room_id: roomId });
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (draftRef.current.length + 2 > 4000) return;
    const next = `${draftRef.current.slice(0, start)}*${draftRef.current.slice(start, end)}*${draftRef.current.slice(end)}`;
    updateDraft(next);
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + 1, end + 1);
    });
  }
  function leaveDeletedRoom(target: RecentChat) {
    if (target.room_id !== roomId) {
      const otherKey = `dopia:draft:${account.account_id}:${target.room_id}`;
      sessionStorage.removeItem(otherKey);
      sessionStorage.removeItem(`${otherKey}:pending`);
      return;
    }
    controller.current?.abort();
    sessionStorage.removeItem(storageKey);
    sessionStorage.removeItem(pendingKey);
    router.replace("/");
  }
  const shown =
    result.data?.messages.filter(
      (message) => message.turn_status !== "failed",
    ) ?? [];
  // Only a reply that ends the conversation can be asked for again, not the room's first message.
  const lastReply =
    shown.at(-1)?.role === "assistant" &&
    shown.at(-1)?.client_message_id != null
      ? shown.at(-1)!
      : null;
  // A reply being generated again (here or in another tab) is hidden until the new one is in.
  const savedMessages = shown.filter(
    (message) =>
      !(
        message === lastReply &&
        (redoing || message.turn_status === "generating")
      ),
  );
  // Each message's view of the character's last status window before it.
  const previousStatuses: (string | null)[] = [];
  let lastStatus: string | null = null;
  for (const message of savedMessages) {
    previousStatuses.push(lastStatus);
    if (message.role === "assistant")
      lastStatus = splitStatusWindow(message.content).status ?? lastStatus;
  }
  const hasPendingUser = savedMessages.some(
    (message) => message.client_message_id === pending?.client_message_id,
  );
  const hasPendingReply = savedMessages.some(
    (message) =>
      message.client_message_id === pending?.client_message_id &&
      message.role === "assistant",
  );
  const generating = !!pending || redoing || !!result.data?.generating;
  const sceneImages = result.data?.character.images ?? [];
  const streamingParts = splitSceneImages(
    holdBackSceneImage(visibleWhileStreaming(partial)),
    sceneImages,
    false,
    seed,
  );
  // A picture gets its height only once it loads, after the scroll effect has run.
  const keepBottom = () => {
    if (follow.current && scene.current)
      scene.current.scrollTop = scene.current.scrollHeight;
  };
  return (
    <div className="chat_page">
      <header className="chat_header">
        {/* On a wide screen with the sidebar open, the sidebar's own button folds it and this
            one is hidden (globals.css). The logo sits in the sidebar or the drawer. */}
        <button
          className="icon_button sidebar_opener"
          aria-label={t("common.menu")}
          aria-expanded={sidebar.open}
          onClick={() => sidebar.toggle(!sidebar.open)}
        >
          <Icon name="menu" />
        </button>
        <div className="chat_identity">
          {result.data && (
            <>
              <StillImage src={result.data.character.image_url} />
              <h1>{result.data.character.name}</h1>
            </>
          )}
        </div>
        <div className="header_actions">
          {result.data && (
            <button
              className="icon_button"
              aria-label={t("chat.report.open")}
              title={t("chat.report.open")}
              onClick={() => setReporting(true)}
            >
              <Icon name="flag" />
            </button>
          )}
          <ProfileMenu />
        </div>
      </header>
      {unnamed && result.data && (
        <UserNameModal
          roomId={roomId}
          characterId={result.data.character.id}
          onSaved={() => {
            // The room joins the recent list only once it has its first message.
            void query.invalidateQueries({ queryKey: ["recent"] });
            return query.invalidateQueries({ queryKey: key });
          }}
        />
      )}
      {reporting && result.data && (
        <ReportModal
          characterId={result.data.character.id}
          characterName={result.data.character.name}
          roomId={roomId}
          onClose={() => setReporting(false)}
        />
      )}
      {result.data && (
        <ExitFeedback
          key={`exit_feedback_${roomId}`}
          roomId={roomId}
          characterId={result.data.character.id}
          characterName={result.data.character.name}
          turns={
            result.data.messages.filter(
              (m) => m.role === "user" && m.turn_status === "completed",
            ).length
          }
        />
      )}
      <Sidebar
        key={roomId}
        state={sidebar}
        currentId={roomId}
        collection={
          result.data
            ? result.data.character.images.length
              ? "show"
              : "none"
            : "loading"
        }
        onDeleted={leaveDeletedRoom}
        drawerTitle={
          <Link
            className="brand"
            href="/"
            onClick={() => track("logo_clicked", "chat_room")}
            onNavigate={sidebar.closeDrawer}
          >
            {t("common.brand")}
          </Link>
        }
      />
      <main
        id="main"
        ref={scene}
        className="chat_scene"
        onScroll={(event) => {
          const node = event.currentTarget;
          const bottom =
            node.scrollHeight - node.scrollTop - node.clientHeight < 80;
          follow.current = bottom;
          setAtBottom(bottom);
        }}
      >
        {result.isPending ? (
          <Loading />
        ) : result.isError ? (
          <ErrorState
            error={result.error}
            retry={() => {
              if (retrying.current) return;
              retrying.current = true;
              track("retry_clicked", "chat_room", { target: "chat_room" });
              void result.refetch();
            }}
          />
        ) : (
          <>
            <p className="ai_notice">{t("chat.notice")}</p>
            <div className="conversation">
              <p className="setting_label">
                {t("chat.setting")} <span>〈 1 / 1 〉</span>
              </p>
              <div
                className="message_list"
                role="log"
                aria-label={t("chat.messages")}
                aria-live="polite"
                aria-relevant="additions text"
              >
                {savedMessages.map((message, index) => (
                  <Bubble
                    key={message.id}
                    message={message}
                    previousStatus={previousStatuses[index]}
                    locale={locale}
                    // The room's first message is the creator's text, not a reply: only the
                    // prologue pictures the server put in by address, no situation image.
                    {...(index === 0 && message.client_message_id === null
                      ? { images: [], saved: true }
                      : { images: sceneImages, saved: true })}
                    onImageLoad={keepBottom}
                    {...(message === lastReply && !generating
                      ? {
                          onRegenerate: () => void regenerate(),
                          onRate: (mark: "up" | "down") =>
                            void rate(message, mark),
                        }
                      : {})}
                  />
                ))}
                {pending && !hasPendingUser && (
                  <Bubble
                    message={{
                      id: pending.client_message_id,
                      role: "user",
                      content: pending.content,
                      created_at: new Date().toISOString(),
                      client_message_id: pending.client_message_id,
                      turn_status: "generating",
                      error_code: null,
                    }}
                    locale={locale}
                    images={[]}
                  />
                )}
                {streamingParts.length && !hasPendingReply ? (
                  <div className="message_wrap assistant" aria-live="off">
                    <SceneParts
                      parts={streamingParts}
                      onImageLoad={keepBottom}
                    />
                  </div>
                ) : generating && !hasPendingReply ? (
                  <div className="typing" role="status">
                    {regenerating === false
                      ? t("chat.generating")
                      : t("chat.regenerating") + regenerating}
                    <span className="typing_dots" aria-hidden="true">
                      <span />
                      <span />
                      <span />
                    </span>
                  </div>
                ) : null}
              </div>
            </div>
          </>
        )}
      </main>
      {!atBottom && (
        <button
          className="scroll_bottom icon_button"
          aria-label={t("chat.bottom")}
          onClick={() => {
            track("scroll_bottom_clicked", "chat_room", { room_id: roomId });
            if (scene.current)
              scene.current.scrollTo({
                top: scene.current.scrollHeight,
                behavior: "smooth",
              });
            follow.current = true;
          }}
        >
          <Icon name="down" />
        </button>
      )}
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send("button");
        }}
      >
        <textarea
          ref={textarea}
          aria-label={t("chat.input")}
          placeholder={t("chat.placeholder")}
          value={draft}
          maxLength={4000}
          rows={2}
          disabled={!result.data || result.isError}
          onChange={(event) => updateDraft(event.target.value)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !composing.current &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229
            ) {
              event.preventDefault();
              void send("enter");
            }
          }}
        />
        <div className="composer_tools">
          <button
            className="action_button"
            type="button"
            aria-label={t("chat.action")}
            onClick={addAction}
          >
            *
          </button>
          <span className="composer_count">
            {t("chat.count", {
              count: new Intl.NumberFormat(locale).format(draft.length),
              limit: new Intl.NumberFormat(locale).format(4000),
            })}
          </span>
          {result.data?.model && (
            <ModelPicker
              model={result.data.model}
              models={result.data.models}
              busy={picking}
              onPick={(id) => void pickModel(id)}
            />
          )}
          <button
            className="send_button"
            type="submit"
            aria-label={t("chat.send")}
            disabled={
              modelOff ||
              generating ||
              !draft.trim() ||
              draft.length > 4000 ||
              !result.data ||
              result.isError
            }
          >
            <Icon name="send" />
          </button>
        </div>
        {(modelOff || error) && (
          <p className="inline_error" role="alert">
            {t(modelOff ? "chat.model.disabled" : error)}
          </p>
        )}
      </form>
    </div>
  );
}
function MessageText({ content }: { content: string }) {
  return content.split(/(\*[^*]+\*)/g).map((part, index) =>
    part.startsWith("*") && part.endsWith("*") ? (
      <em className="action" key={index}>
        {part.slice(1, -1)}
      </em>
    ) : (
      part
    ),
  );
}
/** A reply's text and pictures, one under another: each text its own bubble. */
function SceneParts({
  parts,
  onImageLoad,
}: {
  parts: ScenePart[];
  onImageLoad?: () => void;
}) {
  return parts.map((part, index) =>
    part.type === "text" ? (
      <p className="message assistant" key={index}>
        <MessageText content={part.text} />
      </p>
    ) : (
      <img
        className="scene_image"
        key={index}
        src={part.image_url}
        alt={part.name}
        // Fetched only near the screen: a long room does not download every picture at once.
        loading="lazy"
        onLoad={onImageLoad}
        // A picture whose file is gone leaves no broken frame behind.
        onError={(event) => {
          event.currentTarget.hidden = true;
        }}
      />
    ),
  );
}
function Bubble({
  message,
  previousStatus = null,
  locale,
  images,
  saved,
  onImageLoad,
  onRegenerate,
  onRate,
}: {
  message: Message;
  /** The status window of the character's reply before this one, to mark what changed. */
  previousStatus?: string | null;
  locale: string;
  images: SceneImage[];
  /** Read from the room, so its picture addresses are the server's (lib/scene-images.ts). */
  saved?: boolean;
  onImageLoad?: () => void;
  /** Set on the reply that can be asked for again: the button sits on the time's line. */
  onRegenerate?: () => void;
  /** Set on the same reply: the member marks it good or bad. */
  onRate?: (mark: "up" | "down") => void;
}) {
  const { t } = useSession();
  // Only the character writes a status window; a user's text is shown as typed.
  const { body, status } =
    message.role === "assistant"
      ? splitStatusWindow(message.content)
      : { body: message.content, status: null };
  return (
    <div className={`message_wrap ${message.role}`}>
      {message.role === "assistant" ? (
        <SceneParts
          parts={splitSceneImages(body, images, saved)}
          onImageLoad={onImageLoad}
        />
      ) : (
        body && (
          <p className="message user">
            <MessageText content={body} />
          </p>
        )
      )}
      {status && (
        <p
          className="status_window"
          role="note"
          aria-label={t("chat.status_window")}
        >
          {markStatusChanges(previousStatus, status)}
        </p>
      )}
      <div className="message_meta">
        <time dateTime={message.created_at}>
          {new Intl.DateTimeFormat(locale, {
            hour: "numeric",
            minute: "2-digit",
          }).format(new Date(message.created_at))}
        </time>
        {(onRate || onRegenerate) && (
          <span className="reply_actions">
            {onRate &&
              (["up", "down"] as const).map((mark) => (
                <button
                  key={mark}
                  type="button"
                  aria-label={t(`chat.rate_${mark}`)}
                  title={t(`chat.rate_${mark}`)}
                  aria-pressed={message.rating === mark}
                  onClick={() => onRate(mark)}
                >
                  <Icon name={`thumb_${mark}`} />
                </button>
              ))}
            {onRegenerate && (
              <button
                type="button"
                aria-label={t("chat.regenerate")}
                title={t("chat.regenerate")}
                onClick={onRegenerate}
              >
                <Icon name="reset" />
              </button>
            )}
          </span>
        )}
      </div>
    </div>
  );
}
