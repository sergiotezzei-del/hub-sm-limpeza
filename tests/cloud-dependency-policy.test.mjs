import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { transformCloudDependency } from "../build/cloud-dependency-policy.mjs";

test("cloud SDK tracing keeps Supabase hosts and excludes local propagation targets", () => {
  const path = new URL("../node_modules/@supabase/supabase-js/dist/index.mjs", import.meta.url);
  const original = readFileSync(path, "utf8");
  const transformed = transformCloudDependency(original, path.pathname);
  const declaration = transformed.match(/function getDefaultPropagationTargets\(supabaseUrl\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(declaration);
  const getTargets = vm.runInNewContext(`(${declaration})`, { URL });
  const targets = Array.from(getTargets("https://dtdepfpkyiqtnsjztjit.supabase.co"));
  assert.deepEqual(targets, ["dtdepfpkyiqtnsjztjit.supabase.co", "*.supabase.co", "*.supabase.in"]);
  assert.equal(readFileSync(path, "utf8"), original, "installed dependency must remain unchanged");
});

test("cloud QR camera keeps HTTPS support and uses the native secure-context decision", () => {
  const path = new URL("../node_modules/html5-qrcode/esm/camera/retriever.js", import.meta.url);
  const original = readFileSync(path, "utf8");
  const transformed = transformCloudDependency(original, path.pathname);
  const declaration = transformed.match(/isHttpsOrLocalhost = (function \(\) \{[\s\S]*?\n    \});/)?.[1];
  assert.ok(declaration);
  for (const [protocol, secure, expected] of [["https:", false, true], ["http:", false, false], ["http:", true, true]]) {
    const isSecure = vm.runInNewContext(`(${declaration})`, { location: { protocol }, isSecureContext: secure });
    assert.equal(isSecure(), expected);
  }
  assert.equal(readFileSync(path, "utf8"), original, "installed dependency must remain unchanged");
  assert.equal(transformCloudDependency("unrelated", "/src/main.tsx"), null);
});
