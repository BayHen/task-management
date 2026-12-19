"use client";
import { useCanonicalPath, useHref } from "@/lib/route-path";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { z } from "zod";
import { createPortal } from "react-dom";
import { Clock, Folder, ListTodo, Search } from "lucide-react";
import { api, onAuthReset } from "@/lib/api";
import { Project } from "@/lib/core-types";
import { usePreferences } from "@/lib/store";
import { enterpriseText } from "@/lib/enterprise-text";
import { coreDictionary } from "@/lib/core-dictionary";
import { CoreDialog } from "./core-form";

const visitSchema = z.object({
  owner: z.string().max(100),
  href: z
    .string()
    .regex(
      /^\/workspaces\/[0-9a-f-]{36}\/projects\/[0-9a-f-]{36}(?:\/tasks\/[0-9a-f-]{36})?$/i,
    ),
  name: z.string().max(500),
  task: z.boolean(),
  at: z.number().int().min(0).max(8640000000000000),
});
type Visit = z.infer<typeof visitSchema>;
const useRecent = create<{
  items: Visit[];
  visit: (item: Visit) => void;
  clear: () => void;
}>()(
  persist(
    (set) => ({
      items: [],
      visit: (item) =>
        set(({ items }) => ({
          items: [
            item,
            ...items.filter(
              (old) => old.href !== item.href || old.owner !== item.owner,
            ),
          ].slice(0, 40),
        })),
      clear: () => set({ items: [] }),
    }),
    {
      name: "taskflow-recent",
      storage: createJSONStorage(() => sessionStorage),
      skipHydration: true,
      partialize: ({ items }) => ({ items }),
      merge: (saved, current) => {
        const parsed = z
          .object({ items: z.array(visitSchema).max(40) })
          .safeParse(saved);
        return parsed.success
          ? { ...current, items: parsed.data.items }
          : current;
      },
    },
  ),
);

export function forgetRecentProject(wid: string, pid: string) {
  const root = `/workspaces/${wid}/projects/${pid}`;
  useRecent.setState(({ items }) => ({
    items: items.filter(
      (item) => item.href !== root && !item.href.startsWith(`${root}/`),
    ),
  }));
}

export function useRememberRecent(
  wid: string,
  userId: string,
  href: string,
  name: string | undefined,
  task = false,
) {
  const visit = useRecent((state) => state.visit);
  useEffect(() => {
    if (name) {
      visit({ owner: `${userId}:${wid}`, href, name, task, at: Date.now() });
      const match = href.match(
        /\/projects\/([0-9a-f-]{36})(?:\/tasks\/([0-9a-f-]{36}))?$/i,
      );
      if (match)
        void api(`/workspaces/${wid}/profile-work/viewed`, {
          projectId: match[1],
          resourceId: task ? match[2] : match[1],
          kind: task ? "task" : "project",
        }).catch(() => {
          /* Viewing remains usable if history is temporarily unavailable. */
        });
    }
  }, [name, userId, wid, href, task, visit]);
}

export function RecentItems({ wid, userId }: { wid: string; userId: string }) {
  useEffect(() => {
    void useRecent.persist?.rehydrate();
  }, []);
  const pathname = useCanonicalPath();
  const toHref = useHref();
  const { locale } = usePreferences();
  const t = coreDictionary[locale];
  const ui = enterpriseText[locale];
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [search, setSearch] = useState("");
  const { items, clear } = useRecent();
  const owner = `${userId}:${wid}`;
  const match = pathname.match(
    /\/projects\/([0-9a-f-]{36})(?:\/tasks\/([0-9a-f-]{36}))?/i,
  );
  const pid = match?.[1];
  const tid = match?.[2];
  const project = useQuery({
    queryKey: ["project", wid, pid],
    queryFn: () => api<Project>(`/workspaces/${wid}/projects/${pid}`),
    enabled: !!pid && !tid,
    staleTime: 60000,
  });
  useRememberRecent(
    wid,
    userId,
    `/workspaces/${wid}/projects/${pid}`,
    pid && !tid ? project.data?.name : undefined,
  );
  useEffect(() => onAuthReset(() => clear()), [clear]);
  const filtered = items.filter(
    (item) =>
      item.owner === owner &&
      item.name
        .toLocaleLowerCase(locale)
        .includes(search.toLocaleLowerCase(locale)),
  );
  const day = (at: number) =>
    new Date(at).toLocaleDateString("en-CA", { timeZone: "Asia/Ho_Chi_Minh" });
  const today = day(now);
  return (
    <>
      <button
        type="button"
        title={ui.recent}
        onClick={() => {
          setNow(Date.now());
          setOpen(true);
        }}
      >
        <Clock size={18} />
        <span className="nav-label">{ui.recent}</span>
      </button>
      {open &&
        createPortal(
          <CoreDialog title={ui.recent} t={t} onClose={() => setOpen(false)}>
            <div className="recent-panel">
              <label className="recent-search">
                <Search size={16} aria-hidden />
                <input
                  aria-label={ui.searchRecent}
                  placeholder={ui.searchRecent}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              <div className="recent-list">
                {!filtered.length && <p>{search ? t.empty : ui.recentEmpty}</p>}
                {[true, false].map((isToday) => {
                  const group = filtered.filter(
                    (item) => (day(item.at) === today) === isToday,
                  );
                  return (
                    !!group.length && (
                      <section key={String(isToday)}>
                        <h3>{isToday ? ui.today : ui.earlier}</h3>
                        <ul>
                          {group.map((item) => (
                            <li key={item.href}>
                              <Link
                                href={toHref(item.href)}
                                onClick={() => setOpen(false)}
                              >
                                {item.task ? (
                                  <ListTodo size={18} />
                                ) : (
                                  <Folder size={18} />
                                )}
                                <span>
                                  <strong title={item.name}>{item.name}</strong>
                                  <time
                                    dateTime={new Date(item.at).toISOString()}
                                  >
                                    {new Date(item.at).toLocaleString(
                                      locale === "vi" ? "vi-VN" : "en-US",
                                    )}
                                  </time>
                                </span>
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )
                  );
                })}
              </div>
            </div>
          </CoreDialog>,
          document.body,
        )}
    </>
  );
}
