import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createCloudSupabaseConfig, ORIGINAL_SUPABASE_URL } from "../cloud-supabase-config.mjs";

// All Auth and HTTP transports below are in-memory doubles. No cloud access.
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const env = { VITE_DB_PUBLIC_KEY: "sb_publishable_synthetic_cloud_test_only" };
const url = ORIGINAL_SUPABASE_URL;
const config = createCloudSupabaseConfig(env);
const compile = (source) => ts.transpileModule(source.replaceAll("import.meta.env", "__TEST_ENV__"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function load(source, dependencies = {}, globals = {}) {
  const exports = {};
  const context = vm.createContext({
    exports, module: { exports }, URL, Request, Headers, Response, AbortController,
    window: { setTimeout, clearTimeout }, console: { error() {}, info() {} },
    __TEST_ENV__: env, ...globals,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  });
  vm.runInContext(compile(source), context);
  return context.module.exports;
}

function functions(path, names) {
  const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Map();
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) {
      found.set(node.name.text, node.getText(source));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(found.size, names.length);
  return names.map((name) => found.get(name)).join("\n");
}

test("cloud configuration defaults to the original project/public and contains only public fields", () => {
  const actual = createCloudSupabaseConfig({ ...env, INTERNAL_PASSWORD: "not-for-the-browser" });
  assert.equal(actual.url, url);
  assert.equal(actual.schema, "public");
  assert.equal(actual.mode, "cloud");
  assert.equal(actual.authStorageKey, "sb-dtdepfpkyiqtnsjztjit-auth-token");
  assert.equal(Object.hasOwn(actual, "INTERNAL_PASSWORD"), false);
  assert.equal(Object.isFrozen(actual), true);
  assert.equal(createCloudSupabaseConfig({ ...env, VITE_DB_URL: `${url}/` }).url, url);
});

test("cloud rejects local/recovery destinations, custom schemas, and missing keys", () => {
  for (const VITE_DB_URL of ["http://127.0.0.1:18000", "https://tezzei.tail78d990.ts.net", `${url}/rest/v1`, `${url}?x=1`]) {
    assert.throws(() => createCloudSupabaseConfig({ ...env, VITE_DB_URL }), /CLOUD_CONFIG_REJECTED/);
  }
  assert.throws(() => createCloudSupabaseConfig({ ...env, VITE_DB_SCHEMA: "recovery_api" }), /CLOUD_CONFIG_REJECTED/);
  assert.throws(() => createCloudSupabaseConfig({}), /CLOUD_CONFIG_REJECTED/);
});

test("public key validation rejects privileged/session/foreign-project JWTs without exposing values", () => {
  const jwt = (claims) => `synthetic.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
  for (const key of ["sb_secret_synthetic", "malformed", jwt({ role: "service_role", ref: "dtdepfpkyiqtnsjztjit" }),
    jwt({ role: "authenticated", ref: "dtdepfpkyiqtnsjztjit" }), jwt({ role: "anon", ref: "foreign-project" })]) {
    assert.throws(() => createCloudSupabaseConfig({ VITE_DB_PUBLIC_KEY: key }), /CLOUD_CONFIG_REJECTED/);
  }
  assert.equal(createCloudSupabaseConfig({ VITE_DB_PUBLIC_KEY: jwt({ role: "anon", ref: "dtdepfpkyiqtnsjztjit" }) }).schema, "public");
});

function client({ session = null, statuses = [200] } = {}) {
  const requests = [];
  const sdk = [];
  const api = load(read("src/modules/security/services/supabaseClient.ts"), {
    "../../../../cloud-supabase-config.mjs": { createCloudSupabaseConfig },
    "@supabase/supabase-js": { createClient(...args) {
      sdk.push(args);
      return { auth: {
        onAuthStateChange() {},
        async getSession() { return { data: { session }, error: null }; },
        async signOut() {},
      } };
    } },
  }, {
    fetch: async (target, init) => {
      requests.push({ target, headers: new Headers(init.headers) });
      return new Response("[]", { status: statuses.shift() ?? 200 });
    },
  });
  return { api, requests, sdk };
}

test("SDK uses cloud for Auth/Storage/Functions and keeps modern session options", async () => {
  const c = client();
  await c.api.getSupabaseClient();
  assert.equal(c.api.RECOVERY_MODE, false);
  assert.equal(c.sdk[0][0], url);
  assert.equal(c.sdk[0][2].db.schema, "public");
  assert.equal(c.sdk[0][2].auth.autoRefreshToken, true);
  assert.equal(c.sdk[0][2].auth.persistSession, true);
});

test("manual REST uses public profiles and fresh Auth; public calls omit Authorization", async () => {
  const c = client({ session: { access_token: "synthetic-session", user: { id: "synthetic-user" } } });
  await c.api.authenticatedSupabaseFetch(`${url}/rest/v1/orders`);
  await c.api.publicSupabaseFetch(`${url}/rest/v1/rpc/public_test`);
  assert.equal(c.requests[0].headers.get("Authorization"), "Bearer synthetic-session");
  for (const request of c.requests) {
    assert.equal(request.headers.get("Accept-Profile"), "public");
    assert.equal(request.headers.get("Content-Profile"), "public");
    assert.equal(request.headers.get("apikey"), env.VITE_DB_PUBLIC_KEY);
  }
  assert.equal(c.requests[1].headers.has("Authorization"), false);
});

test("protected REST never downgrades missing Auth; session-aware 401 retry remains intact", async () => {
  const missing = client();
  await assert.rejects(missing.api.authenticatedSupabaseFetch(`${url}/rest/v1/orders`), /SUPABASE_AUTH_SESSION_REQUIRED/);
  assert.equal(missing.requests.length, 0);
  const stale = client({ session: { access_token: "synthetic-stale", user: { id: "user" } }, statuses: [401, 200] });
  assert.equal((await stale.api.sessionAwareSupabaseFetch(`${url}/rest/v1/products`)).status, 200);
  assert.equal(stale.requests.length, 2);
  assert.equal(stale.requests[1].headers.has("Authorization"), false);
});

test("retained recovery bridges refuse cloud calls before sending any request", async () => {
  const dependencies = { RECOVERY_MODE: false, SUPABASE_URL: url };
  const noNetwork = { fetch() { assert.fail("recovery transport called in cloud"); } };
  const auth = load(read("src/modules/security/services/recoveryAuthBridge.ts"), { "./supabaseClient": dependencies }, noNetwork);
  const marketing = load(read("src/modules/marketing/marketingSessionBridge.ts"), { "../security/services/supabaseClient": dependencies }, noNetwork);
  await assert.rejects(auth.signInRecoverySupabaseAuth("synthetic", "test-only"), /DISABLED_IN_CLOUD/);
  await assert.rejects(marketing.startRecoveryMarketingSession("test-only"), /DISABLED_IN_CLOUD/);
  await assert.rejects(marketing.refreshRecoveryMarketingSession("synthetic"), /DISABLED_IN_CLOUD/);
  await assert.rejects(marketing.endRecoveryMarketingSession("synthetic"), /DISABLED_IN_CLOUD/);
});

function marketing({ denied = false } = {}) {
  const requests = [];
  const transport = async (target, init) => {
    requests.push({ target, body: JSON.parse(init.body) });
    if (denied) return Response.json({ message: "MARKETING_ACCESS_DENIED" }, { status: 403 });
    return target.endsWith("marketing_start_session")
      ? Response.json([{ session_token: "synthetic-marketing", user_id: "murilo", expires_at: "2099-01-01" }])
      : new Response(null, { status: 204 });
  };
  const supabase = {
    RECOVERY_MODE: false, SUPABASE_URL: url, supabaseConfigured: true,
    publicSupabaseFetch: transport, sessionAwareSupabaseFetch: transport,
    authenticatedSupabaseFetch() { assert.fail("cloud Marketing incorrectly requires recovery Auth"); },
  };
  const api = load(read("src/modules/marketing/marketingService.ts"), {
    "../security/services/supabaseClient": supabase,
    "./marketingConfig": {},
    "./marketingSessionBridge": new Proxy({}, { get() { return () => assert.fail("recovery bridge used"); } }),
  });
  const ack = load(read("src/modules/marketing/marketingAlertAcknowledgementService.ts"), {
    "../security/services/supabaseClient": supabase,
  });
  return { api, ack, requests };
}

test("Marketing starts/renews/ends its business session via the original cloud RPC contracts", async () => {
  const m = marketing();
  const session = await m.api.startMarketingSession("synthetic-code");
  assert.equal(session.userId, "murilo");
  await m.api.refreshMarketingSession(session.sessionToken);
  await m.api.endMarketingSession(session.sessionToken);
  assert.deepEqual(m.requests.map((r) => r.target), ["marketing_start_session", "marketing_refresh_session", "marketing_end_session"]
    .map((name) => `${url}/rest/v1/rpc/${name}`));
  assert.deepEqual(m.requests.map((r) => r.body), [
    { p_access_code: "synthetic-code" }, { p_session_token: "synthetic-marketing" }, { p_session_token: "synthetic-marketing" },
  ]);
});

test("Marketing keeps rejection, acknowledgement and administrative operation contracts", async () => {
  await assert.rejects(marketing({ denied: true }).api.startMarketingSession("synthetic"), /MARKETING_ACCESS_DENIED/);
  const m = marketing();
  await m.ack.acknowledgeMarketingRequestAlert("synthetic-marketing", "request-id", "urgency");
  await m.api.adminDeleteMarketingRequest("synthetic-marketing", "request-id", "test-only");
  await m.api.adminRestoreMarketingRequest("synthetic-marketing", "request-id");
  assert.deepEqual(m.requests.map((r) => r.target.split("/").at(-1)), [
    "marketing_v2_acknowledge_request_alert", "marketing_v2_admin_delete_request", "marketing_v2_admin_restore_request",
  ]);
  assert.ok(m.requests.every((r) => r.body.p_session_token === "synthetic-marketing"));
});

function login({ id = "tezzei", guard, marketingPermission = true, authOk = true } = {}) {
  const state = {};
  const calls = [];
  const user = { id, active: true, linkedGuardId: guard, permissions: marketingPermission ? ["marketing"] : [] };
  const globals = {
    RECOVERY_MODE: false, RECOVERY_ADMIN_USER_ID: "recovery-ui-test", password: "synthetic-code",
    managedUsers: [], document: { activeElement: null }, HTMLElement: class {},
    loginManagedUserRemoteByAccessCode: async () => user,
    normalizeManagedUser: (value) => value, upsertManagedUser: () => [], saveLocalManagedUsers() {},
    setManagedUsers() {}, setManagedUsersSync() {}, refreshManagedUsersFromCloud() {},
    getManagedUserRemoteLoginErrorMessage: () => "LOGIN_FAILED",
    signInAdminSupabaseAuth: async () => { calls.push("admin"); return { ok: authOk }; },
    signInGuardSupabaseAuth: async (guardId) => { calls.push(guardId); return { ok: authOk }; },
    signInRecoverySupabaseAuth() { assert.fail("recovery Auth used in cloud login"); },
    signOutSupabaseAuth: async () => { calls.push("signOut"); },
    startMarketingSession: async () => { calls.push("marketing"); return { userId: id, sessionToken: "synthetic-marketing" }; },
    endMarketingSession: async () => {},
    getNormalizedManagedUserPermissions: () => user.permissions,
    guardUserMap: { "carlos-clemente": "Carlos" }, hasMasterMapPageUrl: () => false,
    getInitialViewForManagedUser: () => "home",
  };
  for (const name of ["LoginError", "CurrentUser", "View", "MarketingSessionToken", "MarketingSummary", "PreviewEmployeeId", "SelectedGuardName", "Password", "Notice"]) {
    globals[`set${name}`] = (value) => { state[name] = value; };
  }
  const api = load(`${functions("src/App.tsx", ["handleLogin", "isLocalRecoveryAdmin"])}\nexport { handleLogin };`, {}, globals);
  return { state, calls, run: () => api.handleLogin({ preventDefault() {} }) };
}

test("cloud login uses existing admin/guard Auth bindings and keeps Marketing startup", async () => {
  for (const options of [{}, { id: "carlos-clemente", guard: "carlos-clemente" }]) {
    const s = login(options);
    await s.run();
    assert.equal(s.state.CurrentUser, options.id ?? "tezzei");
    assert.deepEqual(s.calls, [options.guard ?? "admin", "marketing"]);
  }
});

test("business users can start Marketing without a local Auth identity; failed Auth and local test admin stay blocked", async () => {
  const regular = login({ id: "murilo" });
  await regular.run();
  assert.equal(regular.state.CurrentUser, "murilo");
  assert.deepEqual(regular.calls, ["signOut", "marketing"]);
  const denied = login({ authOk: false });
  await denied.run();
  assert.equal(denied.state.CurrentUser, undefined);
  assert.ok(denied.state.LoginError);
  const localAdmin = login({ id: "recovery-ui-test" });
  await localAdmin.run();
  assert.equal(localAdmin.state.CurrentUser, undefined);
  assert.equal(localAdmin.calls.length, 0);
});

test("session guard accepts cloud UUID bindings without recovery metadata and leaves business sessions alone", async () => {
  for (const currentUser of ["tezzei", "carlos-clemente", "murilo"]) {
    let authReads = 0;
    let refreshes = 0;
    let cleared = false;
    const api = load(read("src/modules/security/HubAuthSessionGuard.tsx"), {
      react: { useEffect: (effect) => effect() },
      "./services/supabaseClient": { getSupabaseClient: async () => {
        authReads++;
        return { auth: {
          getSession: async () => ({ data: { session: { user: { id: `cloud-${currentUser}` } } } }),
          refreshSession: async () => { refreshes++; return { data: {} }; },
        } };
      } },
      "./services/guardSupabaseConfig": {
        getAdminSupabaseUserBinding: () => ({ userId: "cloud-tezzei" }),
        getGuardSupabaseUserBinding: (id) => ({ userId: `cloud-${id}` }),
      },
      "./services/hubSessionRecovery": { HUB_ACTIVE_SESSION_KEY: "hub-sm-active-session" },
    }, {
      window: {
        sessionStorage: { getItem: () => JSON.stringify({ currentUser }), removeItem: () => { cleared = true; } },
        setInterval: () => 1, clearInterval() {}, addEventListener() {}, removeEventListener() {},
      },
      document: { addEventListener() {}, removeEventListener() {} },
    });
    api.HubAuthSessionGuard();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(authReads, currentUser === "murilo" ? 0 : 1);
    assert.equal(refreshes, 0);
    assert.equal(cleared, false);
  }
});

test("guard identity lookup never substitutes the logged-in admin UUID for the selected cloud guard", () => {
  const api = load(read("src/modules/security/services/shiftService.ts"), {
    "../types/shift.types": {},
    "./guardAuthBridge": {},
    "./guardSupabaseConfig": { getGuardSupabaseUserBinding: (id) => ({ userId: `cloud-${id}` }) },
    "./supabaseClient": {
      RECOVERY_MODE: false, SUPABASE_URL: url,
      getStoredSupabaseSessionSnapshot: () => ({ userId: "cloud-tezzei", accessToken: "synthetic" }),
    },
  });
  assert.equal(api.getGuardSupabaseUserId("carlos-clemente"), "cloud-carlos-clemente");
});

test("public adapters use the shared cloud bootstrap and never require a same-origin gateway", () => {
  for (const name of ["copa-cafe-session.js", "photo-permission-ui.js", "water-stock-check.js", "water-stock-check-v3.js"]) {
    const source = read(`public/${name}`);
    assert.match(source, /__HUB_SUPABASE__/);
    assert.match(source, /schema !== 'public'/);
    assert.doesNotMatch(source, /__HUB_RECOVERY|recovery_api|window\.location\.origin/);
  }
  const index = read("index.html");
  assert.doesNotMatch(index, /window\.fetch\s*=|RECOVERY_NETWORK|recovery_api/);
  assert.ok(index.includes(`connect-src 'self' ${url} wss://dtdepfpkyiqtnsjztjit.supabase.co`));
  const routes = JSON.parse(read("vercel.json")).rewrites;
  assert.ok(routes.every((route) => route.destination === "/"));
  assert.ok(routes.some((route) => route.source === "/chamados"));
  assert.ok(routes.some((route) => route.source === "/marketing/pedido"));
  assert.equal(read(".vercelignore").split(/\r?\n/).includes("api/"), false);
});

// The module must reuse HUB Auth without adding a login/session side effect.
test("Roleta adds no authentication step to HUB login or Marketing", async () => {
  for (const id of ["tezzei", "operator"]) {
    const s = login({ id });
    await s.run();
    assert.equal(s.state.CurrentUser, id);
    assert.equal(s.state.MarketingSessionToken, "synthetic-marketing");
    assert.deepEqual(s.calls, id === "tezzei" ? ["admin", "marketing"] : ["signOut", "marketing"]);
  }
});
