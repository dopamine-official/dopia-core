"use client";
import { useEffect, useRef, useState } from "react";
import type { Room } from "@/lib/contracts";
import { useSession } from "./providers";
import { Icon } from "./ui";

// The makers whose mark is in public/images/providers; any other shows none.
const LOGOS = new Set(["anthropic", "openai", "deepseek"]);

export function ProviderLogo({ provider }: { provider: string }) {
  if (!LOGOS.has(provider)) return null;
  return (
    // A small local SVG: nothing for next/image to resize.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="provider_logo"
      src={`/images/providers/${provider}.svg`}
      alt=""
    />
  );
}

/** The room's model, left of the send button; its list picks another (CHAT web 2-2-3). */
export function ModelPicker({
  model,
  models,
  busy,
  onPick,
}: {
  model: NonNullable<Room["model"]>;
  models: Room["models"];
  busy: boolean;
  onPick: (id: string) => void;
}) {
  const { t, locale } = useSession();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const number = new Intl.NumberFormat(locale);
  return (
    <div className="model_picker" ref={box}>
      <button
        type="button"
        className="model_button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("chat.model.button", { name: model.name })}
        disabled={busy}
        onClick={() => setOpen((value) => !value)}
      >
        <ProviderLogo provider={model.provider} />
        <span className="model_name">{model.name}</span>
      </button>
      {open && (
        <ul className="model_list" role="menu">
          {models.map((option) => (
            <li key={option.id} role="none">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={option.id === model.id}
                aria-label={t("chat.model.option", {
                  name: option.name,
                  credits: number.format(option.credits_per_turn),
                })}
                onClick={() => {
                  setOpen(false);
                  if (option.id !== model.id) onPick(option.id);
                }}
              >
                <ProviderLogo provider={option.provider} />
                <span className="model_name">{option.name}</span>
                <span className="model_cost">
                  {t("chat.model.cost", {
                    credits: number.format(option.credits_per_turn),
                  })}
                </span>
                <span className="model_check">
                  {option.id === model.id && <Icon name="check" />}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
