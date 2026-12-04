"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";
import { api, onAuthReset } from "@/lib/api";
import { foldSearch, searchText } from "@/lib/search";
import { Button } from "./ui/button";

type Hit = {
  id: string;
  kind: "projects" | "tasks" | "subtasks" | "members" | "labels";
  label: string;
  detail: string | null;
  href: string;
  rank: number;
};
function Highlight({ text, query }: { text: string; query: string }) {
  const value = text.normalize("NFC"),
    term = foldSearch(query);
  const start = foldSearch(value).indexOf(term);
  return start < 0 ? (
    <>{value}</>
  ) : (
    <>
      {value.slice(0, start)}
      <mark>{value.slice(start, start + term.length)}</mark>
      {value.slice(start + term.length)}
    </>
  );
}

export function GlobalSearch({
  wid,
  locale,
}: {
  wid: string;
  locale: "vi" | "en";
}) {
  const t = searchText[locale];
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    }
    window.addEventListener("keydown", key);
    const clear = onAuthReset(() => setOpen(false));
    return () => {
      window.removeEventListener("keydown", key);
      clear();
    };
  }, []);
  return (
    <>
      <Button
        className="global-search-trigger"
        type="button"
        variant="ghost"
        aria-label={t.title}
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => setOpen(true)}
      >
        <Search size={18} />
        <span>{t.title}</span>
        <kbd>Ctrl K</kbd>
      </Button>
      {open && (
        <SearchDialog
          key={wid}
          wid={wid}
          locale={locale}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function SearchDialog({
  wid,
  locale,
  onClose,
}: {
  wid: string;
  locale: "vi" | "en";
  onClose: () => void;
}) {
  const t = searchText[locale],
    router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLButtonElement[]>([]);
  const [query, setQuery] = useState(""),
    [debounced, setDebounced] = useState("");
  const report = useQuery({
    queryKey: ["global-search", wid, debounced],
    queryFn: () =>
      api<Hit[]>(
        `/workspaces/${wid}/search?${new URLSearchParams({ q: debounced })}`,
      ),
    enabled: debounced.length >= 2,
  });
  useEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement;
    node?.showModal();
    input.current?.focus();
    return () => {
      if (node?.open) node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);
  const hits =
    !report.error &&
    !report.isFetching &&
    query.trim() === debounced &&
    debounced.length >= 2
      ? (report.data ?? [])
      : [];
  const ordered = (
    ["projects", "tasks", "subtasks", "members", "labels"] as const
  ).flatMap((kind) => hits.filter((hit) => hit.kind === kind));
  return (
    <dialog
      ref={dialog}
      className="global-search-dialog"
      aria-label={t.title}
      onCancel={onClose}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const current = results.current.findIndex(
          (button) => button === document.activeElement,
        );
        const next =
          event.key === "ArrowDown"
            ? current + 1
            : current < 0
              ? ordered.length - 1
              : current - 1;
        if (next < 0 || next >= ordered.length) input.current?.focus();
        else results.current[next]?.focus();
      }}
    >
      <div className="dialog-header">
        <Search size={18} />
        <input
          ref={input}
          aria-label={t.title}
          placeholder={t.placeholder}
          value={query}
          maxLength={120}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t.close}
          onClick={onClose}
        >
          <X size={18} />
        </Button>
      </div>
      <p className="analytics-note">{t.hint}</p>
      {query.trim().length >= 2 &&
      (query.trim() !== debounced || report.isFetching) ? (
        <p role="status">{t.loading}</p>
      ) : report.error && debounced.length >= 2 ? (
        <div role="alert">
          <p>{t.error}</p>
          <Button onClick={() => void report.refetch()}>{t.retry}</Button>
        </div>
      ) : query.trim().length >= 2 && !hits.length ? (
        <p role="status">{t.empty}</p>
      ) : null}
      {(["projects", "tasks", "subtasks", "members", "labels"] as const).map(
        (kind) => {
          const group = ordered.filter((hit) => hit.kind === kind);
          return group.length ? (
            <section key={kind} aria-label={t[kind]}>
              <h3>{t[kind]}</h3>
              {group.map((hit) => (
                <button
                  className="command-result"
                  type="button"
                  key={`${kind}:${hit.id}`}
                  ref={(element) => {
                    if (element)
                      results.current[ordered.indexOf(hit)] = element;
                  }}
                  onClick={() => {
                    onClose();
                    router.push(hit.href);
                  }}
                >
                  <span>
                    <Highlight text={hit.label} query={debounced} />
                    {hit.detail && <small>{hit.detail}</small>}
                  </span>
                </button>
              ))}
            </section>
          ) : null;
        },
      )}
    </dialog>
  );
}
