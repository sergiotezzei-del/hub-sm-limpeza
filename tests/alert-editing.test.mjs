import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const compile = (source) => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const serviceSource = compile(read("src/modules/alerts/alertService.ts"));
const panelSource = compile(read("src/modules/alerts/AlertDashboardEnhancer.tsx"));
const plain = (value) => JSON.parse(JSON.stringify(value));
const initialRule = {
  id: "11111111-1111-4111-8111-111111111111", title: "Rotina original", description: "Observação original",
  recurrence_type: "weekly", weekdays: [1, 3], anchor_date: null, active: false,
  created_at: "2026-01-01T12:00:00Z", updated_at: "2026-01-01T12:00:00Z", alert_time: "09:00:00",
};

// Only the HTTP boundary is mocked: both the component and alert service execute
// their actual source. No real Auth, Supabase, e-mail, push or timers are used.
function backend(overrides = {}) {
  const rules = [{ ...initialRule, ...overrides }, { ...initialRule, id: "other-rule", title: "Outra rotina", active: true }];
  const completions = [{ id: "completion", rule_id: initialRule.id, occurrence_date: "2026-01-05", completed_by_name: "Admin", completed_at: "2026-01-05T12:00:00Z" }];
  const requests = [];
  const control = { status: 200, empty: false, wait: null };
  const exports = {};
  vm.runInNewContext(serviceSource, {
    exports, URL,
    require: () => ({
      SUPABASE_URL: "https://supabase.example.test",
      readSupabaseRestError: async (response) => ({ status: response.status, ...(await response.json()) }),
      authenticatedSupabaseFetch: async (target, init = {}) => {
        const url = new URL(target);
        const method = init.method ?? "GET";
        requests.push({ url, ...init, method });
        if (method === "GET") return Response.json(url.pathname.endsWith("hub_alert_completions") ? completions : rules);
        assert.equal(url.pathname, "/rest/v1/hub_alert_rules", "edits must never write completion history");
        if (control.wait) await control.wait;
        if (control.status !== 200) return Response.json({ code: "42501", message: "permission denied" }, { status: control.status });
        if (control.empty) return Response.json([]);
        const payload = JSON.parse(init.body);
        if (method === "POST") {
          const row = { ...initialRule, ...payload, id: "new-rule" };
          rules.push(row);
          return Response.json([row]);
        }
        assert.equal(method, "PATCH", "editing must not delete or replace a rule");
        const rule = rules.find((item) => `eq.${item.id}` === url.searchParams.get("id"));
        assert.ok(rule, "update must target an existing rule ID");
        Object.assign(rule, payload, { updated_at: "2026-12-16T12:00:00Z" });
        return Response.json([rule]);
      },
    }),
  });
  return { api: exports, rules, completions, requests, control, writes: () => requests.filter((r) => r.method !== "GET") };
}

