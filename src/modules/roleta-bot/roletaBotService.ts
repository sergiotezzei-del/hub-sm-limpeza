import { authenticatedSupabaseFetch, SUPABASE_URL } from "../security/services/supabaseClient";
import type { RoletaDashboard, RoletaOperation } from "./roletaBotTypes";

export class RoletaError extends Error {
  constructor(public readonly code: string, public readonly uncertain = false) { super(code); }
}

async function rpc<T>(name: string, body: Record<string, unknown>, mutation = false): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 15000);
  try {
    const response = await authenticatedSupabaseFetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({})) as { message?: string; code?: string };
      const known = error.message?.match(/ROLETA_[A-Z_]+/)?.[0];
      if (known) throw new RoletaError(known);
      if (response.status === 401 || response.status === 403) throw new RoletaError("ROLETA_ACCESS_DENIED");
      if (["PGRST202", "PGRST205", "42883"].includes(error.code || "")) throw new RoletaError("ROLETA_NOT_INSTALLED");
      // A proxy/server failure can happen after the database committed.
      throw new RoletaError("ROLETA_REQUEST_FAILED", mutation && response.status >= 500);
    }
    return await response.json() as T;
  } catch (error) {
    if (error instanceof RoletaError) throw error;
    if (error instanceof Error && error.name === "SupabaseAuthSessionRequiredError") throw new RoletaError("ROLETA_ACCESS_DENIED");
    throw new RoletaError("ROLETA_NETWORK_ERROR", mutation);
  } finally { window.clearTimeout(timer); }
}

// No Roleta credentials or session. The shared transport uses the existing HUB
// Supabase Auth session, refreshes it, and never retries these RPCs anonymously.
export function loadRoletaDashboard(before?: string) {
  return rpc<RoletaDashboard>("roleta_bot_dashboard", { p_before: before || null });
}

export function applyRoletaOperation(operation: RoletaOperation) {
  return rpc<RoletaDashboard>("roleta_bot_apply", {
    p_category: operation.categoryId,
    p_expected_revision: operation.expectedRevision, p_operation_id: operation.operationId,
    p_action: operation.action, p_broker_id: operation.brokerId,
  }, true);
}

export function roletaErrorMessage(error: unknown) {
  const code = error instanceof RoletaError ? error.code : "";
  if (code === "ROLETA_NOT_INSTALLED") return "Roleta Bot ainda não ativado no Supabase. Aguarde a aplicação aprovada da migração.";
  if (code === "ROLETA_ACCESS_DENIED") return "Acesso exclusivo do Tezzei. A sessão segura do HUB e seu vínculo no servidor precisam estar válidos.";
  if (code === "ROLETA_STALE_REVISION") return "A fila mudou em outro acesso. Confira o próximo corretor e confirme novamente.";
  if (code === "ROLETA_ALL_PAUSED") return "Todos os corretores desta categoria estão pausados. Despause um corretor para continuar.";
  if (error instanceof RoletaError && error.uncertain) return "Não foi possível confirmar o resultado. Use Verificar operação; a mesma operação será reenviada sem duplicação.";
  return "Não foi possível concluir. Nenhuma nova operação será enviada automaticamente. Tente novamente.";
}
