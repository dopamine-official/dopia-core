"use client";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { homeSchema, openSchema } from "@/lib/contracts";
import { errorMessageKey } from "@/lib/errors";
import { errorCode, track } from "@/lib/analytics";
import { ageConfig } from "@/i18n";
import { Screen, useRetry } from "./page";
import { useSession } from "./providers";
import { ErrorState, Footer, Loading, SiteHeader } from "./ui";
import { Sidebar, useSidebar } from "./sidebar";

export function Home() {
  return (
    <Screen page="home">
      <HomeScreen />
    </Screen>
  );
}

type CardSpot = { character_id: string; section_id: string; position: number };

/**
 * Sends `character_card_viewed` the first time half of a card is on screen, once per card
 * for this view of the home screen. Returns the ref to put on each card.
 */
function useCardViews() {
  const seen = useRef(new Set<string>());
  const spots = useRef(new WeakMap<Element, CardSpot>());
  const observer = useRef<IntersectionObserver | null>(null);
  useEffect(
    () => () => {
      observer.current?.disconnect();
      // A remount (React's dev double mount) starts a new observer.
      observer.current = null;
    },
    [],
  );
  return (spot: CardSpot) => (node: HTMLElement | null) => {
    const id = `${spot.section_id}:${spot.character_id}`;
    if (!node || seen.current.has(id)) return;
    observer.current ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          // Some browsers report any overlap as intersecting; require half the card.
          if (!entry.isIntersecting || entry.intersectionRatio < 0.5) continue;
          const found = spots.current.get(entry.target);
          observer.current?.unobserve(entry.target);
          if (!found) continue;
          const key = `${found.section_id}:${found.character_id}`;
          if (seen.current.has(key)) continue;
          seen.current.add(key);
          track("character_card_viewed", "home", found);
        }
      },
      { threshold: 0.5 },
    );
    spots.current.set(node, spot);
    observer.current.observe(node);
    return () => observer.current?.unobserve(node);
  };
}

