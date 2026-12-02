"use client";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { api } from "@/lib/api";
import { errorMessageKey } from "@/lib/errors";
import { useSession } from "./providers";
import { Modal } from "./ui";

// The reasons chat-server accepts (CharacterReports.REASONS).
const REASONS = [
  "minor_sexual",
  "illegal_harmful",
  "rights_infringement",
  "other",
] as const;
const DETAIL_MAX = 500;
const reported = z.object({ reported: z.boolean() });

/** A member reports the character of the room they are in. */
export function ReportModal({
  characterId,
  characterName,
  roomId,
  onClose,
}: {
  characterId: string;
  characterName: string;
  roomId: string;
  onClose: () => void;
}) {
  const { t, notice } = useSession();
  const [reason, setReason] = useState<(typeof REASONS)[number] | "">("");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !reason) return;
    setBusy(true);
    setError("");
    try {
      await api(`/characters/${characterId}/reports`, reported, {
        method: "POST",
        body: JSON.stringify({
          reason,
          detail: detail.trim(),
          room_id: roomId,
        }),
      });
    } catch (failure) {
      setBusy(false);
      setError(errorMessageKey(failure));
      return;
    }
    notice(t("chat.report.done"));
    onClose();
  }
  return (
    <Modal
      title={t("chat.report.title")}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)}>
        <p className="muted">{characterName}</p>
        <fieldset className="report_reasons" disabled={busy}>
          <legend>{t("chat.report.reason")}</legend>
          {REASONS.map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="reason"
                value={value}
                checked={reason === value}
                onChange={() => setReason(value)}
              />
              <span>{t(`chat.report.reasons.${value}`)}</span>
            </label>
          ))}
        </fieldset>
        <label className="field">
          {t("chat.report.detail")}
          <textarea
            rows={3}
            maxLength={DETAIL_MAX}
            value={detail}
            disabled={busy}
            onChange={(event) => setDetail(event.target.value)}
          />
        </label>
        {error && (
          <p className="inline_error" role="alert">
            {t(error)}
          </p>
        )}
        <div className="modal_actions">
          <button type="button" className="button" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            className="button danger"
            disabled={busy || !reason}
          >
            {t("chat.report.submit")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
