import { useCallback, useEffect, useRef, useState } from "react";
import { SantaMariaBrand } from "../../components/SantaMariaBrand";
import type { ManagedUser } from "../../types";
import { applyRoletaOperation, loadRoletaDashboard, RoletaError, roletaErrorMessage } from "./roletaBotService";
import { CATEGORY_LABELS, formatRoletaDate } from "./roletaBotTypes";
import type { RoletaCategoryId, RoletaDashboard, RoletaOperation } from "./roletaBotTypes";
import "./roletaBot.css";

type Props = { currentUser: ManagedUser; onBack: () => void; onLogout: () => void };
const pendingKey = (userId: string) => `hub-sm-roleta-pending:${userId}`;
function readPending(userId: string): RoletaOperation | null {
  try { return JSON.parse(window.sessionStorage.getItem(pendingKey(userId)) || "null"); } catch { return null; }
}

export function RoletaBotFeature({ currentUser, onBack, onLogout }: Props) {
  const canAccess = currentUser.active && currentUser.id === "tezzei";
  const [dashboard, setDashboard] = useState<RoletaDashboard | null>(null);
  const [pending, setPending] = useState<RoletaOperation | null>(() => readPending(currentUser.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [fresh, setFresh] = useState(false);
  const lock = useRef(false);
  const sequence = useRef(0);
  const alive = useRef(true);
  const pendingRef = useRef(pending);
  const historyExpanded = useRef(false);

  const rememberPending = (value: RoletaOperation | null) => {
    // Persist BEFORE sending. If storage is unavailable, do not risk an ambiguous operation after reload.
    if (value) window.sessionStorage.setItem(pendingKey(currentUser.id), JSON.stringify(value));
    else window.sessionStorage.removeItem(pendingKey(currentUser.id));
    pendingRef.current = value;
    setPending(value);
  };

  const refresh = useCallback(async () => {
    if (lock.current || pendingRef.current || !canAccess) return;
    const request = ++sequence.current;
    try {
      const result = await loadRoletaDashboard();
      if (!alive.current || request !== sequence.current) return;
      setDashboard((current) => {
        if (!historyExpanded.current || !current) return result;
        const history = [...new Map([...current.history, ...result.history].map((event) => [event.id, event])).values()];
        history.sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1);
        return { ...result, history, historyCursor: current.historyCursor };
      });
      setFresh(true); setError("");
    } catch (cause) {
      if (!alive.current || request !== sequence.current) return;
      setFresh(false); setError(roletaErrorMessage(cause));
    }
  }, [currentUser.id, canAccess]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const update = () => { if (document.visibilityState !== "hidden") void refresh(); };
    const timer = window.setInterval(update, 8000);
    window.addEventListener("focus", update);
    window.addEventListener("online", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      alive.current = false; ++sequence.current;
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      window.removeEventListener("online", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [refresh]);

  async function submit(operation: RoletaOperation) {
    if (lock.current || !canAccess) return;
    lock.current = true; ++sequence.current; setBusy(true); setError(""); setNotice("");
    try {
      rememberPending(operation);
      const result = await applyRoletaOperation(operation);
      rememberPending(null);
      if (!alive.current) return;
      historyExpanded.current = false;
      setDashboard(result); setFresh(true);
      setNotice(result.resultEvent?.action === "transferencia"
        ? `Transferência para ${result.resultEvent.brokerName} registrada.` : "Situação do corretor atualizada.");
    } catch (cause) {
      if (!alive.current) return;
      if (cause instanceof RoletaError && !cause.uncertain) {
        rememberPending(null);
        setFresh(false);
      }
      // Unknown/storage/network failures keep the operation ID for safe recovery.
      setError(roletaErrorMessage(cause));
      if (cause instanceof RoletaError && cause.code === "ROLETA_STALE_REVISION") {
        try {
          const result = await loadRoletaDashboard();
          if (alive.current) { setDashboard(result); setFresh(true); historyExpanded.current = false; }
        } catch { if (alive.current) setFresh(false); }
      }
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  }

  async function olderHistory() {
    if (lock.current || pendingRef.current || !dashboard?.historyCursor) return;
    lock.current = true; ++sequence.current; setBusy(true);
    try {
      const result = await loadRoletaDashboard(dashboard.historyCursor);
      if (alive.current) {
        historyExpanded.current = true;
        setDashboard({ ...result, history: [...dashboard.history, ...result.history] });
      }
    } catch (cause) { if (alive.current) setError(roletaErrorMessage(cause)); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }


  const disabled = busy || Boolean(pending) || !fresh;
  const operate = (categoryId: RoletaCategoryId, action: RoletaOperation["action"], brokerId: string) => {
    const category = dashboard?.categories.find((item) => item.id === categoryId);
    if (disabled || !category) return;
    void submit({ operationId: crypto.randomUUID(), categoryId, expectedRevision: category.revision, action, brokerId });
  };

  // Cada fila tem seu painel e a lista de corretores imediatamente abaixo.
  // Renderizar ambas não altera a ordem ou as regras validadas pelo Supabase.
  const renderQueue = (id: RoletaCategoryId) => {
    const category = dashboard?.categories.find((item) => item.id === id);
    const brokers = dashboard?.brokers.filter((item) => item.categoryId === id) || [];
    const next = brokers.find((item) => item.id === category?.nextBrokerId);

    return <section key={id} className="roleta-category-card" data-category={id} aria-label={CATEGORY_LABELS[id]}>
      <section className="roleta-next">
        <p className="eyebrow">{CATEGORY_LABELS[id]}</p>
        <h2>PRÓXIMO A RECEBER O BOT</h2>
        <strong className="roleta-next-name">{next?.name || "Todos pausados"}</strong>
        {!next && <p>{id === "locacao_10k" ? "Ramzy está pausado. Esta categoria está bloqueada, sem redirecionamento." : "Despause um corretor para liberar esta categoria."}</p>}
        <button type="button" className="primary-button" disabled={disabled || !next} onClick={() => next && operate(id, "transferencia", next.id)}>{busy ? "Aguarde…" : "Confirmar transferência"}</button>
        <p className="roleta-help">{id === "locacao_10k" ? "Exclusivo de Ramzy. Não altera as outras filas." : id === "locacao" ? "Até R$ 10.000, inclusive. Acima desse valor, use +10K." : "Ordem fixa; a fila avança somente após a confirmação."}</p>
        <button type="button" className="ghost-button" disabled={busy || Boolean(pending)} onClick={() => void refresh()}>Atualizar fila</button>
      </section>
      <section className="roleta-brokers">
        <h2>Ordem dos corretores</h2>
        <ol>
          {brokers.map((broker) => <li key={broker.id} className={broker.id === next?.id ? "is-next" : ""}>
            <div><strong>{broker.position}. {broker.name}</strong><span>{broker.paused ? "Pausado" : broker.id === next?.id ? "Ativo • próximo" : "Ativo"}</span></div>
            <button type="button" className="ghost-button" aria-label={(broker.paused ? "Despausar " : "Pausar ") + broker.name} disabled={disabled} onClick={() => operate(id, broker.paused ? "despausa" : "pausa", broker.id)}>{broker.paused ? "Despausar" : "Pausar"}</button>
          </li>)}
        </ol>
      </section>
    </section>;
  };

  return <section className="screen roleta-bot">
    <header className="top-bar">
      <div><SantaMariaBrand compact showTagline={false} /><h1>ROLETA BOT</h1><p>Distribuição sequencial • HUB Santa Maria</p></div>
      <div className="roleta-actions"><button type="button" className="ghost-button" onClick={onBack}>Voltar</button><button type="button" className="logout-button" onClick={onLogout}>Sair</button></div>
    </header>
    {!canAccess ? <p role="alert">Acesso não autorizado. Este módulo é exclusivo do Tezzei.</p> : <>
      <p className="roleta-help">Transfira o cliente manualmente no atendimento e registre aqui. Nenhum dado de cliente é armazenado.</p>
      {error && <p className="roleta-error" role="alert">{error}</p>}
      {notice && <p className="notice-message" role="status">{notice}</p>}
      {pending && <div className="roleta-recovery" role="status"><p>Há uma operação com resultado pendente de confirmação. Verifique antes de registrar outra transferência.</p><button type="button" className="secondary-button" disabled={busy} onClick={() => void submit(pending)}>Verificar operação</button></div>}
      {!dashboard ? <section className="empty-state"><p>{error || pending ? "Nenhuma operação disponível." : "Carregando a fila segura…"}</p>{!pending && <button type="button" className="ghost-button" onClick={() => void refresh()}>Atualizar</button>}</section> : <>
        <div className="roleta-overview" aria-label="Roletas de Locação e Vendas" aria-busy={busy}>
          {renderQueue("locacao")}
          {renderQueue("vendas")}
        </div>
        <div className="roleta-special" aria-busy={busy}>
          {renderQueue("locacao_10k")}
        </div>
        <section className="roleta-history"><h2>Histórico</h2><p className="roleta-help">Todas as categorias • mais recentes primeiro • horário de São Paulo</p>
          {!dashboard.history.length ? <p>Nenhuma operação registrada.</p> : <ol>{dashboard.history.map((event) => <li key={event.id}>
            <div><strong>{event.brokerName} • {event.action === "transferencia" ? "Transferência" : event.action === "pausa" ? "Pausa" : "Despausa"}</strong><span>{CATEGORY_LABELS[event.categoryId]} • {event.actorName}</span></div>
            <time dateTime={event.occurredAt}>{formatRoletaDate(event.occurredAt)}</time>
          </li>)}</ol>}
          {dashboard.historyCursor && <button type="button" className="ghost-button" disabled={busy || Boolean(pending)} onClick={() => void olderHistory()}>Carregar anteriores</button>}
        </section>
      </>}
    </>}
  </section>;
}
