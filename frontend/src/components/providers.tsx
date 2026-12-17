"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import {
  readAccount,
  refreshSession,
  safeReturnTo,
  setApiContext,
  subscribeSession,
} from "@/lib/api";
import { type Account } from "@/lib/contracts";
import { defaultLocale, resolveLocale, text, type Locale } from "@/i18n";
import { messages } from "@/lib/translations";
import {
  errorCode,
  setAnalyticsLocale,
  syncAnalyticsAccount,
  track,
  trackBeforeSession,
} from "@/lib/analytics";
import {
  pageForPath,
  takeLoginReturn,
  type LoginReturn,
  type LoginTrigger,
} from "@/lib/login";
import { errorMessageKey } from "@/lib/errors";
import { withBrowserConsent } from "@/lib/consent";

type Session = {
  account: Account;
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  changeAccount: (account: Account, redirectTo?: string) => void;
  // Same account, new fields: no refetch of what the screen already shows.
  replaceAccount: (account: Account) => void;
  accountRedirect: string | null;
  clearAccountRedirect: () => void;
  login: LoginRequest | null;
  openLogin: (request: {
    trigger: LoginTrigger;
    returnTo?: string;
    error?: string;
  }) => void;
  closeLogin: () => void;
  adultVerification: AdultVerificationRequest | null;
  openAdultVerification: (request: AdultVerificationRequest) => void;
  closeAdultVerification: () => void;
  /** Shows the toast; `failed` puts a red mark before the message. */
  notice: (message: string, failed?: boolean) => void;
};
/** One showing of the adult verification modal (ACCOUNT web 4-4-6). */
export type AdultVerificationRequest = {
  // Where it was opened from: every event of this showing carries it (TRACKING-PLAN 10-6).
  source: "safe_toggle" | "character_create" | "banner";
  // Runs with the new account when the submission passes. Focus goes back to the opener.
  onPassed: (account: Account) => void;
};
export type LoginRequest = {
  // One showing of the modal; kept when a redirect reopens the same one.
  id: number;
  returnTo: string;
  error: string;
  trigger: LoginTrigger;
  // A failed provider round trip this showing reports.
  failed?: LoginReturn;
};
const Context = createContext<Session | null>(null);
export function useSession() {
  const value = useContext(Context);
  if (!value) throw new Error("Session unavailable");
  return value;
}
/** Pages only members see: My Page, chat rooms and the creation screens (ACCOUNT web 3-2). */
export function isMembersOnly(path: string) {
  return (
    path === "/me" ||
    path.startsWith("/chats/") ||
    path.startsWith("/characters/")
  );
}
/**
 * Sends a guest on to the login modal over home, keeping a failed login's notice, and back to
 * [returnTo] after logging in. True when the visitor is a member and the page may render.
 */
export function useMembersOnly(returnTo: string) {
  const { account, accountRedirect } = useSession();
  const router = useRouter();
  useEffect(() => {
    if (!account.is_guest) return;
    const failed =
      new URLSearchParams(window.location.search).get("error") ===
      "login_failed";
    router.replace(
      accountRedirect ??
        `/?login=1&return_to=${encodeURIComponent(returnTo)}${failed ? "&error=login_failed" : ""}`,
    );
  }, [account.is_guest, accountRedirect, returnTo, router]);
  return !account.is_guest;
}
/**
 * The creation screens: members whose account has character creation on (CHARACTER web
 * 2-2-2). A guest goes to the login modal, a member without it goes home. True when the page
 * may render.
 */
