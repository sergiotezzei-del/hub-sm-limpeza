import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const frontend = read("src/modules/alerts/GoogleCalendarAlertEnhancer.tsx");
const backend = read("api/google-calendar.ts");
const service = read("src/modules/alerts/googleCalendarService.ts");

function extract(path, names) {
  const file = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = new Map();
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) {
      found.set(node.name.text, node.getText(file));
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.equal(found.size, names.length, "Missing expected function");
  return names.map((name) => found.get(name)).join("\n\n");
}

function compile(source, context) {
  const exports = {};
  const js = ts.transpileModule(`${source}\nexports.underTest = ${context.exportName};`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(js, { URL, exports, ...context });
  return exports.underTest;
}

function remainingWeek(nowIso) {
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [nowIso])); }
    static now() { return new Date(nowIso).getTime(); }
  }
  const fn = compile(extract("src/modules/alerts/GoogleCalendarAlertEnhancer.tsx", ["getRemainingWeekRange"]), {
    exportName: "getRemainingWeekRange",
    Date: FixedDate,
  });
  return fn();
}

test("week selection begins tomorrow, ends Sunday and never fetches an extra week", () => {
  const monday = remainingWeek("2026-12-21T12:00:00-03:00");
  assert.equal(monday.start, "2026-12-22");
  assert.equal(monday.end, "2026-12-27");
  const saturday = remainingWeek("2026-12-26T12:00:00-03:00");
  assert.equal(saturday.start, "2026-12-27");
  assert.equal(saturday.end, "2026-12-27");
  assert.equal(remainingWeek("2026-12-27T12:00:00-03:00"), null);
});

test("Google API keeps today's single-day behavior and supports a multi-day range", async () => {
  const queried = [];
  const fn = compile(extract("api/google-calendar.ts", ["addDaysIso", "getEvents"]), {
    exportName: "getEvents",
    SAO_PAULO_OFFSET: "-03:00",
    TIME_ZONE: "America/Sao_Paulo",
    getCredentials: async () => ({ calendar_id: "primary" }),
    refreshGoogleAccessToken: async () => "synthetic-access-token",
    fetch: async (url, init) => {
      queried.push({ url: new URL(url), init });
      return { ok: true, json: async () => ({ items: [] }) };
    },
  });
  await fn("synthetic-session", "2026-12-22", "2026-12-27");
  assert.equal(queried[0].url.searchParams.get("timeMin"), "2026-12-22T00:00:00-03:00");
  assert.equal(queried[0].url.searchParams.get("timeMax"), "2026-12-28T00:00:00-03:00");
  await fn("synthetic-session", "2026-12-21");
  assert.equal(queried[1].url.searchParams.get("timeMax"), "2026-12-22T00:00:00-03:00");
  assert.ok(queried.every((r) => r.init.headers.Authorization === "Bearer synthetic-access-token"));
  assert.match(backend, /days < 0 \|\| days > 6/);
});

test("weekly message and expandable list are conditional on real events", () => {
  assert.match(frontend, /upcomingWeekEvents\.length > 0/);
  assert.match(frontend, /Você tem mais compromissos durante a semana/);
  assert.match(frontend, /aria-expanded=\{weekExpanded\}/);
  assert.match(frontend, /\{weekExpanded \? "Ocultar" : "Exibir"\}/);
  assert.match(frontend, /getRemainingWeekRange\(\)/);
  assert.match(frontend, /Promise\.allSettled/);
});

test("weekly data is fetched read-only through the existing admin-protected endpoint", () => {
  assert.match(service, /export async function loadGoogleCalendarRange/);
  assert.match(service, /action=events&date=/);
  assert.match(service, /&endDate=/);
  assert.match(service, /method: "POST"/); // Other connection actions exist, but the range call has no mutation.
  const method = service.match(/export async function loadGoogleCalendarRange[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(!method.includes('method: "POST"'));
  assert.match(backend, /verifyAdmin\(token\)/);
});
