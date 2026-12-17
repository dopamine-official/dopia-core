"use client";
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, request } from "@/lib/api";
import {
  ApiError,
  characterBundleSchema,
  characterDetailSchema,
  characterImageSchema,
  type CharacterDetail,
  type CharacterImage,
} from "@/lib/contracts";
import { errorCode } from "@/lib/analytics";
import { regionConfig } from "@/i18n";
import { shrinkImage } from "@/lib/shrink-image";
import { useCreatorOnly, useSession } from "./providers";
import { Screen, useTrack } from "./page";
import { ErrorState, Icon, Loading } from "./ui";

// The text fields a creator writes: name, length limit and the step it is on (CHARACTER web 2-2-5).
const TEXTS = [
  ["name", 30, "info"],
  ["tagline", 35, "info"],
  ["character_name", 30, "info"],
  ["personality", 2000, "prompt"],
  ["speech_style", 2000, "prompt"],
  ["world_setting", 6000, "prompt"],
  ["status_window_format", 500, "prompt"],
  ["status_window_initial", 500, "prompt"],
  ["status_window_rules", 1000, "prompt"],
  ["first_message", 3000, "start"],
] as const;
type TextKey = (typeof TEXTS)[number][0];
const STEPS = ["info", "prompt", "start", "media", "register"] as const;
type Step = (typeof STEPS)[number];
type Tab = "main" | "status_window";
type Values = Record<TextKey, string> & {
  gender: "" | "female" | "male";
  age: string;
  status_window_enabled: boolean;
  is_adult: boolean;
};
type FieldKey =
  TextKey | "thumbnail" | "prologue_images" | "gender" | "age" | "is_adult";

const ADULT_MIN_AGE = 20;
const MAX_IMAGES = 100;
const MAX_PROLOGUE = 5;
const MAX_BYTES = 4 * 1024 * 1024;
const UPLOADS_AT_ONCE = 3;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const LIMITS = Object.fromEntries(
  TEXTS.map(([key, limit]) => [key, limit]),
) as Record<TextKey, number>;

/** Length as the creator sees it: trimmed, in code points, so an emoji counts once. */
const length = (value: string) => Array.from(value.trim()).length;
/** Keeps a text within its limit; what is over the limit is not taken. */
function clip(value: string, limit: number) {
  return length(value) <= limit
    ? value
    : Array.from(value).slice(0, limit).join("");
}
function toValues(detail: CharacterDetail | null): Values {
  const texts = Object.fromEntries(
    TEXTS.map(([key]) => [key, detail?.[key] ?? ""]),
  ) as Record<TextKey, string>;
  return {
    ...texts,
    gender: detail?.gender ?? "",
    age: detail?.age == null ? "" : String(detail.age),
    status_window_enabled: detail?.status_window_enabled ?? false,
    is_adult: detail?.is_adult ?? false,
  };
}
function stepOf(field: FieldKey): Step {
  if (field === "is_adult") return "register";
  if (field === "thumbnail" || field === "gender" || field === "age")
    return "info";
  if (field === "prologue_images") return "start";
  return TEXTS.find(([key]) => key === field)![2];
}
/** `*action*` in a message shows as emphasis, like the chat room. */
function rich(text: string): ReactNode {
  return text
    .split(/\*([^*\n]+)\*/g)
    .map((part, index) =>
      index % 2 ? (
        <em key={index}>{part}</em>
      ) : (
        <Fragment key={index}>{part}</Fragment>
      ),
    );
}
// A picture's name goes inside [img:name] in a reply and the model has to write it back
// exactly, so it is plain: English letters, digits, _ and -. A space becomes _.
const IMAGE_NAME = /^[A-Za-z0-9_-]+$/;
function imageName(value: string) {
  return value
    .replace(/\s/g, "_")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 40);
}
function imagesKey(images: CharacterImage[]) {
  return JSON.stringify(
    images.map((image) => [image.id, image.name, image.description]),
  );
}
/**
 * Pictures under one name and description: a reply that names it shows one of them. A saved
 * one is the pictures that have its name; one made here with no picture yet is not saved.
 */
type Bundle = { id: string; name: string; description: string; saved: boolean };
type Spare = { id: string; name: string; description: string };
function bundlesOf(images: CharacterImage[], spare: Spare[]): Bundle[] {
  const list: Bundle[] = [];
  for (const { name, description } of images)
    if (name !== null && !list.some((bundle) => bundle.name === name))
      list.push({ id: `saved:${name}`, name, description, saved: true });
  return [...list, ...spare.map((bundle) => ({ ...bundle, saved: false }))];
}
function fieldErrors(error: unknown): { field: string; reason: string }[] {
  if (!(error instanceof ApiError) || !Array.isArray(error.detail)) return [];
  return error.detail.filter(
    (item): item is { field: string; reason: string } =>
      typeof item?.field === "string" && typeof item?.reason === "string",
  );
}