function panel(overrides) {
  const db = backend(overrides);
  const slots = [];
  const effects = [];
  let index = 0;
  let mounted = false;
  let tree;
  const hooks = {
    useState(initial) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = typeof initial === "function" ? initial() : initial;
      return [slots[slot], (value) => { slots[slot] = typeof value === "function" ? value(slots[slot]) : value; }];
    },
    useRef(initial) {
      const slot = index++;
      return slots[slot] ??= { current: initial };
    },
    useEffect(callback) { if (!mounted) effects.push(callback); },
    useMemo: (callback) => callback(),
  };
  const element = (type, props, key) => ({ type, props, key });
  const dependencies = {
    react: hooks,
    "react/jsx-runtime": { jsx: element, jsxs: element },
    "react-dom": { createPortal: (node) => node },
    "./alertService": db.api,
    "./alertTaskService": { loadAlertTasks: async () => [] },
    "./alertServiceRequestService": { loadAlertServiceRequests: async () => [] },
    "./attentionEventService": { loadAttentionEvents: async () => [] },
    "./emailInboxService": { loadEmailInboxStatus: async () => ({ emailAddress: "", pendingNewCount: 0 }) },
    "./adminPushService": { isAdminPushSupported: () => false, isIosDevice: () => false, loadAdminPushStatus: async () => null },
    "../auditorio/services/auditorioService": { loadAuditorioDashboard: async () => ({ reservations: [] }) },
    "./alerts.css": {},
  };
  const exports = {};
  vm.runInNewContext(panelSource + "\nexports.panel = AlertDashboardPanel;", {
    exports,
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; },
    document: { body: {}, documentElement: { dataset: {} }, addEventListener() {}, removeEventListener() {} },
    window: { setInterval() {}, clearInterval() {}, addEventListener() {}, removeEventListener() {} },
  });
  const render = () => { index = 0; tree = exports.panel(); mounted = true; return tree; };
  function nodes(node) {
    if (arguments.length === 0) return nodes(tree);
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (!node || typeof node !== "object") return [];
    return [node, ...nodes(node.props?.children)];
  }
  const find = (predicate) => { const node = nodes().find(predicate); assert.ok(node, "expected control in rendered panel"); return node; };
  const form = () => find((n) => n.props?.className === "hub-alert-form");
  const text = (node) => typeof node === "string" ? node : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";
  const button = (label) => find((n) => n.type === "button" && text(n) === label);
  const field = (type, occurrence = 0) => nodes(form()).filter((n) => n.type === "input" && n.props.type === type)[occurrence];
  const change = (node, value) => { node.props.onChange({ target: { value } }); render(); };
  const submit = async () => { const pending = form().props.onSubmit({ preventDefault() {} }); render(); await pending; render(); };
  render();
  for (const effect of effects) effect();
  return {
    db, render, nodes, form, button, field, change, submit, text,
    async open() { await new Promise(setImmediate); render(); button("Gerenciar alertas").props.onClick(); render(); },
    edit() { button("Editar").props.onClick(); render(); },
    recurrence(value) { change(find((n) => n.type === "select"), value); },
  };
}

test("Editar carrega os campos do alerta pausado no formulário existente", async () => {
  const app = panel();
  await app.open(); app.edit();
  assert.equal(app.field("text").props.value, initialRule.title);
  assert.equal(app.field("text", 1).props.value, initialRule.description);
  assert.deepEqual(app.nodes(app.form()).filter((n) => n.type === "input" && n.props.checked).map((n) => n.props.checked), [true, true]);
  assert.equal(app.form().props["data-editing-rule-id"], initialRule.id);
  assert.ok(app.button("Salvar alterações")); assert.ok(app.button("Cancelar edição"));
  assert.equal(app.db.writes().length, 0);
});

test("Salvar alterações atualiza só o mesmo registro e renova a lista sem mudar estado, horário ou histórico", async () => {
  const app = panel(); await app.open(); app.edit();
  app.change(app.field("text"), "  Nome editado  ");
  app.change(app.field("text", 1), "  Nova descrição  ");
  // Change the weekday selection through the actual rendered handler.
  app.nodes(app.form()).find((n) => n.type === "input" && n.props.type === "checkbox").props.onChange();
  app.render();
  const history = plain(app.db.completions);
  await app.submit();
  const writes = app.db.writes(); assert.equal(writes.length, 1);
  assert.equal(writes[0].method, "PATCH");
  assert.equal(writes[0].url.searchParams.get("id"), `eq.${initialRule.id}`);
  assert.equal(writes[0].headers.Prefer, "return=representation");
  const payload = JSON.parse(writes[0].body);
  assert.deepEqual(payload, { title: "Nome editado", description: "Nova descrição", recurrence_type: "weekly", weekdays: [3], anchor_date: null });
  const rule = app.db.rules[0];
  assert.equal(rule.id, initialRule.id); assert.equal(rule.active, false);
  assert.equal(rule.alert_time, initialRule.alert_time); assert.equal(rule.created_at, initialRule.created_at);
  assert.deepEqual(app.db.completions, history); assert.equal(app.db.rules.length, 2);
  assert.ok(app.nodes().some((n) => n.type === "strong" && n.props.children === "Nome editado"));
  assert.ok(app.button("Ativar")); assert.ok(app.button("Salvar alerta"));
  assert.equal(app.form().props["data-editing-rule-id"], undefined);
});

