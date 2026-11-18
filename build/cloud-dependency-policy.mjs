// Keep the cloud bundle independent of hardcoded loopback hosts without editing
// installed packages. These narrowly scoped adapters match the pinned versions.
export function transformCloudDependency(code, id) {
  const path = id.replaceAll("\\", "/").split("?")[0];
  if (path.endsWith("/node_modules/@supabase/supabase-js/dist/index.mjs")) {
    const localTracingTargets = /^[\t ]*targets\.push\("localhost", "127\.0\.0\.1", "\[::1\]"\);\r?\n/m;
    if (!localTracingTargets.test(code)) {
      throw new Error("Cloud tracing adapter needs review for the installed Supabase SDK version.");
    }
    return code.replace(localTracingTargets, "");
  }
  if (path.endsWith("/node_modules/html5-qrcode/esm/camera/retriever.js")) {
    const localCameraCheck = /        var host = location\.host\.split\(":"\)\[0\];\r?\n        return host === "127\.0\.0\.1" \|\| host === "localhost";/;
    if (!localCameraCheck.test(code)) {
      throw new Error("Cloud camera adapter needs review for the installed QR library version.");
    }
    // Preserve the HTTPS fast path and defer other secure origins to the browser.
    return code.replace(localCameraCheck, "        return globalThis.isSecureContext === true;");
  }
  return null;
}

export function cloudDependencyPolicy() {
  return {
    name: "hub-cloud-dependency-policy",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      const transformed = transformCloudDependency(code, id);
      return transformed === null ? null : { code: transformed, map: null };
    },
  };
}
