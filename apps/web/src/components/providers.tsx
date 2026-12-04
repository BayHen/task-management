"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { onAuthReset } from "@/lib/api";
import { usePreferences } from "@/lib/store";
import { ApplicationFrame } from "./management-shell";
export function Providers({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    void usePreferences.persist?.rehydrate();
  }, []);
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, refetchOnWindowFocus: false },
        },
      }),
  );
  useEffect(
    () =>
      onAuthReset(() => {
        void client.cancelQueries();
        client.clear();
      }),
    [client],
  );
  const { dark, locale } = usePreferences();
  useEffect(() => {
    const preferences = usePreferences.getState();
    document.documentElement.classList.toggle("dark", preferences.dark);
    document.documentElement.lang = preferences.locale;
  }, [dark, locale]);
  return (
    <QueryClientProvider client={client}>
      <ApplicationFrame>{children}</ApplicationFrame>
    </QueryClientProvider>
  );
}