export function CharacterEditor({ characterId }: { characterId?: string }) {
  return (
    <Screen page="character_create">
      <Gate characterId={characterId} />
    </Screen>
  );
}
function Gate({ characterId }: { characterId?: string }) {
  const allowed = useCreatorOnly(
    characterId ? `/characters/${characterId}/edit` : "/characters/new",
  );
  if (!allowed) return null;
  return characterId ? <Existing id={characterId} /> : <Form initial={null} />;
}
/** The edit route: loads the creator's own character first (CHARACTER web 3-2-6). */
function Existing({ id }: { id: string }) {
  const { account, t, notice } = useSession();
  const router = useRouter();
  const result = useQuery({
    queryKey: ["character", account.account_id, id],
    queryFn: ({ signal }) =>
      api(`/characters/${id}`, characterDetailSchema, { signal }),
    // Every entry asks again and never shows an older answer first (4-3-1).
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const error = result.error;
  const gone =
    error instanceof ApiError && (error.status === 403 || error.status === 404);
  useEffect(() => {
    if (!gone) return;
    notice(
      t(
        error.status === 403
          ? "character.create.not_owner"
          : "character.not_found",
      ),
    );
    router.replace("/characters/mine");
  }, [gone, error, notice, router, t]);
  if (result.isPending || gone)
    return (
      <main id="main" className="ce_state">
        <Loading />
      </main>
    );
  if (result.isError)
    return (
      <main id="main" className="ce_state">
        <ErrorState
          message={t("character.create.load_failed")}
          retry={() => void result.refetch()}
        />
      </main>
    );
  return <Form key={result.dataUpdatedAt} initial={result.data} />;
}

type Line = { text: string; error: boolean };
type Thumbnail = { file: File; url: string };
/** A prologue picture: saved ones are the server's address, new ones a file and its preview. */
type Prologue = { url: string; file?: File };
const prologueOf = (detail: CharacterDetail | null): Prologue[] =>
  (detail?.prologue_images ?? []).map((url) => ({ url }));

function Form({ initial }: { initial: CharacterDetail | null }) {
  const { t, account, locale, notice, openAdultVerification, replaceAccount } =
    useSession();
  const send = useTrack();
  const router = useRouter();
  const query = useQueryClient();
  // The last answer of the server; null until a new character is saved once.
  const [saved, setSaved] = useState(initial);
  const savedRef = useRef(initial);
  const [values, setValues] = useState(() => toValues(initial));
  const [thumbnail, setThumbnail] = useState<Thumbnail | null>(null);
  const [prologue, setPrologue] = useState(() => prologueOf(initial));
  const [prologueNote, setPrologueNote] = useState("");
  // While picked files are being made smaller, another pick would add to an outdated list.
  const [prologueBusy, setPrologueBusy] = useState(false);
  const prologueDrag = useRef<number | null>(null);
  const prologueInput = useRef<HTMLInputElement>(null);
  const [images, setImages] = useState<CharacterImage[]>(initial?.images ?? []);
  const imagesRef = useRef(images);
  // The bundles made here that have no picture yet. They are not saved: a bundle is its pictures.
  const [spare, setSpare] = useState<Spare[]>([]);
  const spareRef = useRef(spare);
  const [drafts, setDrafts] = useState<
    Record<string, { name: string; description: string }>
  >({});
  const [imageErrors, setImageErrors] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [step, setStep] = useState<Step>("info");
  const [tab, setTab] = useState<Tab>("main");
  // The pictures being dragged, and what they are over: a bundle's id, "new" or "gallery".
  const [dragged, setDragged] = useState<string[] | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [line, setLine] = useState<Line>({ text: "", error: false });
  const [focus, setFocus] = useState<FieldKey | "media" | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [uploading, setUploading] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const queue = useRef<File[]>([]);
  // The pictures a public character had when nothing of them waited for a submit.
  const [imagesBase, setImagesBase] = useState(() =>
    imagesKey(initial?.images ?? []),
  );
  const alive = useRef(true);
  const mainRef = useRef<HTMLElement>(null);
  const thumbnailInput = useRef<HTMLInputElement>(null);
  const mediaInput = useRef<HTMLInputElement>(null);

  const status = saved?.status ?? "draft";
  // A public character takes only a submit, which makes a revision.
  const canSaveDraft = status !== "approved";
  // Shown whether or not the member is verified; turning it on is what asks (CHARACTER web 4-4).
  const adultAvailable = regionConfig().content.adult_mode_available;
  const age = values.age === "" ? null : Number(values.age);
  const adultLocked = age === null || age < ADULT_MIN_AGE;
  const isAdult = adultAvailable && !adultLocked && values.is_adult;
  const base = toValues(saved);
  const changedTexts = TEXTS.filter(
    ([key]) => values[key].trim() !== base[key],
  ).map(([key]) => key);
  const bundles = bundlesOf(images, spare);
  // Bundle names and descriptions are saved with the character, not on their own.
  const imagesDirty =
    bundles.some((bundle) => {
      const draft = drafts[bundle.id];
      return (
        !!draft &&
        (draft.name.trim() !== bundle.name ||
          draft.description.trim() !== bundle.description)
      );
    }) ||
    // What was typed for a bundle with no picture yet is saved nowhere.
    spare.some((bundle) => bundle.description.trim());
  const prologueChanged =
    JSON.stringify(prologue.map((item) => item.file ?? item.url)) !==
    JSON.stringify(saved?.prologue_images ?? []);
  const dirty =
    !!thumbnail ||
    prologueChanged ||
    imagesDirty ||
    changedTexts.length > 0 ||
    values.gender !== base.gender ||
    values.age !== base.age ||
    values.status_window_enabled !== base.status_window_enabled ||
    isAdult !== base.is_adult;
  // Pictures put back as they were leave nothing to submit.
  const imagesTouched = imagesKey(images) !== imagesBase;
  const imageUrl = thumbnail?.url ?? saved?.image_url ?? null;
  // The last error said: a draft save that ends with one shows the failure toast.
  const failure = useRef("");
  const say = (text: string, error = false) => {
    failure.current = error ? text : "";
    setLine({ text, error });
  };
  const savedAt = () =>
    say(
      t("character.create.saved_at", {
        time: new Date().toLocaleTimeString(locale),
      }),
    );

  function putImages(next: CharacterImage[]) {
    imagesRef.current = next;
    setImages(next);
  }
  function putSpare(next: Spare[]) {
    spareRef.current = next;
    setSpare(next);
  }
  function putSaved(next: CharacterDetail) {
    savedRef.current = next;
    setSaved(next);
    putImages(next.images);
  }
  /**
   * Adding or removing a picture of a public character starts an edit on the server; it is
   * reviewed only after a submit (2-2).
   */
  function imagesChanged() {
    const now = savedRef.current;
    if (now?.status !== "approved" || now.revision_status) return;
    const next: CharacterDetail = { ...now, revision_status: "draft" };
    savedRef.current = next;
    setSaved(next);
  }
  /**
   * After a picture of a public character was removed or renamed: the server ends the edit
   * when the pictures are again what is public, and then nothing is left to submit (2-2).
   */
  async function syncRevision() {
    const id = savedRef.current?.id;
    if (!id || savedRef.current?.status !== "approved") return;
    try {
      const detail = await api(`/characters/${id}`, characterDetailSchema);
      const now = savedRef.current;
      if (!alive.current || !now) return;
      const next = { ...now, revision_status: detail.revision_status };
      savedRef.current = next;
      setSaved(next);
      if (!detail.revision_status) setImagesBase(imagesKey(imagesRef.current));
    } catch {
      // The next load of this screen says it.
    }
  }

  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    send("character_create_viewed", {
      mode: initial ? "edit" : "new",
      status: initial?.status ?? "draft",
      has_revision: !!initial?.revision_status,
    });
  }, [send, initial]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The picture preview is this page's own object; let it go with the page or the next pick.
  useEffect(
    () => () => {
      if (thumbnail) URL.revokeObjectURL(thumbnail.url);
    },
    [thumbnail],
  );
  // Closing the tab or reloading with unsaved changes asks first (2-2-5).
  useEffect(() => {
    if (!dirty) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);
  useEffect(() => {
    if (!zoom) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setZoom(null);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [zoom]);
  // After a step or tab change the field to fix gets the focus.
  useEffect(() => {
    if (!focus) return;
    const target =
      focus === "media"
        ? (document.querySelector<HTMLElement>(".ce_item.bad input") ??
          document.getElementById("ce_media_add"))
        : document.getElementById(`ce_${focus}`);
    target?.focus();
    target?.scrollIntoView({ block: "center" });
    setFocus(null);
  }, [focus, step, tab]);

  function go(next: Step) {
    setStep(next);
    mainRef.current?.scrollTo({ top: 0 });
    send("character_create_step_viewed", { step: next });
  }
  function jump(field: FieldKey | "media") {
    const where = field === "media" ? "media" : stepOf(field);
    if (where !== step) go(where);
    if (where === "prompt")
      setTab(field.startsWith("status_window") ? "status_window" : "main");
    setFocus(field);
  }
  function clearError(field: FieldKey) {
    if (errors[field])
      setErrors((current) => ({ ...current, [field]: undefined }));
  }
  function setText(key: TextKey, value: string) {
    setValues((current) => ({ ...current, [key]: clip(value, LIMITS[key]) }));
    clearError(key);
  }
  function chooseThumbnail(file: File | undefined) {
    // Nothing changes while a save is on its way: its answer replaces what is shown.
    if (!file || busyRef.current) return;
    if (!IMAGE_TYPES.includes(file.type))
      return setErrors((current) => ({
        ...current,
        thumbnail: "invalid_image",
      }));
    if (file.size > MAX_BYTES)
      return setErrors((current) => ({ ...current, thumbnail: "too_large" }));
    setThumbnail({ file, url: URL.createObjectURL(file) });
    clearError("thumbnail");
  }

  /** Lets the preview pictures of new files go once they are off the list. */
  function putPrologue(next: Prologue[]) {
    setPrologue((now) => {
      for (const item of now)
        if (item.file && !next.includes(item)) URL.revokeObjectURL(item.url);
      return next;
    });
  }
  async function addPrologue(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (!files.length || busyRef.current || prologueBusy) return;
    setPrologueBusy(true);
    const added: Prologue[] = [];
    const skipped: string[] = [];
    const skip = (key: string, file: File) =>
      skipped.push(t(`character.create.${key}`, { name: file.name }));
    for (const file of files) {
      if (prologue.length + added.length >= MAX_PROLOGUE) {
        skip("prologue.skipped_limit", file);
        continue;
      }
      if (!IMAGE_TYPES.includes(file.type)) {
        skip("media.skipped_type", file);
        continue;
      }
      const sent = await shrinkImage(file);
      if (sent.size > MAX_BYTES) skip("media.skipped_size", file);
      else added.push({ file: sent, url: URL.createObjectURL(sent) });
    }
    if (!alive.current) return;
    setPrologueBusy(false);
    putPrologue([...prologue, ...added]);
    clearError("prologue_images");
    setPrologueNote(
      skipped.length
        ? t("character.create.media.skipped", {
            count: skipped.length,
            list: skipped.join(", "),
          })
        : "",
    );
  }
  function moveProloguePicture(from: number, to: number) {
    if (to < 0 || to >= prologue.length || from === to) return;
    const next = [...prologue];
    next.splice(to, 0, ...next.splice(from, 1));
    putPrologue(next);
  }

  /** What a submit still needs, in screen order. */
  function missing(): FieldKey[] {
    const list: FieldKey[] = [];
    if (!imageUrl) list.push("thumbnail");
    for (const [key] of TEXTS) {
      if (key === "status_window_rules") continue;
      if (key.startsWith("status_window") && !values.status_window_enabled)
        continue;
      if (!values[key].trim()) list.push(key);
      if (key === "character_name") {
        if (!values.gender) list.push("gender");
        if (age === null) list.push("age");
      }
    }
    return list;
  }
  const label = (field: FieldKey | "persona") =>
    t(`character.create.field.${field}`);

  function body(action: "save" | "submit") {
    const all = !savedRef.current;
    const form = new FormData();
    form.set("action", action);
    for (const [key] of TEXTS)
      if (all || changedTexts.includes(key)) form.set(key, values[key].trim());
    if (all || values.gender !== base.gender) form.set("gender", values.gender);
    if (all || values.age !== base.age) form.set("age", values.age);
    if (all || values.status_window_enabled !== base.status_window_enabled)
      form.set("status_window_enabled", String(values.status_window_enabled));
    if (all || isAdult !== base.is_adult) form.set("is_adult", String(isAdult));
    if (thumbnail) form.set("thumbnail", thumbnail.file);
    if (all || prologueChanged) {
      // New files are named by their place among the files sent: file:0, file:1... (4-1).
      let next = 0;
      const list = prologue.map((item) =>
        item.file ? `file:${next++}` : item.url,
      );
      form.set("prologue_images", JSON.stringify(list));
      for (const item of prologue)
        if (item.file) form.append("prologue_image_files", item.file);
    }
    return form;
  }
  async function reload() {
    const id = savedRef.current?.id;
    if (!id) return;
    try {
      const detail = await api(`/characters/${id}`, characterDetailSchema);
      if (!alive.current) return;
      putSaved(detail);
      setValues(toValues(detail));
      setThumbnail(null);
      putPrologue(prologueOf(detail));
      setErrors({});
      setDrafts({});
      setImageErrors({});
      setPicked([]);
    } catch (error) {
      if (alive.current) leaveOn(error);
    }
  }
  /** Errors that end the editing of this character. True when it handled one. */
  function leaveOn(error: unknown) {
    if (!(error instanceof ApiError)) return false;
    if (error.code === "creation_disabled") {
      notice(t("character.create.disabled"));
      router.replace("/");
      return true;
    }
    if (error.code === "not_owner" || error.code === "character_not_found") {
      notice(
        t(
          error.code === "not_owner"
            ? "character.create.not_owner"
            : "character.not_found",
        ),
      );
      router.replace("/characters/mine");
      return true;
    }
    return false;
  }
  /** Saves or submits. Returns the saved character, or null when nothing was saved. */
  async function persist(action: "save" | "submit") {
    if (busyRef.current) return null;
    if (action === "submit") {
      const list = missing();
      if (list.length) {
        setErrors((current) => ({
          ...current,
          ...Object.fromEntries(list.map((field) => [field, "required"])),
        }));
        jump(list[0]);
        say(
          t("character.create.missing", {
            list: list.map(label).join(", "),
          }),
          true,
        );
        return null;
      }
    }
    // A bundle name that is empty or taken would be refused: fix it first.
    if (badBundles.length) {
      // An empty name says so only now, not while it is being typed again.
      setImageErrors((now) => ({
        ...now,
        ...Object.fromEntries(
          badBundles
            .filter((bundle) => nameProblem(bundle) === "name_required")
            .map((bundle) => [bundle.id, "name_required"]),
        ),
      }));
      jump("media");
      say(t(`character.create.media.${nameProblem(badBundles[0])}`), true);
      return null;
    }
    busyRef.current = true;
    setBusy(true);
    const current = savedRef.current;
    const failedKey =
      action === "save"
        ? "character.create.save_failed"
        : "character.create.submit_failed";
    const event =
      action === "save" ? "character_draft_saved" : "character_submitted";
    try {
      // The pictures first, so a failed picture stops the save before the character changes.
      if (current && !(await saveBundles(current.id))) return null;
      const detail = await api(
        current ? `/characters/${current.id}` : "/characters",
        characterDetailSchema,
        { method: current ? "PATCH" : "POST", body: body(action) },
      );
      if (!alive.current) return null;
      send(event, {
        result: "succeeded",
        character_id: detail.id,
        is_new: !current,
        is_adult: detail.is_adult,
        ...(action === "submit"
          ? { is_revision: detail.revision_status === "pending" }
          : {}),
      });
      putSaved(detail);
      setThumbnail(null);
      // Saved files now have addresses; the next save must not send them again (4-3).
      putPrologue(prologueOf(detail));
      query.removeQueries({ queryKey: ["my_characters"] });
      if (action === "submit") {
        router.push("/characters/mine");
        return detail;
      }
      // The address follows the character without loading the page again (4-3-2).
      if (!current)
        window.history.replaceState(null, "", `/characters/${detail.id}/edit`);
      savedAt();
      return detail;
    } catch (error) {
      if (!alive.current) return null;
      send(event, { result: "failed", code: errorCode(error) });
      if (leaveOn(error)) return null;
      const fields = fieldErrors(error).filter(
        (item) => item.field !== "action",
      );
      if (error instanceof ApiError && error.status === 413) {
        const field: FieldKey = fields.some(
          (item) => item.field === "prologue_images",
        )
          ? "prologue_images"
          : "thumbnail";
        setErrors((now) => ({ ...now, [field]: "too_large" }));
        jump(field);
        say(t("character.create.image_too_large"), true);
      } else if (fields.length) {
        setErrors((now) => ({
          ...now,
          ...Object.fromEntries(
            fields.map((item) => [item.field, item.reason]),
          ),
        }));
        if (fields.some((item) => item.reason === "age_too_low"))
          setValues((now) => ({ ...now, is_adult: false }));
        jump(fields[0].field as FieldKey);
        say(t(failedKey), true);
      } else if (
        error instanceof ApiError &&
        error.code === "adult_verification_required"
      ) {
        say(t("character.create.adult_verification_required"), true);
      } else {
        say(t(failedKey), true);
        if (error instanceof ApiError && error.code === "save_not_allowed")
          void reload();
      }
      return null;
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  // ---------- situation images (2-2-5, 4-4-3) ----------
  /** [stem], or [stem] with a number after it, that no bundle here has. */
  function freeName(stem: string) {
    // Names typed but not saved yet count too: they are saved with the next save.
    const names = new Set(
      bundlesOf(imagesRef.current, spareRef.current).flatMap((bundle) => [
        bundle.name,
        (drafts[bundle.id]?.name ?? bundle.name).trim(),
      ]),
    );
    if (!names.has(stem)) return stem;
    for (let n = 2; ; n++) {
      const suffix = `-${n}`;
      const name = clip(stem, 40 - suffix.length) + suffix;
      if (!names.has(name)) return name;
    }
  }
  async function addFiles(list: FileList | File[] | null) {
    const files = Array.from(list ?? []);
    // One batch at a time: the screen is locked while one runs.
    if (!files.length || busyRef.current || queue.current.length) return;
    queue.current.push(...files);
    let added = 0;
    const skipped: string[] = [];
    const skip = (key: string, file: File) =>
      skipped.push(t(`character.create.media.${key}`, { name: file.name }));
    setUploading({ done: 0, total: files.length });
    try {
      // A new character is saved once first, so the pictures have somewhere to go.
      const id = (savedRef.current ?? (await persist("save")))?.id;
      if (!id) return;
      let stop = false;
      let left = false;
      let next = 0;
      let room = MAX_IMAGES - imagesRef.current.length;
      // Sent with each picture, so the list keeps the order they were picked in
      // whichever upload ends first.
      const base =
        Math.max(-1, ...imagesRef.current.map((image) => image.position)) + 1;
      const add = async (file: File, index: number) => {
        if (stop || room <= 0) {
          stop = true;
          return skip("skipped_limit", file);
        }
        if (!IMAGE_TYPES.includes(file.type)) return skip("skipped_type", file);
        room--;
        try {
          const sent = await shrinkImage(file);
          if (sent.size > MAX_BYTES) {
            room++;
            return skip("skipped_size", file);
          }
          const form = new FormData();
          form.set("file", sent);
          form.set("position", String(base + index));
          // A new picture goes to the gallery; the creator puts it in a bundle.
          const image = await api(
            `/characters/${id}/images`,
            characterImageSchema,
            { method: "POST", body: form },
          );
          if (!alive.current) return;
          putImages(
            [...imagesRef.current, image].sort(
              (a, b) => a.position - b.position,
            ),
          );
          imagesChanged();
          added++;
        } catch (error) {
          room++;
          if (!alive.current) return;
          const code = errorCode(error);
          if (code === "image_limit_reached") {
            stop = true;
            skip("skipped_limit", file);
          } else if (left || leaveOn(error))
            // Uploads refused together say so once.
            left = true;
          else if (error instanceof ApiError && error.status === 413)
            skip("skipped_size", file);
          else if (fieldErrors(error).length) skip("skipped_type", file);
          else skip("skipped_failed", file);
        }
      };
      const worker = async () => {
        while (next < files.length && alive.current && !left) {
          const index = next++;
          await add(files[index], index);
          setUploading((now) => (now ? { ...now, done: now.done + 1 } : now));
        }
      };
      await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, worker));
    } finally {
      queue.current = [];
      if (alive.current) {
        setUploading(null);
        if (added || skipped.length) {
          send("character_images_added", { added, skipped: skipped.length });
          say(
            [
              t("character.create.media.added", { count: added }),
              skipped.length
                ? t("character.create.media.skipped", {
                    count: skipped.length,
                    list:
                      skipped.slice(0, 3).join(", ") +
                      (skipped.length > 3 ? " …" : ""),
                  })
                : "",
            ]
              .filter(Boolean)
              .join(" · "),
            !added,
          );
        }
      }
    }
  }
  const draftOf = (bundle: Bundle) =>
    drafts[bundle.id] ?? { name: bundle.name, description: bundle.description };
  function editBundle(
    bundle: Bundle,
    key: "name" | "description",
    value: string,
  ) {
    const text = key === "name" ? imageName(value) : clip(value, 200);
    if (bundle.saved)
      setDrafts((now) => ({
        ...now,
        [bundle.id]: { ...draftOf(bundle), [key]: text },
      }));
    else
      putSpare(
        spareRef.current.map((item) =>
          item.id === bundle.id ? { ...item, [key]: text } : item,
        ),
      );
    if (key === "name" && imageErrors[bundle.id])
      setImageErrors((now) => ({ ...now, [bundle.id]: "" }));
  }
  function dropImage(id: string) {
    putImages(imagesRef.current.filter((image) => image.id !== id));
    setPicked((now) => now.filter((item) => item !== id));
  }
  /**
   * Saves the bundle names and descriptions typed since the last save, before the
   * character itself. False when the save must stop here.
   */
  async function saveBundles(id: string) {
    // What an earlier try was refused for is asked again now.
    setImageErrors({});
    let changed = false;
    for (const bundle of bundlesOf(imagesRef.current, [])) {
      const draft = drafts[bundle.id];
      if (!draft) continue;
      const change: { name?: string; description?: string } = {};
      if (draft.name.trim() !== bundle.name) change.name = draft.name.trim();
      if (draft.description.trim() !== bundle.description)
        change.description = draft.description.trim();
      if (!Object.keys(change).length) continue;
      // The pictures of the bundle, as they are after this request.
      const retitle = (next: { name: string | null; description: string }) =>
        putImages(
          imagesRef.current.map((image) =>
            image.name === bundle.name ? { ...image, ...next } : image,
          ),
        );
      try {
        retitle(
          await api(
            `/characters/${id}/image-bundles/${encodeURIComponent(bundle.name)}`,
            characterBundleSchema,
            { method: "PATCH", body: JSON.stringify(change) },
          ),
        );
        if (!alive.current) return false;
        imagesChanged();
        changed = true;
      } catch (error) {
        if (!alive.current) return false;
        if (errorCode(error) === "bundle_not_found") {
          // Its pictures were taken out elsewhere: they are in the gallery alone.
          retitle({ name: null, description: "" });
          continue;
        }
        if (!leaveOn(error)) {
          setImageErrors((now) => ({
            ...now,
            [bundle.id]: fieldErrors(error).some(
              (item) => item.reason === "duplicate",
            )
              ? "name_duplicate"
              : "failed",
          }));
          jump("media");
          say(t("character.create.save_failed"), true);
        }
        return false;
      }
    }
    setDrafts({});
    if (changed) await syncRevision();
    return alive.current;
  }
  /**
   * Runs [work] with the screen locked, as a save does: a second press meanwhile does
   * nothing, so two bundles are not made under one name.
   */
  async function locked(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }
  /** Puts pictures in a bundle, or back in the gallery alone with null. */
  const placeImages = (ids: string[], bundle: Bundle | null) =>
    locked(() => place(ids, bundle));
  async function place(ids: string[], bundle: Bundle | null) {
    const id = savedRef.current?.id;
    if (!id) return;
    // A bundle with no picture yet is saved by its first one, under the name typed for it.
    const problem = bundle && !bundle.saved ? nameProblem(bundle) : "";
    if (bundle && problem)
      return setImageErrors((now) => ({ ...now, [bundle.id]: problem }));
    const name = bundle ? bundle.name.trim() : null;
    let moved = false;
    for (const imageId of ids) {
      const image = imagesRef.current.find((item) => item.id === imageId);
      if (!image || (image.name === name && bundle?.saved !== false)) continue;
      try {
        const next = await api(
          `/characters/${id}/images/${imageId}`,
          characterImageSchema,
          {
            method: "PATCH",
            body: JSON.stringify(
              bundle?.saved === false
                ? { name, description: bundle.description.trim() }
                : { name },
            ),
          },
        );
        if (!alive.current) return;
        putImages(
          imagesRef.current.map((item) => (item.id === next.id ? next : item)),
        );
        // Saved now: it is no longer one of the bundles with no picture.
        putSpare(spareRef.current.filter((item) => item.id !== bundle?.id));
        imagesChanged();
        moved = true;
      } catch (error) {
        if (!alive.current || leaveOn(error)) return;
        say(t("character.create.media.failed"), true);
        break;
      }
    }
    // Only what was moved is no longer picked.
    setPicked((now) => now.filter((item) => !ids.includes(item)));
    if (moved) await syncRevision();
  }
  /** A new bundle, with [ids] in it when pictures were dropped to make it. */
  function addBundle(ids: string[] = []) {
    const bundle = {
      id: `new:${crypto.randomUUID()}`,
      name: freeName("image"),
      description: "",
    };
    putSpare([...spareRef.current, bundle]);
    if (ids.length) void placeImages(ids, { ...bundle, saved: false });
  }
  /** The pictures of a deleted bundle stay, in the gallery. */
  function removeBundle(bundle: Bundle) {
    setDrafts((now) => {
      const rest = { ...now };
      delete rest[bundle.id];
      return rest;
    });
    if (!bundle.saved)
      return putSpare(spareRef.current.filter((item) => item.id !== bundle.id));
    void placeImages(
      imagesRef.current
        .filter((image) => image.name === bundle.name)
        .map((image) => image.id),
      null,
    );
  }
  async function removeImages(ids: string[]) {
    const id = savedRef.current?.id;
    if (!id || !ids.length) return;
    let removed = 0;
    let failed = false;
    for (const imageId of ids) {
      try {
        await request(`/characters/${id}/images/${imageId}`, {
          method: "DELETE",
        });
      } catch (error) {
        if (!alive.current) return;
        const code = errorCode(error);
        if (leaveOn(error)) return;
        if (code !== "image_not_found") {
          failed = true;
          continue;
        }
      }
      if (!alive.current) return;
      dropImage(imageId);
      imagesChanged();
      removed++;
    }
    if (removed) await syncRevision();
    if (!alive.current) return;
    say(
      failed
        ? t("character.create.media.failed")
        : t("character.create.media.deleted", { count: removed }),
      failed,
    );
  }
  /** A link out of this screen: with unsaved changes the browser asks first. */
  function guardLeave(event: { preventDefault: () => void }) {
    if (dirty && !window.confirm(t("character.create.leave_confirm")))
      event.preventDefault();
  }

  // ---------- view helpers ----------
  /** What is wrong with a bundle's name, as a message key; "" when nothing is. */
  const nameProblem = (bundle: Bundle) => {
    const name = draftOf(bundle).name.trim();
    if (!name) return "name_required";
    // Only a name saved before the rule can be this: typing never lets one in.
    if (!IMAGE_NAME.test(name)) return "name_invalid";
    return bundles.some(
      (other) => other.id !== bundle.id && draftOf(other).name.trim() === name,
    )
      ? "name_duplicate"
      : "";
  };
  const badBundles = bundles.filter((bundle) => !!nameProblem(bundle));
  const togglePicked = (id: string) =>
    setPicked((now) =>
      now.includes(id) ? now.filter((item) => item !== id) : [...now, id],
    );
  /** A picture: a click shows it large, a drag takes it to a bundle or back to the gallery. */
  // In the gallery, once a picture is picked, a click on a picture picks it instead of
  // enlarging it: the checkbox is small, and several are picked in a row.
  const thumb = (image: CharacterImage, picks = false) => (
    <button
      type="button"
      className="ce_thumb"
      aria-label={t(
        `character.create.media.${picks && picked.length ? "select" : "zoom"}`,
      )}
      onClick={() =>
        picks && picked.length
          ? togglePicked(image.id)
          : setZoom(image.image_url)
      }
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", image.id);
        // The pictures picked in the gallery go together with the one of them dragged.
        setDragged(picked.includes(image.id) ? picked : [image.id]);
      }}
      onDragEnd={() => {
        setDragged(null);
        setDropOn(null);
      }}
    >
      <img src={image.image_url} alt="" loading="lazy" />
    </button>
  );
  /** Makes an element a place to drop the dragged pictures on. */
  const dropProps = (key: string, drop: (ids: string[]) => void) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!dragged) return;
      event.preventDefault();
      setDropOn(key);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node))
        setDropOn((now) => (now === key ? null : now));
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!dragged) return;
      event.preventDefault();
      setDragged(null);
      setDropOn(null);
      drop(dragged);
    },
  });
  const need = missing();
  const done: Record<Step, boolean> = {
    info: !need.some((field) => stepOf(field) === "info"),
    prompt: !need.some((field) => stepOf(field) === "prompt"),
    start: !need.some((field) => stepOf(field) === "start"),
    // Done once a reply has something to show: a picture in a bundle.
    media: images.some((image) => image.name !== null) && !badBundles.length,
    register: !need.length && !badBundles.length,
  };
  const promptKeys: TextKey[] = [
    "personality",
    "speech_style",
    "world_setting",
    "first_message",
    ...(values.status_window_enabled
      ? ([
          "status_window_format",
          "status_window_initial",
          "status_window_rules",
        ] as const)
      : []),
  ];
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const errorText = (field: FieldKey) => {
    const reason = errors[field];
    if (!reason) return null;
    const key =
      reason === "required"
        ? "field_required"
        : reason === "too_long"
          ? "field_too_long"
          : reason === "invalid_image"
            ? // A webp can be turned away too: an animated one of the wrong shape or size.
              field === "thumbnail"
              ? "thumbnail_invalid"
              : "image_type_invalid"
            : reason === "too_large"
              ? "image_too_large"
              : reason === "age_too_low"
                ? "adult_age_hint"
                : "field_invalid";
    return (
      <span className="ce_error" role="alert">
        {t(`character.create.${key}`)}
      </span>
    );
  };
  const textField = (
    key: TextKey,
    options: { long?: boolean; single?: boolean; optional?: boolean } = {},
  ) => (
    <label className={`ce_field ${errors[key] ? "invalid" : ""}`}>
      <span className="ce_label">
        {label(key)}
        {!options.optional && <span className="ce_req"> *</span>}
      </span>
      <span className="ce_hint">{t(`character.create.hint.${key}`)}</span>
      {options.single ? (
        <input
          id={`ce_${key}`}
          type="text"
          autoComplete="off"
          value={values[key]}
          placeholder={
            key === "name" || key === "tagline"
              ? t(`character.create.placeholder.${key}`)
              : undefined
          }
          onChange={(event) => setText(key, event.target.value)}
        />
      ) : (
        <textarea
          id={`ce_${key}`}
          className={options.long ? "long" : ""}
          value={values[key]}
          placeholder={
            key === "status_window_format" || key === "status_window_initial"
              ? t(`character.create.placeholder.${key}`)
              : undefined
          }
          onChange={(event) => setText(key, event.target.value)}
        />
      )}
      <span className="ce_count">
        {number(length(values[key]))}/{number(LIMITS[key])}
      </span>
      {errorText(key)}
    </label>
  );

  const previewName = {
    info: "card",
    register: "card",
    prompt: "chat",
    start: "chat",
    media: "chat",
  }[step];
  const statusSample = values.status_window_enabled
    ? values.status_window_initial.trim()
    : "";
  const reason = saved?.rejection_reason;
  const checklist: [FieldKey, string][] = [
    ["thumbnail", imageUrl ? t("character.create.checklist.present") : ""],
    ...TEXTS.filter(
      ([key]) =>
        values.status_window_enabled || !key.startsWith("status_window"),
    ).flatMap(([key]): [FieldKey, string][] => [
      [
        key,
        values[key].trim()
          ? t("character.create.checklist.filled", {
              count: number(length(values[key])),
            })
          : "",
      ],
      ...(key === "character_name"
        ? ([
            [
              "gender",
              values.gender
                ? t(`character.create.gender.${values.gender}`)
                : "",
            ],
            [
              "age",
              age === null ? "" : t("character.create.checklist.age", { age }),
            ],
          ] as [FieldKey, string][])
        : []),
    ]),
  ];

  return (
    <div className={`ce_app ${step === "media" ? "media" : ""}`}>
      <header className="ce_top">
        <div className="header_start">
          <Link className="brand" href="/" onClick={guardLeave}>
            {t("common.brand")}
          </Link>
        </div>
        {canSaveDraft && (
          <button
            type="button"
            className="button"
            disabled={busy || !!uploading}
            onClick={() => {
              failure.current = "";
              void persist("save").then((done) => {
                if (done) notice(t("character.create.saved"));
                else if (failure.current)
                  notice(t("character.create.save_failed_toast"), true);
              });
            }}
          >
            {t("character.create.save_draft")}
          </button>
        )}
        <button
          type="button"
          className="button primary"
          disabled={
            busy ||
            !!uploading ||
            (status === "approved" &&
              !dirty &&
              !imagesTouched &&
              saved?.revision_status !== "draft")
          }
          onClick={() => void persist("submit")}
        >
          {t("character.create.submit")}
        </button>
      </header>

      <nav className="ce_steps" aria-label={t("character.create.steps_label")}>
        {STEPS.map((id, index) => (
          <button
            key={id}
            type="button"
            className="ce_step"
            aria-current={step === id ? "step" : undefined}
            onClick={() => go(id)}
          >
            <span className="ce_num">{index + 1}</span>
            {t(`character.create.step.${id}`)}
            {id !== "media" && <span className="ce_req">*</span>}
            {done[id] && (
              <span className="ce_done" aria-hidden="true">
                ✓
              </span>
            )}
          </button>
        ))}
      </nav>

      <main
        id="main"
        ref={mainRef}
        className={`ce_main ${over ? "over" : ""}`}
        // Locked while a save or an upload is on its way, so nothing typed or picked
        // meanwhile is lost and a submit cannot cut the upload short.
        inert={busy || !!uploading}
        onDragOver={(event) => {
          // A picture of this screen being dragged is not a file to add.
          if (step !== "media" || dragged) return;
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node))
            setOver(false);
        }}
        onDrop={(event) => {
          if (step !== "media" || dragged) return;
          event.preventDefault();
          setOver(false);
          void addFiles(event.dataTransfer.files);
        }}
      >
        {reason && (status === "rejected" || saved?.revision_status) && (
          <div className="ce_notice reject">
            <strong>{t("character.create.reject_reason_title")}</strong>
            <p>{reason}</p>
          </div>
        )}
        {status === "approved" && (
          <div className="ce_notice">
            <p>{t("character.create.revision.notice")}</p>
          </div>
        )}

        {step === "info" && (
          <section className="ce_pane">
            <div className={`ce_field ${errors.thumbnail ? "invalid" : ""}`}>
              <span className="ce_label">
                {label("thumbnail")}
                <span className="ce_req"> *</span>
              </span>
              <span className="ce_hint">
                {t("character.create.hint.thumbnail")}
              </span>
              <div className="ce_slot">
                <button
                  type="button"
                  id="ce_thumbnail"
                  className="ce_drop"
                  aria-label={label("thumbnail")}
                  onClick={() => thumbnailInput.current?.click()}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    chooseThumbnail(event.dataTransfer.files[0]);
                  }}
                >
                  {imageUrl ? (
                    <img src={imageUrl} alt="" />
                  ) : (
                    t("character.create.thumbnail_slot")
                  )}
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => thumbnailInput.current?.click()}
                >
                  {t("character.create.upload")}
                </button>
                <input
                  ref={thumbnailInput}
                  type="file"
                  hidden
                  accept={IMAGE_TYPES.join(",")}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => {
                    chooseThumbnail(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
              </div>
              {errorText("thumbnail")}
            </div>
            {textField("name", { single: true })}
            {textField("tagline", { single: true })}
            <div
              className={`ce_field ${
                errors.character_name || errors.gender || errors.age
                  ? "invalid"
                  : ""
              }`}
            >
              <span className="ce_label">
                {label("persona")}
                <span className="ce_req"> *</span>
              </span>
              <span className="ce_hint">
                {t("character.create.hint.persona")}
              </span>
              <div className="ce_persona">
                <label className="ce_sub name">
                  <span>{label("character_name")}</span>
                  <input
                    id="ce_character_name"
                    type="text"
                    autoComplete="off"
                    value={values.character_name}
                    placeholder={t(
                      "character.create.placeholder.character_name",
                    )}
                    onChange={(event) =>
                      setText("character_name", event.target.value)
                    }
                  />
                </label>
                <div className="ce_sub">
                  <span id="ce_gender_label">{label("gender")}</span>
                  <div
                    className="ce_choice"
                    role="radiogroup"
                    aria-labelledby="ce_gender_label"
                  >
                    {(["female", "male"] as const).map((gender, index) => (
                      <label key={gender}>
                        <input
                          id={index === 0 ? "ce_gender" : undefined}
                          type="radio"
                          name="gender"
                          value={gender}
                          checked={values.gender === gender}
                          onChange={() => {
                            setValues((now) => ({ ...now, gender }));
                            clearError("gender");
                          }}
                        />
                        {t(`character.create.gender.${gender}`)}
                      </label>
                    ))}
                  </div>
                </div>
                <label className="ce_sub">
                  <span>{label("age")}</span>
                  <span className="ce_unit">
                    <input
                      id="ce_age"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      value={values.age}
                      placeholder={t("character.create.placeholder.age")}
                      onChange={(event) => {
                        // Digits only, up to 99,999 (2-2-5).
                        const digits = event.target.value
                          .replace(/\D/g, "")
                          .slice(0, 5);
                        setValues((now) => ({
                          ...now,
                          age: digits === "" ? "" : String(Number(digits)),
                        }));
                        clearError("age");
                      }}
                    />
                    <i>{t("character.create.age_unit")}</i>
                  </span>
                </label>
              </div>
              <span className="ce_hint after">
                {t("character.create.adult_age_hint")}
              </span>
              {errorText("character_name") ??
                errorText("gender") ??
                errorText("age")}
            </div>
          </section>
        )}

        {step === "prompt" && (
          <section className="ce_pane">
            <div className="ce_tabs" role="tablist">
              {(["main", "status_window"] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  className="ce_tab"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                >
                  {t(`character.create.tab.${id}`)}
                </button>
              ))}
            </div>
            {tab === "main" ? (
              <div role="tabpanel">
                {textField("personality")}
                {textField("speech_style")}
                {textField("world_setting", { long: true })}
              </div>
            ) : (
              <div role="tabpanel">
                <div className="ce_switch_row">
                  <div>
                    <div className="ce_label">
                      {t("character.create.tab.status_window")}
                    </div>
                    <div className="ce_hint">
                      {t("character.create.hint.status_window_enabled")}
                    </div>
                  </div>
                  <label className="ce_switch">
                    <input
                      type="checkbox"
                      aria-label={t(
                        "character.create.field.status_window_enabled",
                      )}
                      checked={values.status_window_enabled}
                      onChange={(event) =>
                        setValues((now) => ({
                          ...now,
                          status_window_enabled: event.target.checked,
                        }))
                      }
                    />
                    <i />
                  </label>
                </div>
                {values.status_window_enabled && (
                  <>
                    {textField("status_window_format")}
                    {textField("status_window_initial")}
                    {textField("status_window_rules", { optional: true })}
                  </>
                )}
              </div>
            )}
          </section>
        )}

        {step === "start" && (
          <section className="ce_pane">
            <div
              className={`ce_field ${errors.prologue_images ? "invalid" : ""}`}
            >
              <span className="ce_label">{label("prologue_images")}</span>
              <span className="ce_hint">
                {t("character.create.hint.prologue_images")}
              </span>
              <ol className="ce_prologue">
                {prologue.map((item, index) => (
                  <li
                    key={item.url}
                    draggable
                    onDragStart={() => (prologueDrag.current = index)}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (prologueDrag.current !== null)
                        moveProloguePicture(prologueDrag.current, index);
                      prologueDrag.current = null;
                    }}
                  >
                    <button
                      type="button"
                      className="ce_drop"
                      aria-label={t("character.create.prologue.picture", {
                        number: index + 1,
                      })}
                      // Arrow keys move it, for those who do not drag.
                      onKeyDown={(event) => {
                        const by =
                          event.key === "ArrowLeft"
                            ? -1
                            : event.key === "ArrowRight"
                              ? 1
                              : 0;
                        if (!by) return;
                        event.preventDefault();
                        moveProloguePicture(index, index + by);
                      }}
                    >
                      <img src={item.url} alt="" />
                    </button>
                    <button
                      type="button"
                      className="ce_prologue_delete"
                      aria-label={t("character.create.media.delete")}
                      onClick={() =>
                        putPrologue(prologue.filter((other) => other !== item))
                      }
                    >
                      <Icon name="close" />
                    </button>
                  </li>
                ))}
                {prologue.length < MAX_PROLOGUE && (
                  <li>
                    <button
                      type="button"
                      id="ce_prologue_images"
                      className="ce_drop"
                      disabled={prologueBusy}
                      onClick={() => prologueInput.current?.click()}
                    >
                      {t("character.create.media.add")}
                    </button>
                  </li>
                )}
              </ol>
              <input
                ref={prologueInput}
                type="file"
                hidden
                multiple
                accept={IMAGE_TYPES.join(",")}
                onChange={(event: ChangeEvent<HTMLInputElement>) => {
                  void addPrologue(event.target.files);
                  event.target.value = "";
                }}
              />
              {prologueNote && <span className="ce_note">{prologueNote}</span>}
              {errorText("prologue_images")}
            </div>
            {textField("first_message", { long: true })}
          </section>
        )}

        {step === "media" && (
          <section className="ce_pane">
            {status === "approved" && (
              <div className="ce_notice">
                <p>{t("character.create.media.revision_notice")}</p>
              </div>
            )}
            <div className="ce_tip">
              <ul>
                <li>{t("character.create.media.tip_1")}</li>
                <li>{t("character.create.media.tip_2")}</li>
                <li>{t("character.create.media.tip_3")}</li>
              </ul>
            </div>
            <div className="ce_media2">
              <div className="ce_bundles">
                <div className="ce_media_bar">
                  <h3>
                    {t("character.create.media.bundles", {
                      count: bundles.length,
                    })}
                  </h3>
                </div>
                {bundles.map((bundle) => {
                  const draft = draftOf(bundle);
                  // A taken name says so as it is typed, an empty one when a save is tried;
                  // a refusal of the server stays until the name changes.
                  const bad =
                    !!imageErrors[bundle.id] || badBundles.includes(bundle);
                  const typed = nameProblem(bundle);
                  const problem =
                    imageErrors[bundle.id] ||
                    (typed === "name_required" ? "" : typed);
                  return (
                    <div
                      key={bundle.id}
                      className={`ce_item ce_bundle ${bad ? "bad" : ""} ${dropOn === bundle.id ? "drop" : ""}`}
                      {...dropProps(
                        bundle.id,
                        (ids) => void placeImages(ids, bundle),
                      )}
                    >
                      <div className="ce_texts">
                        <input
                          type="text"
                          aria-label={t("character.create.media.image_name")}
                          placeholder={t("character.create.media.image_name")}
                          value={draft.name}
                          onChange={(event) =>
                            editBundle(bundle, "name", event.target.value)
                          }
                        />
                        <textarea
                          aria-label={t("character.create.media.description")}
                          placeholder={t(
                            "character.create.media.description_placeholder",
                          )}
                          value={draft.description}
                          onChange={(event) =>
                            editBundle(
                              bundle,
                              "description",
                              event.target.value,
                            )
                          }
                        />
                        {problem && (
                          <span className="ce_error" role="alert">
                            {t(`character.create.media.${problem}`)}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="ce_del"
                        aria-label={t("character.create.media.bundle_delete")}
                        onClick={() => removeBundle(bundle)}
                      >
                        ×
                      </button>
                      <div className="ce_photos">
                        {images
                          .filter(
                            (image) =>
                              bundle.saved && image.name === bundle.name,
                          )
                          .map((image) => (
                            <div key={image.id} className="ce_photo">
                              {thumb(image)}
                              <button
                                type="button"
                                className="ce_del"
                                aria-label={t(
                                  "character.create.media.take_out",
                                )}
                                onClick={() =>
                                  void placeImages([image.id], null)
                                }
                              >
                                −
                              </button>
                            </div>
                          ))}
                      </div>
                    </div>
                  );
                })}
                <button
                  type="button"
                  id="ce_bundle_add"
                  className={`ce_new_bundle ${dropOn === "new" ? "drop" : ""}`}
                  onClick={() => addBundle()}
                  {...dropProps("new", (ids) => addBundle(ids))}
                >
                  {t("character.create.media.bundle_add")}
                </button>
              </div>
              <div
                className={`ce_gallery ${dropOn === "gallery" ? "drop" : ""}`}
                {...dropProps("gallery", (ids) => void placeImages(ids, null))}
              >
                <div className="ce_media_bar">
                  <h3>
                    {t("character.create.media.all", { count: images.length })}
                  </h3>
                  <button
                    type="button"
                    className="button"
                    disabled={!picked.length}
                    onClick={() => void removeImages(picked)}
                  >
                    {picked.length
                      ? t("character.create.media.delete_selected_count", {
                          count: picked.length,
                        })
                      : t("character.create.media.delete_selected")}
                  </button>
                  <button
                    type="button"
                    id="ce_media_add"
                    className="button"
                    onClick={() => mediaInput.current?.click()}
                  >
                    {t("character.create.media.add")}
                  </button>
                </div>
                <input
                  ref={mediaInput}
                  type="file"
                  hidden
                  multiple
                  accept={IMAGE_TYPES.join(",")}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => {
                    void addFiles(event.target.files);
                    event.target.value = "";
                  }}
                />
                {uploading && (
                  <p className="ce_uploading" role="status">
                    {t("character.create.media.uploading", uploading)}
                  </p>
                )}
                <button
                  type="button"
                  className={`ce_dropzone ${images.length ? "small" : ""}`}
                  onClick={() => mediaInput.current?.click()}
                >
                  <strong>{t("character.create.media.drop_title")}</strong>
                </button>
                <div className="ce_photos">
                  {images.map((image) => (
                    <div
                      key={image.id}
                      className={`ce_photo ${image.name === null ? "" : "used"}`}
                    >
                      <input
                        type="checkbox"
                        className="ce_pick"
                        aria-label={t("character.create.media.select")}
                        checked={picked.includes(image.id)}
                        onChange={() => togglePicked(image.id)}
                      />
                      {thumb(image, true)}
                      <button
                        type="button"
                        className="ce_del"
                        aria-label={t("character.create.media.delete")}
                        onClick={() => void removeImages([image.id])}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                {!!picked.length && (
                  <div className="ce_pick_hint">
                    <span role="status">
                      {t("character.create.media.pick_hint")}
                    </span>
                    <button
                      type="button"
                      className="button"
                      onClick={() => setPicked([])}
                    >
                      {t("character.create.media.pick_clear")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {step === "register" && (
          <section className="ce_pane">
            {adultAvailable && (
              <div className="ce_switch_row">
                <div>
                  <div className="ce_label">{label("is_adult")}</div>
                  <div className="ce_hint">
                    {t("character.create.hint.is_adult")}
                  </div>
                  {adultLocked && (
                    <div className="ce_error">
                      {age === null
                        ? t("character.create.adult_age_missing")
                        : t("character.create.adult_age_too_low", {
                            age,
                            min: ADULT_MIN_AGE,
                          })}
                    </div>
                  )}
                </div>
                <label className={`ce_switch ${adultLocked ? "locked" : ""}`}>
                  <input
                    id="ce_is_adult"
                    type="checkbox"
                    aria-label={label("is_adult")}
                    disabled={adultLocked}
                    checked={isAdult}
                    onChange={(event) => {
                      const on = event.target.checked;
                      const set = (is_adult: boolean) => {
                        setValues((now) => ({ ...now, is_adult }));
                        clearError("is_adult");
                      };
                      if (!on || account.adult_verified) return set(on);
                      // Not verified: the switch stays off until the verification passes.
                      if (account.adult_verification_rejected)
                        return say(
                          t("character.create.adult_verification_rejected"),
                          true,
                        );
                      openAdultVerification({
                        source: "character_create",
                        onPassed: (next) => {
                          replaceAccount(next);
                          set(true);
                        },
                      });
                    }}
                  />
                  <i />
                </label>
              </div>
            )}
            <div className="ce_field">
              <span className="ce_label">
                {t("character.create.checklist.title")}
              </span>
              <span className="ce_hint">
                {t("character.create.checklist.hint")}
              </span>
              <table className="ce_sum">
                <tbody>
                  {checklist.map(([field, value]) => {
                    const empty = need.includes(field);
                    return (
                      <tr
                        key={field}
                        className={empty ? "miss" : ""}
                        onClick={() => jump(field)}
                      >
                        <td>
                          <button type="button">{label(field)}</button>
                        </td>
                        <td>
                          {value ||
                            (empty
                              ? t("character.create.checklist.empty")
                              : "—")}
                        </td>
                      </tr>
                    );
                  })}
                  <tr
                    className={badBundles.length ? "miss" : ""}
                    onClick={() => jump("media")}
                  >
                    <td>
                      <button type="button">
                        {t("character.create.field.images")}
                      </button>
                    </td>
                    <td>
                      {badBundles.length
                        ? t("character.create.checklist.images_bad", {
                            count: images.length,
                            bad: badBundles.length,
                          })
                        : t("character.create.checklist.images", {
                            count: images.length,
                          })}
                    </td>
                  </tr>
                  {adultAvailable && (
                    <tr>
                      <td>{label("is_adult")}</td>
                      <td>
                        {t(
                          `character.create.checklist.${isAdult ? "yes" : "no"}`,
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </main>

      <aside className="ce_side">
        <h2>
          {t("character.create.preview.title")}{" "}
          <span>/ {t(`character.create.preview.${previewName}`)}</span>
        </h2>
        <div className="ce_side_body">
          {previewName === "card" ? (
            <div className="ce_card">
              <div className="ce_pic">
                {imageUrl ? (
                  <img src={imageUrl} alt="" />
                ) : (
                  t("character.create.preview.no_image")
                )}
              </div>
              <b>
                {values.name.trim() || t("character.create.preview.name_empty")}
              </b>
              <p>
                {values.tagline.trim() ||
                  t("character.create.preview.tagline_empty")}
              </p>
              {isAdult && <span className="ce_badge">19</span>}
            </div>
          ) : (
            <>
              <div className="ce_chat_head">
                <span className="ce_ava">
                  {imageUrl && <img src={imageUrl} alt="" />}
                </span>
                {values.character_name.trim() ||
                  t("character.create.preview.character_name_empty")}
              </div>
              {prologue.map((item) => (
                <img
                  key={item.url}
                  className="ce_prologue_preview"
                  src={item.url}
                  alt=""
                />
              ))}
              <div className="ce_bubble">
                {values.first_message.trim() ? (
                  rich(values.first_message.trim())
                ) : (
                  <span className="ce_note">
                    {t("character.create.preview.first_message_empty")}
                  </span>
                )}
              </div>
              {statusSample && (
                <div className="ce_status_box">{statusSample}</div>
              )}
              {values.status_window_enabled && !statusSample && (
                <p className="ce_note">
                  {t("character.create.preview.status_hint")}
                </p>
              )}
            </>
          )}
        </div>
      </aside>

      <footer className="ce_foot">
        <span>
          {t("character.create.footer.prompt", {
            count: number(
              promptKeys.reduce((sum, key) => sum + length(values[key]), 0),
            ),
          })}
        </span>
        <span>
          {t("character.create.footer.images", { count: images.length })}
        </span>
        <span
          className={`ce_status ${line.error ? "error" : ""}`}
          role="status"
        >
          {line.text}
        </span>
      </footer>

      {zoom && (
        <button
          type="button"
          className="ce_zoom"
          aria-label={t("character.create.media.zoom_close")}
          onClick={() => setZoom(null)}
        >
          <img src={zoom} alt="" />
        </button>
      )}
    </div>
  );
}
