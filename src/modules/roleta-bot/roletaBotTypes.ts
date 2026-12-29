export const ROLETA_CATEGORIES = ["locacao", "vendas", "locacao_10k"] as const;
export type RoletaCategoryId = typeof ROLETA_CATEGORIES[number];
export type RoletaAction = "transferencia" | "pausa" | "despausa";
export type RoletaBroker = { id: string; categoryId: RoletaCategoryId; name: string; position: number; paused: boolean };
export type RoletaCategory = { id: RoletaCategoryId; label: string; revision: string; nextBrokerId: string | null };
export type RoletaEvent = {
  id: string; operationId: string; categoryId: RoletaCategoryId; brokerId: string;
  brokerName: string; actorName: string; actorId: string; action: RoletaAction; occurredAt: string;
};
export type RoletaDashboard = {
  categories: RoletaCategory[]; brokers: RoletaBroker[]; history: RoletaEvent[];
  historyCursor: string | null; generatedAt: string; resultEvent?: RoletaEvent;
};
export type RoletaOperation = {
  operationId: string; categoryId: RoletaCategoryId; expectedRevision: string;
  action: RoletaAction; brokerId: string;
};

export const CATEGORY_LABELS: Record<RoletaCategoryId, string> = {
  locacao: "Locação — até R$ 10.000", vendas: "Vendas", locacao_10k: "Locação acima de R$ 10.000",
};

export function formatRoletaDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "medium",
  }).format(new Date(value));
}
