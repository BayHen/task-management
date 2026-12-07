"use client";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, apiUpload } from "@/lib/api";
import { profileText } from "@/lib/profile";
import { usePreferences } from "@/lib/store";
import { coreDictionary, message } from "@/lib/core-dictionary";
import { Button } from "./ui/button";
import { Avatar } from "./ui/patterns";

export function AvatarEditor({
  userId,
  name,
}: {
  userId: string;
  name: string;
}) {
  const { locale } = usePreferences();
  const p = profileText[locale];
  const t = coreDictionary[locale];
  const client = useQueryClient();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [x, setX] = useState(0);
  const [y, setY] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  useEffect(() => {
    if (!image || !canvas.current) return;
    const node = canvas.current;
    const context = node.getContext("2d");
    if (!context) return;
    const size = Math.min(image.width, image.height) / zoom;
    const left = ((image.width - size) * (x + 1)) / 2;
    const top = ((image.height - size) * (y + 1)) / 2;
    context.clearRect(0, 0, 512, 512);
    context.drawImage(image, left, top, size, size, 0, 0, 512, 512);
    setPreview(node.toDataURL("image/webp", 0.9));
  }, [image, zoom, x, y]);
  async function choose(file?: File) {
    if (!file || busy) return;
    setError("");
    if (
      file.size > 5 * 1024 * 1024 ||
      !["image/jpeg", "image/png", "image/webp"].includes(file.type)
    ) {
      setError(p.imageError);
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const next = new Image();
      next.src = url;
      await next.decode();
      if (
        next.width * next.height > 16000000 ||
        next.width > 8192 ||
        next.height > 8192
      )
        throw new Error();
      setImage(next);
      setZoom(1);
      setX(0);
      setY(0);
    } catch {
      setError(p.imageError);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["avatar"] }),
      client.invalidateQueries({ queryKey: ["profile"] }),
    ]);
  }
  async function save(remove = false) {
    setBusy(true);
    setError("");
    setProgress(0);
    try {
      if (remove) await api("/profile/avatar", undefined, true, "DELETE");
      else {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.current?.toBlob(resolve, "image/webp", 0.9),
        );
        if (!blob) throw new Error();
        await apiUpload(
          "/profile/avatar",
          new File([blob], "avatar.webp", { type: "image/webp" }),
          setProgress,
        );
      }
      setImage(null);
      setPreview("");
      await refresh();
    } catch (cause) {
      setError(message(t, cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="profile-photo-editor" aria-label={p.avatar}>
      <Avatar name={name} userId={userId} own />
      <label
        className="profile-drop"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void choose(e.dataTransfer.files[0]);
        }}
      >
        {p.upload}
        <input
          aria-label={p.upload}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          disabled={busy}
          onChange={(e) => {
            void choose(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </label>
      {image && (
        <div className="profile-crop">
          <canvas ref={canvas} width={512} height={512} aria-label={p.avatar} />
          {preview && (
            <img
              src={preview}
              alt={p.avatar}
              className="profile-circle-preview"
            />
          )}
          <label>
            {p.zoom}
            <input
              aria-label={p.zoom}
              type="range"
              min="1"
              max="4"
              step="0.01"
              value={zoom}
              disabled={busy}
              onChange={(e) => setZoom(Number(e.target.value))}
            />
          </label>
          <label>
            {p.horizontal}
            <input
              aria-label={p.horizontal}
              type="range"
              min="-1"
              max="1"
              step="0.01"
              value={x}
              disabled={busy}
              onChange={(e) => setX(Number(e.target.value))}
            />
          </label>
          <label>
            {p.vertical}
            <input
              aria-label={p.vertical}
              type="range"
              min="-1"
              max="1"
              step="0.01"
              value={y}
              disabled={busy}
              onChange={(e) => setY(Number(e.target.value))}
            />
          </label>
          <Button disabled={busy} onClick={() => void save()}>
            {t.save}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setImage(null);
              setPreview("");
            }}
          >
            {t.cancel}
          </Button>
        </div>
      )}
      <Button variant="outline" disabled={busy} onClick={() => void save(true)}>
        {p.remove}
      </Button>
      {busy && <progress value={progress} max={100} aria-label={t.loading} />}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
