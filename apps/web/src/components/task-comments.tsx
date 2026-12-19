"use client";
import { useHref } from "@/lib/route-path";

import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import { PageResult } from "@/lib/core-types";
import { Button } from "./ui/button";
import { Avatar } from "./ui/patterns";
import { TaskActivity } from "./task-activity";
import Link from "next/link";

type Comment = {
  id: string;
  authorId: string;
  author: { id: string; name: string };
  parentId: string | null;
  body: string;
  mentions: string[];
  mentionPeople: Person[];
  createdAt: string;
  editedAt: string | null;
};
type Person = { id: string; name: string };

export function TaskComments({
  base,
  userId,
  canWrite,
  canModerate,
  deleted = false,
  t,
  locale,
}: {
  base: string;
  userId: string;
  canWrite: boolean;
  canModerate: boolean;
  /** The API hides comments of a deleted task (404); only its history is shown. */
  deleted?: boolean;
  t: CoreText;
  locale: string;
}) {
  const client = useQueryClient();
  const toHref = useHref();
  const input = useRef<HTMLTextAreaElement>(null);
  const [selected, setView] = useState<"all" | "comments" | "history">(
    "comments",
  );
  const view = deleted ? "history" : selected;
  const tabs = (
    [
      ["all", t.all],
      ["comments", t.comments],
      ["history", t.activityHistory],
    ] as const
  ).filter(([key]) => !deleted || key === "history");
  const [page, setPage] = useState(1);
  const [body, setBody] = useState("");
  const [parentId, setParentId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [mentions, setMentions] = useState<Person[]>([]);
  const [search, setSearch] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `${base}/comments`;
  const comments = useQuery({
    queryKey: ["task-comments", base, page],
    queryFn: () => api<PageResult<Comment>>(`${path}?page=${page}&pageSize=20`),
    enabled: view !== "history",
  });
  const people = useQuery({
    queryKey: ["comment-mentions", base, search],
    queryFn: () =>
      api<Person[]>(
        `${path}/mentionable?search=${encodeURIComponent(search ?? "")}`,
      ),
    enabled: canWrite && search !== null,
  });

  function reset() {
    setBody("");
    setParentId(null);
    setEditingId(null);
    setMentions([]);
    setSearch(null);
  }

  function change(value: string) {
    setBody(value);
    setMentions((current) =>
      current.filter((person) => value.includes(`@${person.name}`)),
    );
    setSearch(value.match(/@([^@\s]{0,80})$/u)?.[1] ?? null);
  }

  async function save() {
    if (!body.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await api(
        editingId ? `${path}/${editingId}` : path,
        {
          body: body.trim(),
          mentions: mentions.map((person) => person.id),
          ...(editingId ? {} : { parentId }),
        },
        true,
        editingId ? "PATCH" : undefined,
      );
      reset();
      await client.invalidateQueries({ queryKey: ["task-comments", base] });
      await client.invalidateQueries({ queryKey: ["task-activity", base] });
      await client.invalidateQueries({ queryKey: ["task"] });
      await client.invalidateQueries({ queryKey: ["tasks"] });
    } catch (cause) {
      setError(message(t, cause));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!window.confirm(t.commentConfirmDelete) || busy) return;
    setBusy(true);
    setError("");
    try {
      await api(`${path}/${id}`, undefined, true, "DELETE");
      if (editingId === id || parentId === id) reset();
      if (page > 1 && comments.data?.items.length === 1) setPage(page - 1);
      await client.invalidateQueries({ queryKey: ["task-comments", base] });
      await client.invalidateQueries({ queryKey: ["task-activity", base] });
      await client.invalidateQueries({ queryKey: ["task"] });
      await client.invalidateQueries({ queryKey: ["tasks"] });
    } catch (cause) {
      setError(message(t, cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="task-discussion"
      aria-labelledby="task-discussion-title"
    >
      <h3 id="task-discussion-title">{t.discussionActivity}</h3>
      <div
        className="task-activity-tabs"
        role="tablist"
        aria-label={t.discussionActivity}
        onKeyDown={(event) => {
          const current = tabs.findIndex(([key]) => key === view);
          const next =
            event.key === "ArrowRight"
              ? (current + 1) % tabs.length
              : event.key === "ArrowLeft"
                ? (current + tabs.length - 1) % tabs.length
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? tabs.length - 1
                    : null;
          if (next === null) return;
          event.preventDefault();
          setView(tabs[next]![0]);
          const buttons =
            event.currentTarget.querySelectorAll<HTMLButtonElement>(
              '[role="tab"]',
            );
          buttons[next]?.focus();
        }}
      >
        {tabs.map(([key, title]) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`task-discussion-tab-${key}`}
            aria-selected={view === key}
            aria-controls="task-discussion-panel"
            tabIndex={view === key ? 0 : -1}
            onClick={() => setView(key)}
          >
            {title}
          </button>
        ))}
      </div>
      <div
        id="task-discussion-panel"
        role="tabpanel"
        aria-labelledby={`task-discussion-tab-${view}`}
      >
        <div hidden={view === "history"}>
          <section
            className="task-comments"
            aria-labelledby="task-comments-title"
          >
            <div className="task-comments-heading sr-only">
              <h3 id="task-comments-title">{t.comments}</h3>
              <span>{comments.data?.total ?? 0}</span>
            </div>
            {canWrite && (
              <div className="task-comment-compose-row">
                <Avatar name={t.you} />
                <form
                  className="task-comment-compose"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                  }}
                >
                  {(parentId || editingId) && (
                    <div className="task-comment-context">
                      <span>{editingId ? t.edit : t.commentReply}</span>
                      <Button type="button" variant="ghost" onClick={reset}>
                        {t.commentCancel}
                      </Button>
                    </div>
                  )}
                  <label className="sr-only" htmlFor="task-comment-body">
                    {t.comments}
                  </label>
                  <textarea
                    ref={input}
                    id="task-comment-body"
                    disabled={busy}
                    value={body}
                    maxLength={4000}
                    placeholder={t.commentPlaceholder}
                    onChange={(event) => change(event.target.value)}
                  />
                  {search !== null && (
                    <div
                      className="task-comment-suggestions"
                      aria-label={t.commentMention}
                    >
                      {people.isPending ? (
                        <p role="status">{t.loading}</p>
                      ) : people.error ? (
                        <p role="alert">{message(t, people.error)}</p>
                      ) : (
                        people.data?.map((person) => (
                          <Button
                            key={person.id}
                            type="button"
                            variant="ghost"
                            onClick={() => {
                              setBody((current) =>
                                current.replace(
                                  /@([^@\s]{0,80})$/u,
                                  `@${person.name} `,
                                ),
                              );
                              setMentions((current) =>
                                current.some((entry) => entry.id === person.id)
                                  ? current
                                  : [...current, person],
                              );
                              setSearch(null);
                            }}
                          >
                            @{person.name}
                          </Button>
                        ))
                      )}
                    </div>
                  )}
                  {error && <p role="alert">{error}</p>}
                  <Button disabled={busy || !body.trim()}>
                    {editingId ? t.save : t.commentPost}
                  </Button>
                </form>
              </div>
            )}
            {comments.isPending ? (
              <p role="status">{t.loading}</p>
            ) : comments.error ? (
              <p role="alert">
                {message(t, comments.error)}{" "}
                <Button
                  variant="outline"
                  onClick={() => void comments.refetch()}
                >
                  {t.retry}
                </Button>
              </p>
            ) : comments.data.items.length ? (
              <ol className="task-comments-list">
                {comments.data.items.map((comment) => (
                  <li
                    key={comment.id}
                    className={comment.parentId ? "task-comment-reply" : ""}
                  >
                    <Link
                      href={toHref(
                        `/workspaces/${base.split("/")[2]}/members/${comment.author.id}`,
                      )}
                    >
                      <Avatar
                        name={comment.author.name}
                        userId={comment.author.id}
                        workspaceId={base.split("/")[2]}
                      />
                    </Link>
                    <div className="task-comment-content">
                      <div className="task-comment-meta">
                        <Link
                          href={toHref(
                            `/workspaces/${base.split("/")[2]}/members/${comment.author.id}`,
                          )}
                        >
                          <strong>{comment.author.name}</strong>
                        </Link>
                        <time dateTime={comment.createdAt}>
                          {new Intl.DateTimeFormat(locale, {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }).format(new Date(comment.createdAt))}
                        </time>
                        {comment.editedAt && <span>· {t.commentEdited}</span>}
                      </div>
                      <p>{comment.body}</p>
                      {canWrite && (
                        <div className="task-comment-actions">
                          <Button
                            variant="ghost"
                            onClick={() => {
                              reset();
                              setParentId(comment.id);
                              input.current?.focus();
                            }}
                          >
                            {t.commentReply}
                          </Button>
                          {comment.authorId === userId && (
                            <Button
                              variant="ghost"
                              onClick={() => {
                                reset();
                                setEditingId(comment.id);
                                setBody(comment.body);
                                setMentions(comment.mentionPeople);
                                input.current?.focus();
                              }}
                            >
                              {t.edit}
                            </Button>
                          )}
                          {(comment.authorId === userId || canModerate) && (
                            <Button
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void remove(comment.id)}
                            >
                              {t.commentDelete}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="task-comment-empty">{t.commentEmpty}</p>
            )}
            {comments.data && page > 1 && (
              <Button
                variant="outline"
                onClick={() => setPage((current) => current - 1)}
              >
                {t.previous}
              </Button>
            )}
            {comments.data && comments.data.total > page * 20 && (
              <Button
                variant="outline"
                onClick={() => setPage((current) => current + 1)}
              >
                {t.commentMore}
              </Button>
            )}
          </section>
        </div>
        {view !== "comments" && (
          <TaskActivity base={base} locale={locale} t={t} />
        )}
      </div>
    </section>
  );
}