/** Query on home naming the character whose chat opens once the guest has logged in. */
const CHAT_AFTER_LOGIN = "chat";
// The login hand-over already acted on: home mounts again later with the same one.
let chatOpenedFor: string | null = null;
function HomeScreen() {
  const {
    t,
    account,
    locale,
    notice,
    openLogin,
    openAdultVerification,
    changeAccount,
    accountRedirect,
    clearAccountRedirect,
  } = useSession();
  const router = useRouter();
  const query = useQueryClient();
  const sidebar = useSidebar();
  const [opening, setOpening] = useState<string | null>(null);
  const openingRef = useRef<AbortController | null>(null);
  const result = useQuery({
    queryKey: ["home", account.account_id, account.adult_mode, locale],
    queryFn: ({ signal }) => api("/home", homeSchema, { signal }),
  });
  const watchCard = useCardViews();
  const retry = useRetry("home_list", () => result.refetch());
  const viewed = useRef(false);
  useEffect(() => {
    // Once per showing of the home screen, with how its first read turned out.
    if (viewed.current || result.isPending) return;
    viewed.current = true;
    track("home_viewed", "home", {
      load_result: result.isError
        ? "failed"
        : result.data.sections.length
          ? "loaded"
          : "empty",
    });
  }, [result.isPending, result.isError, result.data]);
  useEffect(() => () => openingRef.current?.abort(), []);
  function cancelOpening() {
    openingRef.current?.abort();
    openingRef.current = null;
    setOpening(null);
  }
  // `verified`: the retry after the adult verification passed, which never asks again.
  async function open(
    characterId: string,
    source: "card" | "banner",
    verified = false,
  ) {
    // Chat is for members: a guest logs in first, and the chat they chose opens right after
    // (CHARACTER web 2-2).
    if (account.is_guest) {
      openLogin({
        trigger: "chat_open",
        returnTo: `/?${CHAT_AFTER_LOGIN}=${encodeURIComponent(characterId)}&source=${source}`,
      });
      return;
    }
    if (openingRef.current) return;
    const controller = new AbortController();
    openingRef.current = controller;
    setOpening(characterId);
    try {
      const result = await api("/chats/open", openSchema, {
        method: "POST",
        signal: controller.signal,
        // A card starts a new chat each time; the ones before stay in recent chats (CHARACTER web 2-2).
        body: JSON.stringify({ character_id: characterId, new_room: true }),
      });
      if (controller.signal.aborted) return;
      await query.invalidateQueries({ queryKey: ["recent"] });
      if (controller.signal.aborted) return;
      router.push(`/chats/${result.room_id}`);
    } catch (error) {
      if (controller.signal.aborted) return;
      openingRef.current = null;
      setOpening(null);
      // A banner can name an adult character while SAFE is still on (CHARACTER web 2-2).
      const adultOff =
        source === "banner" && errorCode(error) === "adult_mode_required";
      if (
        adultOff &&
        !verified &&
        !account.adult_verified &&
        !account.adult_verification_rejected
      ) {
        openAdultVerification({
          source,
          onPassed: (next) => {
            changeAccount(next);
            void open(characterId, source, true);
          },
        });
        return;
      }
      track("chat_open_failed", "home", {
        source,
        character_id: characterId,
        code: errorCode(error),
      });
      notice(
        t(
          adultOff && account.adult_verification_rejected
            ? "character.adult_verification_rejected"
            : errorMessageKey(error, "character.open_failed"),
        ),
      );
    }
  }
  // Back from a login started by a guest's card: open the chat they chose, once.
  useEffect(() => {
    if (account.is_guest) {
      // A new visitor on this tab: their own login may name the same character again.
      chatOpenedFor = null;
      return;
    }
    // The in-page login hands over its target before the address catches up; a provider
    // round trip arrives with it in the address.
    const target = accountRedirect?.startsWith("/?")
      ? accountRedirect.slice(1)
      : window.location.search;
    const params = new URLSearchParams(target);
    const characterId = params.get(CHAT_AFTER_LOGIN);
    if (!characterId || target === chatOpenedFor) return;
    chatOpenedFor = target;
    const here = new URLSearchParams(window.location.search);
    here.delete(CHAT_AFTER_LOGIN);
    here.delete("source");
    window.history.replaceState(
      null,
      "",
      window.location.pathname + (here.size ? `?${here}` : ""),
    );
    // After this render: opening shows its progress state.
    void Promise.resolve().then(() => {
      // Read: a later guest redirect (session expiry) must not land here again.
      if (accountRedirect?.startsWith("/?")) clearAccountRedirect();
      return open(
        characterId,
        params.get("source") === "banner" ? "banner" : "card",
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival
  }, [account.is_guest, accountRedirect]);
  return (
    <div className="home_page">
      <SiteHeader safe menu={sidebar} />
      <Sidebar state={sidebar} onNavigate={cancelOpening} />
      <main id="main" className="home_main">
        {result.isPending ? (
          <>
            <div className="hero skeleton" />
            <Loading cards />
          </>
        ) : result.isError ? (
          <ErrorState error={result.error} retry={retry} />
        ) : (
          <>
            {result.data.banner && (
              <Banner
                banner={result.data.banner}
                onChat={(characterId) => {
                  if (!openingRef.current) void open(characterId, "banner");
                }}
              />
            )}
            {result.data.sections.length ? (
              result.data.sections.map((section) => (
                <section key={section.id}>
                  <div className="section_heading">
                    <h1>{section.name}</h1>
                  </div>
                  <div className="card_grid">
                    {section.characters.map((character, index) => (
                      <article
                        className="character_card"
                        key={character.id}
                        ref={watchCard({
                          character_id: character.id,
                          section_id: section.id,
                          position: index + 1,
                        })}
                      >
                        <button
                          className="card_link"
                          aria-label={t("character.start", {
                            name: character.name,
                          })}
                          disabled={!!opening}
                          onClick={() => {
                            if (openingRef.current) return;
                            track("character_card_clicked", "home", {
                              character_id: character.id,
                              section_id: section.id,
                              position: index + 1,
                            });
                            void open(character.id, "card");
                          }}
                        >
                          <div className="card_art">
                            <img
                              src={character.image_url}
                              alt=""
                              loading="lazy"
                            />
                            {character.image_url.includes("mock_gray") && (
                              <span
                                className="character_initial"
                                aria-hidden="true"
                              >
                                {character.name[0]}
                              </span>
                            )}
                            {character.is_adult &&
                              ageConfig.rating_mark_url && (
                                <img
                                  className="rating_badge"
                                  src={ageConfig.rating_mark_url}
                                  alt={t("account.adult.rating_mark_alt")}
                                />
                              )}
                          </div>
                          <div className="card_title">
                            <h2>{character.name}</h2>
                            {character.image_count > 0 && (
                              <span
                                className="image_count"
                                aria-label={t("character.image_count", {
                                  count: character.image_count,
                                })}
                              >
                                (🖼️ : {character.image_count})
                              </span>
                            )}
                          </div>
                          <p>{character.tagline}</p>
                          <span className="creator">
                            @{character.creator_name}
                          </span>
                        </button>
                      </article>
                    ))}
                  </div>
                </section>
              ))
            ) : (
              <div className="empty_state">
                <p>{t("character.empty")}</p>
              </div>
            )}
          </>
        )}
        {opening && (
          <p className="sr_only" role="status">
            {t("character.opening")}
          </p>
        )}
        <Footer />
      </main>
    </div>
  );
}

/**
 * The home banner: a picture, and a link only when the operator gave one (CHARACTER web 2-2).
 * The link `/?chat=<character id>` opens that character's chat instead of going anywhere.
 */
function Banner({
  banner,
  onChat,
}: {
  banner: { id: string; image_url: string; link_url: string | null };
  onChat: (characterId: string) => void;
}) {
  const { t } = useSession();
  const picture = <img src={banner.image_url} alt="" />;
  if (!banner.link_url) {
    return (
      <div className="hero" role="img" aria-label={t("character.banner")}>
        {picture}
      </div>
    );
  }
  const clicked = () =>
    track("banner_clicked", "home", { banner_id: banner.id });
  const chat = banner.link_url.startsWith("/?")
    ? new URLSearchParams(banner.link_url.slice(1)).get(CHAT_AFTER_LOGIN)
    : null;
  if (chat) {
    return (
      <button
        className="hero"
        aria-label={t("character.banner")}
        onClick={() => {
          clicked();
          onChat(chat);
        }}
      >
        {picture}
      </button>
    );
  }
  // A path inside the service stays in this tab; any other address opens a new one.
  if (banner.link_url.startsWith("/")) {
    return (
      <Link
        className="hero"
        href={banner.link_url}
        aria-label={t("character.banner")}
        onClick={clicked}
      >
        {picture}
      </Link>
    );
  }
  return (
    <a
      className="hero"
      href={banner.link_url}
      aria-label={t("character.banner")}
      target="_blank"
      rel="noopener noreferrer"
      onClick={clicked}
    >
      {picture}
    </a>
  );
}
