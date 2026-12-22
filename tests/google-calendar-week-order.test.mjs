import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const priorityCss = read("src/modules/alerts/alertPanelPriority.css");
const calendarCss = read("src/modules/alerts/googleCalendarAlerts.css");
const calendarPanel = read("src/modules/alerts/GoogleCalendarAlertEnhancer.tsx");

function orderFor(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`${escaped}\\s*\\{[^}]*\\s*order:\\s*(-?\\d+)\\s*!important`, "m");
  const match = priorityCss.match(regex);
  assert.ok(match, `No explicit grid order for ${selector}`);
  return Number(match[1]);
}

test("expanded week renders directly after the Google Calendar strip, before daily and overdue cards", () => {
  const strip = orderFor(".hub-alert-cards > .google-calendar-day-strip");
  const week = orderFor(".hub-alert-cards > .google-calendar-week-list");
  const daily = orderFor(".hub-alert-cards > .google-calendar-alert-card");
  assert.ok(strip < week, "Calendar strip must precede weekly list");
  assert.ok(week < daily, "Weekly list must precede daily calendar cards");
  assert.ok(daily < 0, "Calendar cards must precede standard overdue cards");
});

test("weekly expansion is full width with an accessible Exibir/Ocultar button", () => {
  assert.match(calendarCss, /\.google-calendar-week-list\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/s);
  assert.match(calendarPanel, /aria-expanded=\{weekExpanded\}/);
  assert.match(calendarPanel, /aria-controls="google-calendar-week-list"/);
  assert.match(calendarPanel, /weekExpanded\s*&&\s*upcomingWeekEvents\.length\s*>\s*0/);
  assert.match(calendarPanel, /id="google-calendar-week-list"/);
});
