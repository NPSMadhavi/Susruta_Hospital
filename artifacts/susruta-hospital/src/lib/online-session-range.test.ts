import test from "node:test";
import assert from "node:assert/strict";
import { formatOnlineSessionRange } from "./online-session-range";

function fmtTime(t: string): string {
  const [h, m] = t.split(":").map(Number);
  const ampm = h >= 12 ? "PM" : "AM";
  return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`;
}

test("computes dynamic full session range from first slot start to last slot end", () => {
  const slots = [
    { startTime: "10:00", endTime: "10:15" },
    { startTime: "10:15", endTime: "10:30" },
    { startTime: "15:45", endTime: "16:00" },
  ];
  assert.equal(formatOnlineSessionRange(slots, fmtTime), "10:00 AM – 4:00 PM");
});

test("supports single-slot or custom evening session ranges dynamically", () => {
  assert.equal(
    formatOnlineSessionRange([{ startTime: "18:00", endTime: "21:30" }], fmtTime),
    "6:00 PM – 9:30 PM",
  );
  assert.equal(formatOnlineSessionRange([], fmtTime), "Online Session");
});
