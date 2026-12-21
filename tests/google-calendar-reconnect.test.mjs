import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const load = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ui = load("src/modules/alerts/GoogleCalendarAlertEnhancer.tsx");
const api = load("api/google-calendar.ts");
const css = load("src/modules/alerts/googleCalendarAlerts.css");

test("Google OAuth invalid_grant is surfaced as reconnect_required, never as an empty calendar", () => {
  assert.match(api, /data\.error === "invalid_grant"/);
  assert.match(api, /"google_reconnect_required"/);
  assert.match(ui, /error instanceof GoogleCalendarApiError && error\.code === "google_reconnect_required"/);
  assert.match(ui, /setReconnectRequired\(true\)/);
  assert.match(ui, /setEvents\(\[\]\)/);
  assert.match(ui, /setWeekEvents\(\[\]\)/);
  assert.match(ui, /Autorização expirada\. Reconecte a Agenda para ver os compromissos/);
});

test("reconnect uses existing OAuth authorization without changing or deleting credentials", () => {
  assert.match(ui, /"Reconectar Agenda"/);
  assert.match(ui, /onClick=\{\(\) => \{ void beginAuthorization\(\); \}\}/);
  assert.match(ui, /startGoogleCalendarAuthorization\(\)/);
  assert.match(api, /if \(action === "authorize"\)/);
  assert.match(api, /await storeOAuthState\(token, user\.id, state\)/);
  const authorize = api.split('if (action === "authorize")')[1]?.split('if (action === "callback")')[0] ?? "";
  assert.ok(!authorize.includes("disconnect_google_calendar"));
  assert.ok(!authorize.includes("save_google_calendar_oauth_config"));
});

test("expired state is not misrepresented as a valid connection", () => {
  assert.match(ui, /status\.connected && !reconnectRequired \? "is-connected"/);
  assert.match(ui, /reconnectRequired \? "Autorização expirada" : "✓ Agenda conectada"/);
  assert.match(css, /\.google-calendar-connected-box\.is-expired/);
  assert.match(ui, /setReconnectRequired\(false\)/);
});

test("weekly OAuth failure is handled as expired even when the daily query succeeds", () => {
  assert.match(ui, /weekResult\.status === "rejected"/);
  assert.match(ui, /weekResult\.reason\.code === "google_reconnect_required"/);
  assert.match(ui, /throw weekResult\.reason/);
});