for (const recurrence of ["biweekly", "monthly", "once"]) {
  test(`edição ${recurrence} carrega e altera a data/frequência sem duplicação`, async () => {
    const app = panel({ recurrence_type: recurrence, weekdays: [], anchor_date: "2026-12-28" });
    await app.open(); app.edit();
    if (recurrence === "monthly") {
      assert.equal(app.field("number").props.value, "28");
      app.change(app.field("number"), "31");
    } else {
      assert.equal(app.field("date").props.value, "2026-12-28");
      app.change(app.field("date"), "2027-01-08");
    }
    await app.submit();
    assert.equal(app.db.rules[0].anchor_date, recurrence === "monthly" ? "2000-01-31" : "2027-01-08");
    assert.equal(app.db.rules.length, 2);
    assert.deepEqual(JSON.parse(app.db.writes()[0].body).weekdays, []);
  });
}

test("trocar frequência limpa os campos incompatíveis do agendamento", async () => {
  const app = panel(); await app.open(); app.edit();
  app.recurrence("once"); app.change(app.field("date"), "2027-02-01"); await app.submit();
  assert.equal(app.db.rules[0].recurrence_type, "once"); assert.deepEqual(app.db.rules[0].weekdays, []);
  app.edit(); app.recurrence("weekly");
  app.nodes(app.form()).find((n) => n.type === "input" && n.props.type === "checkbox").props.onChange();
  app.render(); await app.submit();
  assert.equal(app.db.rules[0].anchor_date, null); assert.deepEqual(app.db.rules[0].weekdays, [1]);
});

test("Cancelar edição descarta o rascunho sem requisições e permite criar outro alerta", async () => {
  const app = panel(); await app.open(); app.edit();
  app.change(app.field("text"), "Não salvar");
  app.button("Cancelar edição").props.onClick(); app.render();
  assert.equal(app.field("text").props.value, ""); assert.ok(app.button("Salvar alerta"));
  assert.equal(app.form().props["data-editing-rule-id"], undefined);
  assert.equal(app.db.writes().length, 0); assert.equal(app.db.rules[0].title, initialRule.title);
  app.change(app.field("text"), "Nova rotina"); app.recurrence("once");
  app.change(app.field("date"), "2027-01-01"); await app.submit();
  assert.equal(app.db.writes()[0].method, "POST"); assert.equal(app.db.rules[0].title, initialRule.title);
});

for (const failure of ["forbidden", "empty"]) {
  test(`falha ${failure} mantém os dados e o ID em edição para tentar novamente`, async () => {
    const app = panel(); await app.open(); app.edit();
    app.change(app.field("text"), "Tentar novamente");
    app.change(app.field("text", 1), "Observação preservada");
    if (failure === "forbidden") app.db.control.status = 403;
    else app.db.control.empty = true;
    await app.submit();
    assert.equal(app.field("text").props.value, "Tentar novamente");
    assert.equal(app.field("text", 1).props.value, "Observação preservada");
    assert.equal(app.form().props["data-editing-rule-id"], initialRule.id);
    assert.equal(app.button("Salvar alterações").props.disabled, false);
    assert.ok(app.nodes().some((n) => n.props?.role === "status" && app.text(n).includes("Os dados foram mantidos")));
    app.db.control.status = 200; app.db.control.empty = false; await app.submit();
    assert.equal(app.db.rules[0].title, "Tentar novamente");
    assert.ok(app.db.writes().every((r) => r.method === "PATCH"));
  });
}

test("salvamento em andamento bloqueia cancelar, fechar, duplicar envio e mudar campos", async () => {
  const app = panel(); await app.open(); app.edit();
  let release;
  app.db.control.wait = new Promise((resolve) => { release = resolve; });
  const saving = app.submit();
  assert.equal(app.field("text").props.disabled, true);
  assert.equal(app.button("Cancelar edição").props.disabled, true);
  app.button("Cancelar edição").props.onClick(); app.render();
  assert.equal(app.form().props["data-editing-rule-id"], initialRule.id);
  app.nodes().find((n) => n.props?.["aria-label"] === "Fechar").props.onClick(); app.render();
  assert.equal(app.form().props["data-editing-rule-id"], initialRule.id);
  await app.submit();
  assert.equal(app.db.writes().length, 1);
  release(); await saving;
});

