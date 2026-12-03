"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiDownload, apiUpload } from "@/lib/api";
import { CoreText, message } from "@/lib/core-dictionary";
import { PageResult } from "@/lib/core-types";
import { CoreDialog } from "./core-form";
import { Button } from "./ui/button";

type Attachment = {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploaderId: string;
  uploader: { name: string };
  createdAt: string;
};

export function TaskAttachments({
  base,
  userId,
  canWrite,
  canModerate,
  t,
}: {
  base: string;
  userId: string;
  canWrite: boolean;
  canModerate: boolean;
  t: CoreText;
}) {
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ name: string; url: string } | null>(
    null,
  );
  const path = `${base}/attachments`;
  const attachments = useQuery({
    queryKey: ["task-attachments", base, page],
    queryFn: () =>
      api<PageResult<Attachment>>(`${path}?page=${page}&pageSize=20`),
  });
  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);

  async function refresh() {
    await client.invalidateQueries({ queryKey: ["task-attachments", base] });
    await client.invalidateQueries({ queryKey: ["task-activity", base] });
    await client.invalidateQueries({ queryKey: ["task"] });
    await client.invalidateQueries({ queryKey: ["tasks"] });
  }

  async function upload(files: File[]) {
    if (!files.length || busy) return;
    setBusy(true);
    setError("");
    try {
      for (const file of files) {
        if (file.size > 10 * 1024 * 1024) throw new Error("File too large");
        setProgress(0);
        await apiUpload(path, file, setProgress);
      }
      await refresh();
    } catch (cause) {
      setError(message(t, cause));
    } finally {
      setBusy(false);
      setProgress(0);
    }
  }

  async function download(item: Attachment) {
    setError("");
    try {
      const blob = await apiDownload(`${path}/${item.id}`);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.fileName;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(message(t, cause));
    }
  }

  async function showPreview(item: Attachment) {
    setError("");
    try {
      const blob = await apiDownload(`${path}/${item.id}/preview`);
      if (!blob.type.startsWith("image/"))
        throw new Error("Preview unavailable");
      setPreview({ name: item.fileName, url: URL.createObjectURL(blob) });
    } catch (cause) {
      setError(message(t, cause));
    }
  }

  async function remove(item: Attachment) {
    if (!window.confirm(t.attachmentConfirmDelete) || busy) return;
    setBusy(true);
    setError("");
    try {
      await api(`${path}/${item.id}`, undefined, true, "DELETE");
      await refresh();
    } catch (cause) {
      setError(message(t, cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="task-comments" aria-labelledby="task-attachments-title">
      <div className="task-comments-heading">
        <h3 id="task-attachments-title">{t.attachments}</h3>
        <span>{attachments.data?.total ?? 0}</span>
      </div>
      {attachments.isPending ? (
        <p role="status">{t.loading}</p>
      ) : attachments.error ? (
        <p role="alert">
          {message(t, attachments.error)}{" "}
          <Button variant="outline" onClick={() => void attachments.refetch()}>
            {t.retry}
          </Button>
        </p>
      ) : attachments.data.items.length ? (
        <ol className="task-attachment-list">
          {attachments.data.items.map((item) => (
            <li key={item.id}>
              <div>
                <strong>{item.fileName}</strong>
                <small>
                  {item.uploader.name} · {(item.size / 1024).toFixed(0)} KB
                </small>
              </div>
              <div className="task-comment-actions">
                {item.mimeType.startsWith("image/") && (
                  <Button
                    variant="ghost"
                    onClick={() => void showPreview(item)}
                  >
                    {t.attachmentPreview}
                  </Button>
                )}
                <Button variant="ghost" onClick={() => void download(item)}>
                  {t.attachmentDownload}
                </Button>
                {canWrite && (canModerate || item.uploaderId === userId) && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void remove(item)}
                  >
                    {t.attachmentDelete}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="task-comment-empty">{t.attachmentEmpty}</p>
      )}
      {page > 1 && (
        <Button variant="outline" onClick={() => setPage((value) => value - 1)}>
          {t.previous}
        </Button>
      )}
      {attachments.data && attachments.data.total > page * 20 && (
        <Button variant="outline" onClick={() => setPage((value) => value + 1)}>
          {t.next}
        </Button>
      )}
      {canWrite && (
        <label className="task-attachment-upload">
          <span>{t.attachmentUpload}</span>
          <input
            type="file"
            multiple
            accept=".png,.jpg,.jpeg,.pdf,.txt,.md"
            disabled={busy}
            onChange={(event) => {
              void upload(Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = "";
            }}
          />
          <small>{t.attachmentHelp}</small>
        </label>
      )}
      {busy && (
        <p role="status">
          {t.attachmentUploading} {progress}%
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {preview && (
        <CoreDialog title={preview.name} t={t} onClose={() => setPreview(null)}>
          <img
            className="task-attachment-preview"
            src={preview.url}
            alt={preview.name}
          />
        </CoreDialog>
      )}
    </section>
  );
}
