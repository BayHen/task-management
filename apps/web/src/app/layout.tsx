import type { Metadata } from "next";
import Script from "next/script";
import "@fontsource-variable/manrope";
import "./globals.css";
import "./enterprise.css";
import "./profile.css";
import { Providers } from "@/components/providers";
export const metadata: Metadata = {
  title: "TaskFlow | Your work, in focus",
  description: "A focused workspace for projects, people, and priorities.",
  // Bump `v` when the icon changes so browsers drop their cached favicon.
  icons: {
    icon: [
      { url: "/favicon.ico?v=1", sizes: "16x16 32x32 48x48" },
      { url: "/favicon.svg?v=1", type: "image/svg+xml" },
      { url: "/favicon-32x32.png?v=1", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png?v=1", sizes: "16x16", type: "image/png" },
    ],
    apple: { url: "/apple-touch-icon.png?v=1", sizes: "180x180" },
  },
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="vi" suppressHydrationWarning>
      <head>
        <Script
          id="taskflow-theme"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{
            __html: `try{const p=JSON.parse(localStorage.getItem("taskflow-preferences")||"null")?.state;document.documentElement.classList.toggle("dark",p?.dark===true);if(p?.locale==="vi"||p?.locale==="en")document.documentElement.lang=p.locale}catch{}`,
          }}
        />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
