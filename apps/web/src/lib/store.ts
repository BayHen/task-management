import { create } from "zustand";
export type Locale = "vi" | "en";
type Preferences = {
  locale: Locale;
  dark: boolean;
  collapsed: boolean;
  setLocale: (locale: Locale) => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
};
export const usePreferences = create<Preferences>((set) => ({
  locale: "vi",
  dark: false,
  collapsed: false,
  setLocale: (locale) => set({ locale }),
  toggleTheme: () => set((s) => ({ dark: !s.dark })),
  toggleSidebar: () => set((s) => ({ collapsed: !s.collapsed })),
}));