export function useCreatorOnly(returnTo: string) {
  const { account } = useSession();
  const router = useRouter();
  const member = useMembersOnly(returnTo);
  const allowed = member && account.character_creation_enabled;
  useEffect(() => {
    if (member && !allowed) router.replace("/");
  }, [member, allowed, router]);
  return allowed;
}
export function Providers({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  // Keep the navigation intent outside the subtree keyed by account ID.
  const [accountRedirect, setAccountRedirect] = useState<string | null>(null);
  // The login modal replaces the old /login page and can be opened from any screen.
  const [login, setLogin] = useState<LoginRequest | null>(null);
  const loginId = useRef(0);
  // A failed or cancelled provider round trip: the modal it reopens, even through the
  // members-only redirect, says so until the visitor closes it or opens another one.
  const loginReturn = useRef<LoginReturn | null>(null);
  const returnChecked = useRef(false);
  const openLogin = useCallback(
    (request: { trigger: LoginTrigger; returnTo?: string; error?: string }) => {
      loginReturn.current = null;
      loginId.current += 1;
      setLogin({
        id: loginId.current,
        returnTo: safeReturnTo(
          request.returnTo ?? window.location.pathname + window.location.search,
        ),
        error: request.error ?? "",
        trigger: request.trigger,
      });
    },
    [],
  );
  const closeLogin = useCallback(() => {
    loginReturn.current = null;
    setLogin(null);
  }, []);
  const [adultVerification, setAdultVerification] =
    useState<AdultVerificationRequest | null>(null);
  const closeAdultVerification = useCallback(
    () => setAdultVerification(null),
    [],
  );
  // Arrived where the account change was heading: adjust during render, not in an effect.
  if (accountRedirect !== null && pathname === accountRedirect)
    setAccountRedirect(null);
  // Home's `/?chat=` hand-over never equals a pathname: home clears it once it has read it.
  const clearAccountRedirect = useCallback(() => setAccountRedirect(null), []);
  const [query] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false, // The transport retries eligible reads once.
            staleTime: 10_000,
            refetchOnWindowFocus: true,
          },
          mutations: { retry: false },
        },
      }),
  );
  const [locale, setLocaleState] = useState<Locale>(defaultLocale);
  const [account, setAccount] = useState<Account | null>(null);
  const [failure, setFailure] = useState("");
  const [toast, setToast] = useState("");
  const localeRef = useRef(locale);
  const accountRef = useRef(account);
  const boot = useRef<Promise<boolean> | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  const [toastFailed, setToastFailed] = useState(false);
  const notify = useCallback((message: string, failed = false) => {
    setToast(message);
    setToastFailed(failed);
  }, []);
  useEffect(() => {
    if (!toast) return;
    // Shown again on every message so it lands above a modal opened since the last one.
    const element = toastRef.current;
    if (element?.showPopover) {
      if (element.matches(":popover-open")) element.hidePopover();
      element.showPopover();
    }
    const timer = setTimeout(() => setToast(""), 4000);
    return () => clearTimeout(timer);
  }, [toast]);
  const applyAccount = useCallback(
    (issued: Account) => {
      const next = withBrowserConsent(issued);
      const previousId = accountRef.current?.account_id;
      const changed = previousId !== next.account_id;
      accountRef.current = next;
      setApiContext(localeRef.current, next.account_id);
      syncAnalyticsAccount(next);
      if (!returnChecked.current) {
        // The first page after a provider round trip: how it ended (TRACKING-PLAN 4-3,
        // 4-4). Here, before any screen shows, so a success comes before the screen's view.
        returnChecked.current = true;
        const returned = takeLoginReturn(
          !next.is_guest,
          window.location.search,
        );
        if (returned?.outcome === "succeeded") {
          // On the screen the modal was opened from, not the one the provider returned to.
          const page = returned.page ?? pageForPath(window.location.pathname);
          if (page)
            track("login_succeeded", page, {
              provider: returned.provider,
              trigger: returned.trigger,
            });
        } else if (returned) loginReturn.current = returned;
      }
      setAccount(next);
      if (changed) query.clear();
      // Initial page loads must preserve this account's saved drafts and turns.
      if (changed && previousId) {
        for (const key of Object.keys(sessionStorage))
          if (key.startsWith("dopia:draft:")) sessionStorage.removeItem(key);
      }
    },
    [query],
  );
  const changeAccount = useCallback(
    (next: Account, redirectTo?: string) => {
      const sameAccount = accountRef.current?.account_id === next.account_id;
      setAccountRedirect(redirectTo ?? null);
      setLogin(null);
      applyAccount(next);
      if (sameAccount) void query.invalidateQueries();
      channel.current?.postMessage({ type: "account" });
      if (redirectTo) router.replace(redirectTo);
    },
    [applyAccount, query, router],
  );
  // Same account, new fields: other tabs still reread it (consent, a rejected verification).
  const replaceAccount = useCallback(
    (next: Account) => {
      applyAccount(next);
      channel.current?.postMessage({ type: "account" });
    },
    [applyAccount],
  );
  const initialize = useCallback(() => {
    if (boot.current) return boot.current;
    setFailure("");
    boot.current = (async () => {
      // A saved choice wins; first visits follow the browser language.
      const saved = resolveLocale(
        localStorage.getItem("dopia:locale") ??
          navigator.languages?.[0] ??
          navigator.language,
      );
      localeRef.current = saved;
      setAnalyticsLocale(saved);
      setLocaleState(saved);
      setApiContext(saved, accountRef.current?.account_id);
      // NEXT_PUBLIC_API_MODE=server talks to chat-server through /api/v1; otherwise
      // the in-page mock transport answers.
      if (process.env.NEXT_PUBLIC_API_MODE !== "server") {
        const { startMockApi } = await import("@/mocks/browser");
        await startMockApi();
      }
      await refreshSession();
      return true;
    })()
      .catch((error) => {
        setFailure(errorMessageKey(error, "common.load_failed"));
        trackBeforeSession("error_screen_viewed", {
          target: "session",
          code: errorCode(error),
        });
        return false;
      })
      .finally(() => {
        boot.current = null;
      });
    return boot.current;
  }, []);
  useEffect(() => {
    const unsubscribe = subscribeSession(applyAccount);
    void initialize();
    const broadcast = new BroadcastChannel("dopia-preview");
    channel.current = broadcast;
    broadcast.onmessage = () => {
      void refreshSession().catch((error) => {
        notify(
          text(
            messages[localeRef.current],
            errorMessageKey(error, "common.load_failed"),
          ),
        );
      });
    };
    return () => {
      unsubscribe();
      broadcast.close();
      channel.current = null;
    };
  }, [applyAccount, initialize, notify]);
  // The login modal address waits until the required consents are given (ACCOUNT web 2-2-6).
  const ready = !!account && !account.consent_required;
  useEffect(() => {
    // `?login=1` (plus optional `return_to` and `error`) opens the login modal on arrival,
    // e.g. after a redirect for a members-only page or a failed provider round trip.
    if (!ready) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("login") !== "1") return;
    // A guest on a members-only page is sent on to home with the same request (useMembersOnly);
    // the modal opens there, so it shows once and over the screen the visitor sees.
    if (isMembersOnly(pathname) && accountRef.current?.is_guest !== false)
      return;
    const target = params.get("return_to");
    const error =
      params.get("error") === "login_failed" ? "account.login.failed" : "";
    for (const key of ["login", "return_to", "error"]) params.delete(key);
    const here = pathname + (params.size ? `?${params}` : "");
    router.replace(here);
    if (accountRef.current?.is_guest === false) {
      if (target) router.replace(safeReturnTo(target));
      return;
    }
    const returned = loginReturn.current;
    const trigger: LoginTrigger = returned
      ? returned.outcome === "failed"
        ? "login_failed"
        : "login_cancelled"
      : error
        ? "login_failed"
        : "members_only";
    setLogin((open) => {
      const same = open && returned && open.trigger === trigger;
      if (!same) loginId.current += 1;
      return {
        id: same ? open.id : loginId.current,
        returnTo: safeReturnTo(target ?? here),
        error,
        trigger,
        failed: returned?.outcome === "failed" ? returned : undefined,
      };
    });
  }, [ready, pathname, router]);
  function retrySession() {
    // A click while the retry is still running would count one retry twice.
    if (boot.current) return;
    trackBeforeSession("retry_clicked", { target: "session" });
    void initialize().then((loaded) =>
      trackBeforeSession("retry_finished", {
        target: "session",
        result: loaded ? "loaded" : "failed",
      }),
    );
  }
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = text(messages[locale], "common.brand");
  }, [locale]);
  function setLocale(next: Locale) {
    const resolved = resolveLocale(next);
    localStorage.setItem("dopia:locale", resolved);
    localeRef.current = resolved;
    setApiContext(resolved, accountRef.current?.account_id);
    setAnalyticsLocale(resolved);
    setLocaleState(resolved);
    // A default nickname comes in the request language (ACCOUNT web 2-2).
    const id = accountRef.current?.account_id;
    if (id) void readAccount(id).then(applyAccount, () => {});
  }
  const t = useCallback(
    (key: string, params?: Record<string, string | number>) =>
      text(messages[locale], key, params),
    [locale],
  );
  return (
    <QueryClientProvider client={query}>
      {failure ? (
        <main className="bootstrap_state">
          <p role="alert">{t(failure)}</p>
          <button className="button primary" onClick={retrySession}>
            {t("common.retry")}
          </button>
        </main>
      ) : !account ? (
        <main className="bootstrap_state">
          <span className="loader" />
          <p role="status">{t("common.loading")}</p>
        </main>
      ) : (
        <Context.Provider
          key={account.account_id}
          value={{
            account,
            locale,
            setLocale,
            t,
            changeAccount,
            replaceAccount,
            accountRedirect,
            clearAccountRedirect,
            login,
            openLogin,
            closeLogin,
            adultVerification,
            openAdultVerification: setAdultVerification,
            closeAdultVerification,
            notice: notify,
          }}
        >
          <a className="skip_link" href="#main">
            {t("common.skip")}
          </a>
          {children}
        </Context.Provider>
      )}
      <div
        ref={toastRef}
        popover="manual"
        className={`toast ${toast ? "visible" : ""} ${toastFailed ? "failed" : ""}`}
        role="status"
      >
        {toast}
      </div>
    </QueryClientProvider>
  );
}
