"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { onAuthReset } from "@/lib/api";
import { usePreferences } from "@/lib/store";
export function Providers({ children }: { children: React.ReactNode }) {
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
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.lang = locale;
  }, [dark, locale]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
