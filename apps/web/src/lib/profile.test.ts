import { expect, it } from "vitest";
import {
  AccountPreferences,
  formatProfileDate,
  profileText,
  recentWorkGroup,
} from "./profile";
const preferences: AccountPreferences = {
  locale: "en",
  timezone: "Asia/Ho_Chi_Minh",
  theme: "system",
  dateFormat: "DD/MM/YYYY",
  timeFormat: "24",
  firstDayOfWeek: "monday",
};
it("keeps profile language keys in parity", () =>
  expect(Object.keys(profileText.vi).sort()).toEqual(
    Object.keys(profileText.en).sort(),
  ));
it("formats local dates and account date preferences across UTC midnight", () => {
  expect(formatProfileDate("2026-12-04T18:00:00Z", preferences)).toBe(
    "05/12/2026",
  );
  expect(
    formatProfileDate("2026-12-04T18:00:00Z", {
      ...preferences,
      dateFormat: "YYYY-MM-DD",
    }),
  ).toBe("2026-12-05");
  expect(
    formatProfileDate("2026-12-04T18:00:00Z", {
      ...preferences,
      dateFormat: "MM/DD/YYYY",
    }),
  ).toBe("12/05/2026");
});
it("groups local days and respects the first day of week", () => {
  const now = new Date("2026-12-06T06:00:00Z");
  expect(recentWorkGroup("2026-12-05T18:00:00Z", preferences, now)).toBe(
    "today",
  );
  expect(recentWorkGroup("2026-12-05T06:00:00Z", preferences, now)).toBe(
    "yesterday",
  );
  expect(recentWorkGroup("2026-12-03T06:00:00Z", preferences, now)).toBe(
    "week",
  );
  expect(
    recentWorkGroup(
      "2026-12-03T06:00:00Z",
      { ...preferences, firstDayOfWeek: "sunday" },
      now,
    ),
  ).toBe("earlier");
});
