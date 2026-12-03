"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import { PageResult } from "@/lib/core-types";
import { Button } from "./ui/button";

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
  deletedAt: string | null;
};
type Person = { id: string; name: string };

export function TaskComments({
  base,
  userId,
  canWrite,
  canModerate,
  t,
  locale,
}: {
  base: string;
  userId: string;
  canWrite: boolean;
  canModerate: boolean;
  t: CoreText;
  locale: string;
}) {
  const client = useQueryClient();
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
    <section className="task-comments" aria-labelledby="task-comments-title">
      <div className="task-comments-heading">
        <h3 id="task-comments-title">{t.comments}</h3>
        <span>{comments.data?.total ?? 0}</span>
      </div>
      {comments.isPending ? (
        <p role="status">{t.loading}</p>
      ) : comments.error ? (
        <p role="alert">
          {message(t, comments.error)}{" "}
          <Button variant="outline" onClick={() => void comments.refetch()}>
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
              <div className="task-comment-meta">
                <strong>{comment.author.name}</strong>
                <time dateTime={comment.createdAt}>
                  {new Intl.DateTimeFormat(locale, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }).format(new Date(comment.createdAt))}
                </time>
                {comment.editedAt && !comment.deletedAt && (
                  <span>· {t.commentEdited}</span>
                )}
              </div>
              <p>{comment.deletedAt ? t.commentDeleted : comment.body}</p>
              {!comment.deletedAt && canWrite && (
                <div className="task-comment-actions">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      reset();
                      setParentId(comment.id);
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
      {canWrite && (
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
          <label htmlFor="task-comment-body">{t.comments}</label>
          <textarea
            id="task-comment-body"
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
      )}
    </section>
  );
}
