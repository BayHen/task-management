"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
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
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `${base}/recurrence`;
  const query = useQuery({
    queryKey: ["task-recurrence", base],
    queryFn: () => api<{ item: Recurrence | null }>(path),
  });
  const recurrence = query.data?.item;
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api(
        path,
        {
          unit: String(form.get("unit")),
          interval: Number(form.get("interval")),
          timezone: String(form.get("timezone")),
          anchorDate: String(form.get("anchorDate")),
          endDate: form.get("endDate") ? String(form.get("endDate")) : null,
        },
        true,
        "PUT",
      );
      await client.invalidateQueries({ queryKey: ["task-recurrence", base] });
      await client.invalidateQueries({ queryKey: ["task-activity", base] });
      setEditing(false);
    } catch (cause) {
      setError(message(t, cause));
    } finally {
      setBusy(false);
    }
  }
  async function toggle() {
    setBusy(true);
    setError("");
    try {
      await api(`${path}/${recurrence?.pausedAt ? "resume" : "pause"}`, {});
      await client.invalidateQueries({ queryKey: ["task-recurrence", base] });
      await client.invalidateQueries({ queryKey: ["task-activity", base] });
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
          <Button variant="ghost" onClick={() => setEditing(!editing)}>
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
        <form
          className="core-form"
          onSubmit={(event) => void save(event)}
          key={recurrence?.nextOccurrence ?? "new"}
        >
          <label>
            {t.recurrenceUnit}
            <select name="unit" defaultValue={recurrence?.unit ?? "DAILY"}>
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
              defaultValue={recurrence?.interval ?? 1}
              required
            />
          </label>
          <label>
            {t.recurrenceTimezone}
            <select
              name="timezone"
              defaultValue={recurrence?.timezone ?? "Asia/Ho_Chi_Minh"}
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
                recurrence?.anchorDate.slice(0, 10) ?? todayVietnam()
              }
              required
            />
          </label>
          <label>
            {t.recurrenceEnd}
            <input
              type="date"
              name="endDate"
              defaultValue={recurrence?.endDate?.slice(0, 10) ?? ""}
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
