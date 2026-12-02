import { dateInput } from "./core-types";
const dayMs = 86400000;
export function timelinePosition(value: string, start: string, days: number) {
  const date = new Date(dateInput(value) + "T00:00:00Z").getTime();
  return Math.max(
    0,
    Math.min(
      100,
      ((date - Date.parse(start + "T00:00:00Z")) / dayMs / days) * 100,
    ),
  );
}
