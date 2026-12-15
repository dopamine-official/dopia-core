"use client";
import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, request } from "@/lib/api";
import { adminModelsSchema, ApiError, type AdminModel } from "@/lib/contracts";
import { errorMessageKey } from "@/lib/errors";
import { ProviderLogo } from "./model-picker";
import { useSession } from "./providers";
import { ErrorState, Loading } from "./ui";
import {
  Dashboard,
  noTrace,
  refreshDashboard,
  usePersisted,
  type Env,
} from "./admin-dashboard";

// The dashboard comes first; the models are one section of the menu (CHAT web 2-2-8).
const MENUS = [
  ["performance", "성과 지표"],
  ["cost", "비용 지표"],
  ["incidents", "장애 지표"],
  ["users", "유저 트레이싱"],
  ["paths", "화면별 이탈률"],
  ["feedback", "유저 피드백"],
  ["models", "모델 관리"],
] as const;

/** The admin screen: its menu, the models and the dashboard (CHAT web 2-2-8). */
export function AdminModels() {
  const { t, account, notice } = useSession();
  const query = useQueryClient();
  const key = ["admin_models", account.account_id];
  const result = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      api("/admin/chat-models", adminModelsSchema, { signal }),
    refetchOnMount: "always",
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = usePersisted("admin_menu", "performance");
  const [folded, setFolded] = usePersisted("admin_menu_folded", "");
  const [theme, setTheme] = usePersisted("admin_theme", "dark");
  const [env, setEnv] = useState<Env>("dev");
  const [trace, setTrace] = useState(noTrace);
  const [refreshing, setRefreshing] = useState(false);
  // A metric refused with 404: the models are read again, and only if the session is gone
  // too does the login show; otherwise that metric alone shows its failure (CHAT web 2-2-8).
  const lost = useCallback(
    () => void query.invalidateQueries({ queryKey: ["admin_models"] }),
    [query],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.code === "KeyB") {
        event.preventDefault();
        if (!event.repeat) setFolded(folded ? "" : "1");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [folded, setFolded]);
  // No admin session, or it lapsed: sign in first (CHAT web 2-2-8).
  if (result.error instanceof ApiError && result.error.status === 404)
    return (
      <AdminLogin
        signedIn={async () => {
          await query.resetQueries({ queryKey: ["admin_metric"] });
          await query.invalidateQueries({ queryKey: key });
        }}
      />
    );
  // One changed field per request; the list is read again either way, so a refused
  // change shows what is saved.
  const change = async (model: AdminModel, body: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await request(`/admin/chat-models/${model.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
    } catch (error) {
      // A lapsed session shows the login screen once the list is read again.
      if (!(error instanceof ApiError && error.status === 404))
        notice(t(errorMessageKey(error)));
    } finally {
      await query.invalidateQueries({ queryKey: key });
      setBusy(false);
    }
  };
  const current = MENUS.find(([id]) => id === menu) ?? MENUS[0];
  return (
    <div
      className={`admin_shell${folded ? " folded" : ""}${theme === "light" ? " light" : ""}`}
    >
      <nav className="admin_nav" aria-label="관리자 메뉴">
        <div className="admin_brand">
          <button
            className="admin_toggle"
            aria-label="메뉴"
            aria-expanded={!folded}
            onClick={() => setFolded(folded ? "" : "1")}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
          {!folded && <strong>dopia 관리자</strong>}
        </div>
        {!folded && (
          <>
            <select
              className="admin_env"
              aria-label="환경"
              value={env}
              onChange={(event) => setEnv(event.target.value as Env)}
            >
              <option value="dev">dev</option>
              <option value="prod">prod</option>
            </select>
            <div className="admin_menu">
              {MENUS.map(([id, label]) => (
                <button
                  key={id}
                  aria-current={id === current[0] ? "page" : undefined}
                  onClick={() => setMenu(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
      </nav>
      <main id="main" className="admin_main">
        <div className="admin_head">
          <h1>
            {current[0] === "models" ? t("chat.admin.title") : current[1]}
          </h1>
          <div className="admin_head_buttons">
            <button
              className="admin_icon"
              aria-label={theme === "light" ? "다크 모드" : "라이트 모드"}
              title={theme === "light" ? "다크 모드" : "라이트 모드"}
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            >
              {theme === "light" ? (
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
                </svg>
              )}
            </button>
            {current[0] !== "models" && (
              <button
                className="admin_icon"
                aria-label="새로고침"
                title="새로고침"
                disabled={refreshing}
                onClick={() => {
                  setRefreshing(true);
                  void refreshDashboard(query).finally(() =>
                    setRefreshing(false),
                  );
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" />
                </svg>
              </button>
            )}
            <button
              className="button"
              onClick={() =>
                void request("/admin/logout", { method: "POST" })
                  .catch((error) => notice(t(errorMessageKey(error))))
                  .finally(() => query.invalidateQueries({ queryKey: key }))
              }
            >
              {t("chat.admin.logout")}
            </button>
          </div>
        </div>
        {current[0] !== "models" ? (
          <div className="admin_stack">
            <Dashboard
              menu={current[0]}
              env={env}
              lost={lost}
              trace={trace}
              setTrace={setTrace}
              traceUser={(uid) => {
                setTrace({ ...noTrace, uid });
                setMenu("users");
              }}
            />
          </div>
        ) : result.isPending ? (
          <Loading />
        ) : result.isError ? (
          <ErrorState
            retry={() => void result.refetch()}
            error={result.error}
          />
        ) : (
          <table className="admin_models">
            <thead>
              <tr>
                <th />
                <th>{t("chat.admin.id")}</th>
                <th>{t("chat.admin.name")}</th>
                <th>{t("chat.admin.credits")}</th>
                <th>{t("chat.admin.enabled")}</th>
                <th>{t("chat.admin.default")}</th>
              </tr>
            </thead>
            <tbody>
              {result.data.models.map((model) => (
                // Remounted when the saved values change, so a refused edit goes back to them.
                <Row
                  key={`${model.id}:${model.name}:${model.credits_per_turn}`}
                  model={model}
                  busy={busy}
                  change={change}
                />
              ))}
            </tbody>
          </table>
        )}
      </main>
    </div>
  );
}

function Row({
  model,
  busy,
  change,
}: {
  model: AdminModel;
  busy: boolean;
  change: (model: AdminModel, body: Record<string, unknown>) => void;
}) {
  const { t } = useSession();
  const [name, setName] = useState(model.name);
  const [credits, setCredits] = useState(String(model.credits_per_turn));
  const saveName = () => {
    const value = name.trim();
    if (value === model.name) return;
    if (!value) setName(model.name);
    else change(model, { name: value });
  };
  const saveCredits = () => {
    const value = Number(credits);
    if (value === model.credits_per_turn) return;
    if (
      credits.trim() === "" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 1000
    )
      setCredits(String(model.credits_per_turn));
    else change(model, { credits_per_turn: value });
  };
  const blurOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur();
  };
  return (
    <tr>
      <td>
        <ProviderLogo provider={model.provider} />
      </td>
      <td className="admin_model_id">{model.id}</td>
      <td>
        <input
          aria-label={t("chat.admin.name_of", { id: model.id })}
          value={name}
          maxLength={40}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
          onBlur={saveName}
          onKeyDown={blurOnEnter}
        />
      </td>
      <td>
        <input
          aria-label={t("chat.admin.credits_of", { id: model.id })}
          type="number"
          min={0}
          max={1000}
          step={1}
          value={credits}
          disabled={busy}
          onChange={(event) => setCredits(event.target.value)}
          onBlur={saveCredits}
          onKeyDown={blurOnEnter}
        />
      </td>
      <td>
        <input
          aria-label={t("chat.admin.enabled_of", { id: model.id })}
          type="checkbox"
          role="switch"
          checked={model.enabled}
          // The default model stays on.
          disabled={busy || model.is_default}
          onChange={(event) => change(model, { enabled: event.target.checked })}
        />
      </td>
      <td>
        <input
          aria-label={t("chat.admin.default_of", { id: model.id })}
          type="radio"
          name="default_model"
          checked={model.is_default}
          // A model that is off cannot be the default.
          disabled={busy || !model.enabled}
          onChange={() => change(model, { is_default: true })}
        />
      </td>
    </tr>
  );
}

/** Google login for the admin screen, apart from the service's (CHAT web 2-2-8). */
function AdminLogin({ signedIn }: { signedIn: () => Promise<void> }) {
  const { t, notice } = useSession();
  // Shown only after the list came back 404 in the browser, so window is there.
  const [denied] = useState(
    () => new URLSearchParams(window.location.search).get("denied") === "1",
  );
  const [busy, setBusy] = useState(false);
  // Back from Google without finishing: the restored page lets the button be pressed again.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
  async function signIn() {
    if (busy) return;
    setBusy(true);
    if (process.env.NEXT_PUBLIC_LOGIN === "oauth") {
      window.location.assign("/api/v1/account/auth/google/admin/start");
      return;
    }
    try {
      await request("/mock/admin_login", { method: "POST" });
      await signedIn();
    } catch (error) {
      notice(t(errorMessageKey(error)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main id="main" className="admin_page admin_login">
      <h1>{t("chat.admin.login_title")}</h1>
      {denied && <p role="alert">{t("chat.admin.denied")}</p>}
      <button
        className="button provider google"
        disabled={busy}
        onClick={() => void signIn()}
      >
        <b className="google_mark" aria-hidden="true">
          G
        </b>
        {t("chat.admin.login_button")}
      </button>
    </main>
  );
}
