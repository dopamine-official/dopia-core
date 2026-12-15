"use client";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, request } from "@/lib/api";
import { adminModelsSchema, ApiError, type AdminModel } from "@/lib/contracts";
import { errorMessageKey } from "@/lib/errors";
import { ProviderLogo } from "./model-picker";
import { useSession } from "./providers";
import { ErrorState, Loading } from "./ui";

/** The admin's models: on or off, name, price, default (CHAT web 2-2-8). */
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
  // No admin session, or it lapsed: sign in first (CHAT web 2-2-8).
  if (result.error instanceof ApiError && result.error.status === 404)
    return (
      <AdminLogin signedIn={() => query.invalidateQueries({ queryKey: key })} />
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
  return (
    <main id="main" className="admin_page">
      <div className="admin_head">
        <h1>{t("chat.admin.title")}</h1>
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
      {result.isPending ? (
        <Loading />
      ) : result.isError ? (
        <ErrorState retry={() => void result.refetch()} error={result.error} />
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
