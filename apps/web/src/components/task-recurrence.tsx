"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import { newerTask } from "@/lib/edit-conflict";
import { Button } from "./ui/button";

type Recurrence = {
  unit: "DAILY" | "WEEKLY" | "MONTHLY";
  interval: number;
  timezone: "UTC" | "Asia/Ho_Chi_Minh";
  anchorDate: string;
  endDate: string | null;
  nextOccurrence: string;
  pausedAt: string | null;
  lastError: string | null;
};
function todayVietnam() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: string) =>
    parts.find((part) => part.type === type)!.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}
export function TaskRecurrence({
  base,
  canManage,
  t,
}: {
  base: string;
  canManage: boolean;
  t: CoreText;
}) {
  const client = useQueryClient();
  // Snapshot taken when the form opens, so a refresh cannot replace typed values.
  // The version comes with the schedule: pairing it with the separately cached
  // task could hide a schedule change made by someone else.
  const [editing, setEditing] = useState<{
    version: number;
    rule: Recurrence | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `${base}/recurrence`;
  const query = useQuery({
    queryKey: ["task-recurrence", base],
    queryFn: () => api<{ version: number; item: Recurrence | null }>(path),
  });
  const recurrence = query.data?.item;
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api(
        path,
        {
          version: editing.version,
          unit: String(form.get("unit")),
          interval: Number(form.get("interval")),
          timezone: String(form.get("timezone")),
          anchorDate: String(form.get("anchorDate")),
          endDate: form.get("endDate") ? String(form.get("endDate")) : null,
        },
        true,
        "PUT",
      );
      await client.invalidateQueries();
      setEditing(null);
    } catch (cause) {
      const fresh = await newerTask(cause, base, editing.version);
      if (fresh) setEditing({ ...editing, version: fresh.version });
      setError(fresh ? `${t.itemChanged} ${t.draftKept}` : message(t, cause));
    } finally {
      setBusy(false);
    }
  }
  async function toggle() {
    setBusy(true);
    setError("");
    try {
      await api(`${path}/${recurrence?.pausedAt ? "resume" : "pause"}`, {});
      await client.invalidateQueries();
    } catch (cause) {
      setError(message(t, cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="task-recurrence"
      aria-labelledby="task-recurrence-title"
    >
      <div className="task-comments-heading">
        <h3 id="task-recurrence-title">{t.recurrence}</h3>
        {canManage && (
          <Button
            variant="ghost"
            disabled={!editing && (query.isFetching || query.isError)}
            onClick={() => {
              setError("");
              setEditing(
                editing || !query.data
                  ? null
                  : { version: query.data.version, rule: query.data.item },
              );
            }}
          >
            {recurrence ? t.edit : t.recurrenceSet}
          </Button>
        )}
      </div>
      {query.isPending ? (
        <p role="status">{t.loading}</p>
      ) : query.error ? (
        <p role="alert">
          {t.error}
          <Button onClick={() => void query.refetch()}>{t.retry}</Button>
        </p>
      ) : recurrence ? (
        <p>
          {recurrence.interval} ×{" "}
          {
            {
              DAILY: t.recurrenceDaily,
              WEEKLY: t.recurrenceWeekly,
              MONTHLY: t.recurrenceMonthly,
            }[recurrence.unit]
          }{" "}
          · {recurrence.timezone}
          <br />
          {t.recurrenceNext}: {recurrence.nextOccurrence}
          {recurrence.pausedAt ? ` · ${t.recurrencePaused}` : ""}
        </p>
      ) : (
        <p>{t.recurrenceEmpty}</p>
      )}
      {recurrence?.lastError && <p role="alert">{t.recurrencePaused}</p>}
      {canManage && recurrence && (
        <Button variant="ghost" disabled={busy} onClick={() => void toggle()}>
          {recurrence.pausedAt ? t.recurrenceResume : t.recurrencePause}
        </Button>
      )}
      {editing && canManage && (
        <form className="core-form" onSubmit={(event) => void save(event)}>
          <label>
            {t.recurrenceUnit}
            <select name="unit" defaultValue={editing.rule?.unit ?? "DAILY"}>
              <option value="DAILY">{t.recurrenceDaily}</option>
              <option value="WEEKLY">{t.recurrenceWeekly}</option>
              <option value="MONTHLY">{t.recurrenceMonthly}</option>
            </select>
          </label>
          <label>
            {t.recurrenceInterval}
            <input
              type="number"
              name="interval"
              min="1"
              max="365"
              defaultValue={editing.rule?.interval ?? 1}
              required
            />
          </label>
          <label>
            {t.recurrenceTimezone}
            <select
              name="timezone"
              defaultValue={editing.rule?.timezone ?? "Asia/Ho_Chi_Minh"}
            >
              <option value="Asia/Ho_Chi_Minh">Asia/Ho_Chi_Minh</option>
              <option value="UTC">UTC</option>
            </select>
          </label>
          <label>
            {t.startAt}
            <input
              type="date"
              name="anchorDate"
              defaultValue={
                editing.rule?.anchorDate.slice(0, 10) ?? todayVietnam()
              }
              required
            />
          </label>
          <label>
            {t.recurrenceEnd}
            <input
              type="date"
              name="endDate"
              defaultValue={editing.rule?.endDate?.slice(0, 10) ?? ""}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <Button disabled={busy} type="submit">
            {t.save}
          </Button>
        </form>
      )}
    </section>
  );
}
