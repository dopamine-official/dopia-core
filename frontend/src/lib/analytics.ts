import posthog, { type PostHog, type PostHogConfig } from "posthog-js";
// Error autocapture ships as a separate script PostHog would fetch at runtime; bundled here
// because BASE_CONFIG turns external loading off.
import "posthog-js/dist/exception-autocapture";
import { ApiError, type Account } from "./contracts";

// Product analytics (TRACKING-PLAN 1, 2). Off when no key is set, e.g. local mock runs and tests.
// A deployment sets only its own key; with both set (a local .env.local) the dev key wins.
const key =
  process.env.NEXT_PUBLIC_DEV_POSTHOG_API_KEY ||
  process.env.NEXT_PUBLIC_PROD_POSTHOG_API_KEY;
const enabled = () => !!key && typeof window !== "undefined";

/** Screen names for the `page` property (TRACKING-PLAN 3, 5, 6, 7). Never a path. */
export type Page =
  | "home"
  | "chat_room"
  | "me"
  | "character_create"
  | "my_characters"
  | "not_found"
  | "error";
export type EventProperties = Record<
  string,
  string | number | boolean | string[] | null
>;

// Shared by both instances: same-origin route (src/app/ingest) so ad blockers do not drop
// events, and nothing loaded or collected beyond the events this app sends itself.
const BASE_CONFIG: Partial<PostHogConfig> = {
  api_host: "/ingest",
  ui_host: "https://us.posthog.com",
  capture_pageleave: false,
  autocapture: false,
  disable_session_recording: true,
  disable_surveys: true,
  // Flags load only when a screen asks for one (exitFeedbackOn), not on every page.
  advanced_disable_feature_flags_on_first_load: true,
  // With flags on, PostHog's project settings load too: keep their extra captures off.
  capture_heatmaps: false,
  capture_performance: false,
  capture_dead_clicks: false,
  disable_external_dependency_loading: true,
  // PostHog drops automated browsers as bots. Keep them on the dev server, where e2e runs
  // and checks events; a build drops them.
  opt_out_useragent_filter: process.env.NODE_ENV !== "production",
  // e2e sends each batch sooner so its checks wait less (playwright.config.ts). Unset, the
  // PostHog default (3 seconds) applies.
  ...(process.env.NEXT_PUBLIC_POSTHOG_FLUSH_MS
    ? {
        request_queue_config: {
          flush_interval_ms: Number(process.env.NEXT_PUBLIC_POSTHOG_FLUSH_MS),
        },
      }
    : {}),
};

function releaseProperties() {
  return {
    // Vercel exposes the deployed commit under this name; no variable to set by hand.
    app_release:
      process.env.NEXT_PUBLIC_APP_RELEASE ??
      process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ??
      "local",
  };
}

let current: { id: string; member: boolean } | null = null;
let locale: string | null = null;

function bootstrap(account: Account) {
  return {
    distinctID: account.account_id,
    // Guests stay anonymous so a later login can merge them into the member.
    isIdentifiedID: !account.is_guest,
  };
}

/** The web common properties that come from the account (TRACKING-PLAN 1). */
function accountProperties(account: Account) {
  return {
    is_member: !account.is_guest,
    // Same rule as the SAFE toggle: only a verified member can have adult mode on.
    adult_mode:
      !account.is_guest && account.adult_verified && account.adult_mode,
  };
}

function registerAll(account: Account) {
  // Browsers that visited while there was a light theme still hold its `theme` property.
  posthog.unregister("theme");
  posthog.register({
    ...releaseProperties(),
    ...accountProperties(account),
    ...(locale ? { locale } : {}),
  });
}

/**
 * Points PostHog at the account the server issued. Called on every account change.
 * PostHog starts only here, after the guest account ID exists, so the first-visit
 * referrer and UTM values land on the same person as the server and AI records.
 */
