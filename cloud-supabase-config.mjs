export const ORIGINAL_SUPABASE_URL = "https://dtdepfpkyiqtnsjztjit.supabase.co";
const ORIGINAL_PROJECT_REF = "dtdepfpkyiqtnsjztjit";

// Shared by Vite's HTML bootstrap and the application client. Never serialize
// the whole environment: only this public configuration belongs in the browser.
export function createCloudSupabaseConfig(env = {}) {
  const rawUrl = (env.VITE_DB_URL || ORIGINAL_SUPABASE_URL).trim();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("CLOUD_CONFIG_REJECTED: VITE_DB_URL inválida.");
  }
  if (parsed.origin !== ORIGINAL_SUPABASE_URL || parsed.pathname.replace(/\/+$/, "")
      || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("CLOUD_CONFIG_REJECTED: VITE_DB_URL deve apontar para o Supabase cloud original.");
  }
  const configuredSchema = (env.VITE_DB_SCHEMA || "public").trim();
  if (configuredSchema !== "public") {
    throw new Error("CLOUD_CONFIG_REJECTED: VITE_DB_SCHEMA deve ser public no perfil cloud.");
  }

  const anonKey = (env.VITE_DB_PUBLIC_KEY || "").trim();
  if (!anonKey || anonKey.startsWith("sb_secret_")) {
    throw new Error("CLOUD_CONFIG_REJECTED: configure uma chave pública do projeto original em VITE_DB_PUBLIC_KEY.");
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(anonKey)) {
    let claims;
    try {
      const [header, payload, signature, extra] = anonKey.split(".");
      if (!header || !payload || !signature || extra) throw new Error();
      const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
      claims = JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=")));
    } catch {
      throw new Error("CLOUD_CONFIG_REJECTED: chave pública inválida.");
    }
    if (claims.role !== "anon" || claims.ref !== ORIGINAL_PROJECT_REF) {
      throw new Error("CLOUD_CONFIG_REJECTED: apenas a chave anon do projeto original pode ser usada no frontend.");
    }
  }
  return Object.freeze({
    url: ORIGINAL_SUPABASE_URL,
    anonKey,
    schema: "public",
    mode: "cloud",
    authStorageKey: `sb-${ORIGINAL_PROJECT_REF}-auth-token`,
  });
}