test("formulário inválido não grava nem sai da edição", async () => {
  const app = panel(); await app.open(); app.edit();
  app.change(app.field("text"), " "); await app.submit();
  assert.equal(app.db.writes().length, 0);
  assert.equal(app.form().props["data-editing-rule-id"], initialRule.id);
});

test("complemento de horário não procura alertas recém-criados ao enviar uma edição", () => {
  const source = ts.createSourceFile("time.tsx", read("src/modules/alerts/AlertTimeEnhancer.tsx"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fn = source.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === "ensureCreateTimeField");
  let submit;
  let reads = 0;
  const form = { dataset: {}, querySelector: () => null, appendChild() {}, addEventListener: (_, handler) => { submit = handler; } };
  const context = vm.createContext({
    document: { querySelector: () => form, createElement: () => ({ value: "09:00", appendChild() {}, setAttribute() {} }) },
    normalizeTime: () => "09:00:00", window: { setTimeout() { throw new Error("must not schedule creation polling"); } },
  });
  vm.runInContext(compile(fn.getText(source)), context);
  context.ensureCreateTimeField(() => { reads++; return []; }, async () => {});
  form.dataset.editingRuleId = initialRule.id;
  submit();
  assert.equal(reads, 0);
});

function livePanel() {
  const state = { editing: false, revision: 0, tasks: [], pending: null, reads: 0 };
  let effect;
  let timer;
  const dependencies = {
    react: {
      useState: () => [state.revision, (fn) => { state.revision = fn(state.revision); }],
      useRef: (value) => ({ current: value }),
      useEffect: (callback) => { effect = callback; },
    },
    "react/jsx-runtime": { jsx: () => null },
    "./AlertDashboardEnhancer": {},
    "./alertTaskService": { loadAlertTasks: async () => { state.reads++; return state.pending ? await state.pending : state.tasks; } },
    "./alertServiceRequestService": { loadAlertServiceRequests: async () => [] },
    "./attentionEventService": { loadAttentionEvents: async () => [] },
    "../auditorio/services/auditorioService": { loadAuditorioDashboard: async () => ({ reservations: [] }) },
  };
  const exports = {};
  vm.runInNewContext(compile(read("src/modules/alerts/LiveAlertDashboardEnhancer.tsx")), {
    exports,
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; },
    document: { querySelector: () => state.editing ? {} : null, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
    window: { setInterval(fn) { timer = fn; }, clearInterval() {}, addEventListener() {}, removeEventListener() {} },
    CustomEvent: class {},
  });
  exports.LiveAlertDashboardEnhancer(); effect();
  return { state, tick: () => timer(), flush: () => new Promise(setImmediate) };
}

test("atualização automática preserva a edição e retoma as novidades após salvar ou cancelar", async () => {
  const app = livePanel(); await app.flush();
  const previousReads = app.state.reads;
  app.state.tasks = [{ id: "new-task", title: "Nova pendência", department: "HUB" }];
  app.state.editing = true; app.tick(); await app.flush();
  assert.equal(app.state.revision, 0); assert.equal(app.state.reads, previousReads);
  app.state.editing = false; app.tick(); await app.flush();
  assert.equal(app.state.revision, 1);
});

test("consulta iniciada antes de Editar também não remonta o formulário ao terminar", async () => {
  const app = livePanel(); await app.flush();
  let release;
  app.state.pending = new Promise((resolve) => { release = resolve; });
  app.tick(); app.state.editing = true;
  app.state.tasks = [{ id: "new-task", title: "Nova pendência", department: "HUB" }];
  release(app.state.tasks); await app.flush();
  assert.equal(app.state.revision, 0);
  app.state.pending = null; app.state.editing = false; app.tick(); await app.flush();
  assert.equal(app.state.revision, 1);
});