export function syncAnalyticsAccount(account: Account) {
  if (!enabled()) return;
  const member = !account.is_guest;
  if (current === null) {
    posthog.init(key!, {
      ...BASE_CONFIG,
      bootstrap: bootstrap(account),
      person_profiles: "always",
      capture_pageview: "history_change",
      // Uncaught errors and rejected promises go to PostHog error tracking.
      capture_exceptions: true,
    });
    // A stored ID from an earlier visit wins over bootstrap; replace it with the server's.
    if (posthog.get_distinct_id() !== account.account_id) restart(account);
  } else if (current.id !== account.account_id) {
    if (member && !current.member) {
      // Guest logged in: the guest's history joins the member.
      posthog.identify(account.account_id);
    } else {
      // Logout, withdrawal, or a switch between members: start over as the new account.
      restart(account);
    }
  }
  registerAll(account);
  current = { id: account.account_id, member };
}

function restart(account: Account) {
  posthog.reset({ bootstrap: bootstrap(account) });
}

/** Keeps the `locale` common property in step with the screen language. */
export function setAnalyticsLocale(next: string) {
  locale = next;
  if (enabled() && current !== null) posthog.register({ locale });
}

/** Sends a web event with the common properties; `page` names the screen it happened on. */
export function track(
  event: string,
  page: Page,
  properties: EventProperties = {},
) {
  if (!enabled() || current === null) return;
  posthog.capture(event, { ...properties, page });
}

/**
 * Feature flag `exit_feedback` (CHAT web 6-2), freshly read: the least turns its payload
 * sets (10 without a valid one), or null when it is off or cannot be read.
 */
export function exitFeedbackMinTurns(): Promise<number | null> {
  if (!enabled() || current === null) return Promise.resolve(null);
  return new Promise((resolve) => {
    // The callback also runs at once with flags loaded earlier: only the reload's answer counts.
    let asked = false;
    const stop = posthog.onFeatureFlags(() => {
      if (!asked) return;
      asked = false;
      queueMicrotask(() => stop());
      if (
        posthog.isFeatureEnabled("exit_feedback", { send_event: false }) !==
        true
      )
        return resolve(null);
      const payload = posthog.getFeatureFlagPayload("exit_feedback");
      const turns =
        payload !== null &&
        typeof payload === "object" &&
        "min_turns" in payload
          ? payload.min_turns
          : null;
      resolve(
        Number.isInteger(turns) &&
          (turns as number) >= 1 &&
          (turns as number) <= 999
          ? (turns as number)
          : 10,
      );
    });
    asked = true;
    posthog.reloadFeatureFlags();
  });
}

/** `exit_feedback_viewed`, which also marks the person so the flag stays off for them. */
export function trackExitFeedbackViewed(properties: EventProperties) {
  if (!enabled() || current === null) return;
  posthog.capture(
    "exit_feedback_viewed",
    { ...properties, page: "chat_room" },
    { $set_once: { exit_feedback_shown: true } },
  );
}

/** Reports an error the app caught itself (the error screen), which autocapture never sees. */
export function reportError(error: unknown) {
  if (!enabled() || current === null) return;
  posthog.captureException(error);
}

// Before the session exists there is no account ID to record under. The session failure
// screen still has to be counted, so its events go out under a temporary anonymous ID on a
// separate instance that never touches the main one's storage. These records do not join
// the visitor's later history (TRACKING-PLAN 1).
let beforeSession: PostHog | null = null;

export function trackBeforeSession(
  event: string,
  properties: EventProperties = {},
) {
  if (!enabled()) return;
  if (beforeSession === null) {
    beforeSession =
      posthog.init(
        key!,
        {
          ...BASE_CONFIG,
          persistence: "memory",
          person_profiles: "identified_only",
          capture_pageview: false,
        },
        "before_session",
      ) ?? null;
    beforeSession?.register({
      ...releaseProperties(),
      ...(locale ? { locale } : {}),
    });
  }
  // The account is unknown here, so is_member and adult_mode are left out.
  beforeSession?.capture(event, { ...properties, page: "error" });
}

/** The error code for the `code` property; `unknown` when there is none. */
export function errorCode(error: unknown): string {
  return error instanceof ApiError && error.code ? error.code : "unknown";
}
