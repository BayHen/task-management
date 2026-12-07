import { create } from "zustand";
import { persist } from "zustand/middleware";
export type Locale = "vi" | "en";
type Preferences = {
  locale: Locale;
  dark: boolean;
  theme: "light" | "dark" | "system";
  collapsed: boolean;
  workspaceId: string;
  setWorkspaceId: (workspaceId: string) => void;
  setLocale: (locale: Locale) => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
};
export const usePreferences = create<Preferences>()(
  persist(
    (set) => ({
      locale: "vi",
      dark: false,
      theme: "light",
      collapsed: false,
      workspaceId: "",
      setWorkspaceId: (workspaceId) => set({ workspaceId }),
      setLocale: (locale) => set({ locale }),
      toggleTheme: () =>
        set((s) => ({ dark: !s.dark, theme: s.dark ? "light" : "dark" })),
      toggleSidebar: () => set((s) => ({ collapsed: !s.collapsed })),
    }),
    { name: "taskflow-preferences", skipHydration: true },
  ),
);
