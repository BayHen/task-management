import { expect, it, vi, afterEach } from "vitest";
import { timelinePosition } from "./timeline";
afterEach(() => vi.unstubAllEnvs());
it.each(["Asia/Ho_Chi_Minh", "America/New_York"])(
  "positions Vietnam days independently of browser timezone %s",
  (zone) => {
    vi.stubEnv("TZ", zone);
    expect(timelinePosition("2030-01-01T17:00:00Z", "2030-01-01", 10)).toBe(10);
    expect(timelinePosition("2029-12-01T17:00:00Z", "2030-01-01", 10)).toBe(0);
    expect(timelinePosition("2030-02-01T17:00:00Z", "2030-01-01", 10)).toBe(
      100,
    );
  },
);
