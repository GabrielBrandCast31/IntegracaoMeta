"use strict";

// Backend e frontend sao servidos pela mesma origem (FastAPI monta o frontend
// na raiz). URL relativa => funciona em qualquer porta.
const API_BASE = "http://localhost:8000";

// ------------------------------ autenticação ------------------------------
function getToken() {
  return localStorage.getItem("auth_token") || "";
}

// Sem token, nao acessa o dashboard (reforça o guard do index.html).
if (!getToken()) {
  window.location.replace("login.html");
}

// Cabeçalhos com o JWT para as rotas protegidas da API.
function authHeaders(extra) {
  return Object.assign({ Authorization: "Bearer " + getToken() }, extra || {});
}

// Sessão inválida/expirada -> limpa o token e manda para o login.
function logout() {
  localStorage.removeItem("auth_token");
  window.location.replace("login.html");
}

const state = {
  clients: [],        // contas de anuncio (= clientes) vindas de /api/overview
  campaigns: [],       // todas as campanhas achatadas, com account_id e cliente
  datePreset: "last_30d",
  view: "overview",
  manualSaldo: {},     // account_id -> { valor, data }
  saldoEditing: null,  // account_id em edicao no modal
};

// Limites para considerar um cliente "critico".
const SALDO_ALERTA_PCT = 80;   // % do saldo ja consumido
const SALDO_ALERTA_DIAS = 7;   // dias estimados ate zerar

// ----------------------------- atalhos de DOM -----------------------------
const $ = (id) => document.getElementById(id);
const els = {
  token: $("token"), period: $("period"),
  loadBtn: $("load-btn"), status: $("status-msg"),
  tabs: $("tabs"), dashboard: $("dashboard"), accountName: $("account-name"),
  userName: $("user-name"), logoutBtn: $("logout-btn"),
  kpis: $("kpis"), critical: $("critical-list"),
  bestCampaigns: $("best-campaigns"), worstCampaigns: $("worst-campaigns"),
  bestConv: $("best-conv"), worstConv: $("worst-conv"),
  stopped: $("stopped-campaigns"), insights: $("insights-list"),
  clientsBody: document.querySelector("#clients-table tbody"),
  tableBody: document.querySelector("#campaigns-table tbody"),
  filterStatus: $("filter-status"), filterClient: $("filter-client"),
  filterSearch: $("filter-search"), filterCount: $("filter-count"),
  question: $("question"), askBtn: $("ask-btn"), answer: $("answer"),
  aiBadge: $("ai-badge"),
  modal: $("saldo-modal"), modalTitle: $("saldo-modal-title"),
  saldoValor: $("saldo-valor"), saldoData: $("saldo-data"),
  saldoSave: $("saldo-save"), saldoCancel: $("saldo-cancel"), saldoClear: $("saldo-clear"),
};

// ------------------------------ formatação --------------------------------
function money(v, currency) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency", currency: currency || "BRL",
  }).format(v || 0);
}
function num(v) {
  return new Intl.NumberFormat("pt-BR").format(Math.round(v || 0));
}
function pct(v) {
  return (v || 0).toFixed(1) + "%";
}
function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function roasClass(r) {
  if (r >= 2) return "roas-good";
  if (r >= 1) return "roas-mid";
  return "roas-bad";
}
function statusTag(status) {
  if (status === "ACTIVE") return '<span class="tag tag-active">Ativa</span>';
  if ((status || "").includes("PAUSED")) return '<span class="tag tag-paused">Pausada</span>';
  const label = { ARCHIVED: "Arquivada", DELETED: "Excluída", IN_PROCESS: "Processando",
    WITH_ISSUES: "Com problemas" }[status] || status;
  return `<span class="tag tag-other">${esc(label)}</span>`;
}
function accountStatusLabel(code) {
  return { 1: "Ativa", 2: "Desativada", 3: "Não quitada", 7: "Em análise",
    8: "Pendente", 9: "Período de carência", 100: "Pendente", 101: "Fechada" }[code]
    || "—";
}
function setStatus(msg, type) {
  els.status.textContent = msg || "";
  els.status.className = "status-msg" + (type ? " " + type : "");
}

// Dias cobertos pelo período selecionado (para estimar ritmo de gasto).
function periodDays() {
  const map = { today: 1, yesterday: 1, last_7d: 7, last_14d: 14, last_30d: 30,
    last_90d: 90, last_month: 30, maximum: 90 };
  if (state.datePreset === "this_month") return new Date().getDate();
  return map[state.datePreset] || 30;
}

// ------------------------------ saldo -------------------------------------
// Cadeia de prioridade do saldo de um cliente:
//   1) valor informado manualmente no painel
//   2) limite de gastos da conta no Meta (spend_cap - amount_spent)
//   3) orçamento total (lifetime_budget) das campanhas
function computeSaldo(client) {
  const spend = (client.campaigns || []).reduce((s, c) => s + c.spend, 0);
  const manual = state.manualSaldo[client.account_id];
  let total = null, remaining = null, source = null, asOf = null;

  if (manual && manual.valor > 0) {
    total = manual.valor;
    remaining = manual.valor - spend;
    source = "Saldo informado";
    asOf = manual.data;
  } else if (client.spend_cap > 0) {
    total = client.spend_cap;
    remaining = client.spend_cap - client.amount_spent;
    source = "Limite da conta (Meta)";
  } else {
    const lt = (client.campaigns || []).filter((c) => c.budget_type === "Total");
    const ltTotal = lt.reduce((s, c) => s + c.budget, 0);
    if (ltTotal > 0) {
      total = ltTotal;
      remaining = ltTotal - lt.reduce((s, c) => s + c.spend, 0);
      source = "Orçamento das campanhas";
    }
  }

  if (total === null) return { known: false, source: "Sem dado de saldo", spend };

  remaining = Math.max(remaining, 0);
  const consumedPct = total ? (1 - remaining / total) * 100 : 100;
  const dailyRate = spend / periodDays();
  const daysLeft = dailyRate > 0 ? remaining / dailyRate : null;

  let level = "ok";
  if (remaining <= 0 || (daysLeft !== null && daysLeft <= 3)) level = "critical";
  else if (consumedPct >= SALDO_ALERTA_PCT || (daysLeft !== null && daysLeft <= SALDO_ALERTA_DIAS))
    level = "warn";

  return { known: true, total, remaining, consumedPct, dailyRate, daysLeft,
    source, asOf, spend, level };
}

// --------------------------- carregar dados -------------------------------
async function loadOverview() {
  const token = els.token.value.trim();
  if (!token) {
    setStatus("Informe o access token.", "error");
    return;
  }
  localStorage.setItem("meta_token", token);

  els.loadBtn.disabled = true;
  state.datePreset = els.period.value;
  setStatus("Buscando todos os clientes na API do Meta... (pode levar de 20 a 60 segundos)");

  try {
    const resp = await fetch(`${API_BASE}/api/overview`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ access_token: token, date_preset: state.datePreset }),
    });
    if (resp.status === 401) return logout();
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Erro ao carregar dados.");

    state.clients = data.clients;
    state.campaigns = [];
    for (const cl of data.clients) {
      for (const c of cl.campaigns || []) {
        state.campaigns.push({
          ...c, account_id: cl.account_id, client: cl.name, currency: cl.currency,
        });
      }
    }

    const erros = data.clients.filter((c) => c.error).length;
    els.accountName.textContent =
      `${data.clients.length} cliente(s) · ${state.campaigns.length} campanha(s)`;

    populateClientFilter();
    renderAll();

    els.tabs.classList.remove("hidden");
    els.dashboard.classList.remove("hidden");
    setStatus(
      `${data.clients.length} cliente(s) carregado(s).` +
        (erros ? ` ${erros} conta(s) com erro de acesso.` : ""),
      erros ? "" : "success",
    );
  } catch (err) {
    setStatus(err.message, "error");
  } finally {
    els.loadBtn.disabled = false;
  }
}

// ------------------------------ navegação ---------------------------------
function setView(view) {
  state.view = view;
  document.querySelectorAll(".tab").forEach((t) =>
    t.classList.toggle("active", t.dataset.view === view));
  document.querySelectorAll(".view").forEach((v) =>
    v.classList.toggle("hidden", v.id !== `view-${view}`));
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderAll() {
  renderOverview();
  renderClients();
  renderCampaigns();
}

// ============================ VISÃO GERAL =================================
function renderOverview() {
  const cs = state.campaigns;
  const withSpend = cs.filter((c) => c.spend > 0);
  const spend = cs.reduce((s, c) => s + c.spend, 0);
  const revenue = cs.reduce((s, c) => s + c.revenue, 0);
  const purchases = cs.reduce((s, c) => s + c.purchases, 0);
  const impressions = cs.reduce((s, c) => s + c.impressions, 0);
  const clicks = cs.reduce((s, c) => s + c.clicks, 0);
  const roas = spend ? revenue / spend : 0;
  const ctr = impressions ? (clicks / impressions) * 100 : 0;
  const activeClients = state.clients.filter((c) => c.account_status === 1).length;
  const activeCampaigns = cs.filter((c) => c.status === "ACTIVE").length;

  const cards = [
    { label: "Investido", value: money(spend) },
    { label: "Receita", value: money(revenue) },
    { label: "ROAS geral", value: roas.toFixed(2),
      cls: roas >= 2 ? "green" : roas >= 1 ? "yellow" : "red" },
    { label: "Compras", value: num(purchases) },
    { label: "Clientes ativos", value: `${activeClients}/${state.clients.length}` },
    { label: "Campanhas ativas", value: num(activeCampaigns) },
    { label: "CTR médio", value: ctr.toFixed(2) + "%" },
  ];
  els.kpis.innerHTML = cards.map((c) => `
    <div class="kpi">
      <div class="label">${c.label}</div>
      <div class="value ${c.cls || ""}">${c.value}</div>
    </div>`).join("");

  renderCritical();

  // Melhores / piores por ROAS.
  els.bestCampaigns.innerHTML = miniList(
    [...withSpend].sort((a, b) => b.roas - a.roas).slice(0, 6),
    (c) => `<span class="${roasClass(c.roas)}">${c.roas.toFixed(2)}</span>`,
    "Sem campanhas com investimento.",
  );
  els.worstCampaigns.innerHTML = miniList(
    [...withSpend].sort((a, b) => a.roas - b.roas).slice(0, 6),
    (c) => `<span class="${roasClass(c.roas)}">${c.roas.toFixed(2)}</span>`,
    "Sem campanhas com investimento.",
  );

  // Conversão: só campanhas com cliques suficientes para ter significado.
  const convBase = withSpend.filter((c) => c.clicks >= 20);
  els.bestConv.innerHTML = miniList(
    [...convBase].sort((a, b) => b.conv_rate - a.conv_rate).slice(0, 6),
    (c) => `<span class="roas-good">${c.conv_rate.toFixed(1)}%</span>`,
    "Sem campanhas com cliques suficientes.",
  );
  els.worstConv.innerHTML = miniList(
    [...convBase].sort((a, b) => a.conv_rate - b.conv_rate).slice(0, 6),
    (c) => `<span class="${c.conv_rate > 0 ? "roas-mid" : "roas-bad"}">${c.conv_rate.toFixed(1)}%</span>`,
    "Sem campanhas com cliques suficientes.",
  );

  // Campanhas paradas: pausadas que gastaram + ativas sem entrega.
  const paused = cs.filter((c) => (c.status || "").includes("PAUSED") && c.spend > 0)
    .map((c) => ({ ...c, _flag: "Pausada com gasto" }));
  const noDelivery = cs.filter((c) => c.status === "ACTIVE" && c.impressions === 0)
    .map((c) => ({ ...c, _flag: "Ativa sem entrega" }));
  const stopped = [...paused, ...noDelivery].sort((a, b) => b.spend - a.spend).slice(0, 12);
  els.stopped.innerHTML = miniList(
    stopped,
    (c) => `<span class="tag ${c._flag.startsWith("Pausada") ? "tag-paused" : "tag-other"}">${c._flag}</span>`,
    "Nenhuma campanha parada — tudo entregando. ✅",
  );

  renderInsights();
}

function miniList(campaigns, metricFn, emptyMsg) {
  if (!campaigns.length) return `<li class="mini-empty">${esc(emptyMsg)}</li>`;
  return campaigns.map((c) => `
    <li class="mini-item" data-client="${esc(c.client)}">
      <div class="mini-info">
        <div class="mini-name">${esc(c.name)}</div>
        <div class="mini-sub">${esc(c.client)} · ${money(c.spend, c.currency)}</div>
      </div>
      <div class="mini-metric">${metricFn(c)}</div>
    </li>`).join("");
}

function renderCritical() {
  const rows = state.clients.map((cl) => ({ cl, saldo: computeSaldo(cl) }));
  const criticos = rows
    .filter((r) => r.saldo.known && (r.saldo.level === "critical" || r.saldo.level === "warn"))
    .sort((a, b) => (a.saldo.daysLeft ?? 1e9) - (b.saldo.daysLeft ?? 1e9));
  const semDado = rows.filter((r) => !r.saldo.known && r.saldo.spend > 0);

  if (!criticos.length && !semDado.length) {
    els.critical.innerHTML =
      '<p class="mini-empty">Nenhum cliente em situação crítica de saldo. ✅</p>';
    return;
  }

  const cards = criticos.map(({ cl, saldo }) => {
    const dias = saldo.daysLeft === null ? "—"
      : saldo.daysLeft < 1 ? "menos de 1 dia"
      : `~${Math.floor(saldo.daysLeft)} dia(s)`;
    return `
      <div class="critical-card ${saldo.level}" data-client="${esc(cl.name)}">
        <div class="critical-head">
          <strong>${esc(cl.name)}</strong>
          <span class="saldo-badge ${saldo.level}">${saldo.level === "critical" ? "CRÍTICO" : "ATENÇÃO"}</span>
        </div>
        <div class="critical-saldo">${money(saldo.remaining, cl.currency)}</div>
        <div class="saldo-bar"><span style="width:${Math.min(saldo.consumedPct, 100)}%"></span></div>
        <div class="critical-meta">
          ${pct(saldo.consumedPct)} consumido · gasto ~${money(saldo.dailyRate, cl.currency)}/dia
          · acaba em <strong>${dias}</strong>
        </div>
        <div class="critical-meta muted">Fonte: ${esc(saldo.source)}</div>
        <button class="btn-ghost btn-saldo" data-account="${cl.account_id}">Cadastrar / ajustar saldo</button>
      </div>`;
  });

  const semDadoCard = semDado.length ? `
    <div class="critical-card unknown">
      <div class="critical-head"><strong>${semDado.length} cliente(s) sem dado de saldo</strong></div>
      <div class="critical-meta">
        Têm gasto no período mas nenhum saldo informado, limite de conta ou orçamento total.
        Cadastre o saldo para acompanhar: ${esc(semDado.map((r) => r.cl.name).slice(0, 6).join(", "))}.
      </div>
    </div>` : "";

  els.critical.innerHTML = cards.join("") + semDadoCard;
}

function renderInsights() {
  const cs = state.campaigns;
  const withSpend = cs.filter((c) => c.spend > 0);
  const out = [];
  if (!withSpend.length) {
    els.insights.innerHTML = '<li class="mini-empty">Nenhuma campanha com entrega no período.</li>';
    return;
  }
  const spend = withSpend.reduce((s, c) => s + c.spend, 0);
  const revenue = withSpend.reduce((s, c) => s + c.revenue, 0);
  const noConv = withSpend.filter((c) => c.purchases === 0);
  const low = withSpend.filter((c) => c.roas > 0 && c.roas < 1);
  const scalable = withSpend.filter((c) => c.roas >= 3 && c.purchases > 0);

  out.push(`💰 ${money(spend)} investidos · ROAS geral ${(revenue / spend || 0).toFixed(2)}.`);
  if (noConv.length) {
    const w = noConv.reduce((s, c) => s + c.spend, 0);
    out.push(`🚫 ${noConv.length} campanha(s) gastaram ${money(w)} sem registrar compras.`);
  }
  if (low.length) {
    out.push(`⚠️ ${low.length} campanha(s) com ROAS abaixo de 1 — revisar criativo/público.`);
  }
  if (scalable.length) {
    out.push(`🚀 ${scalable.length} campanha(s) com ROAS ≥ 3 — candidatas a escalar.`);
  }
  els.insights.innerHTML = out.map((i) => `<li class="mini-item"><div class="mini-info">${esc(i)}</div></li>`).join("");
}

// ============================== CLIENTES ==================================
function renderClients() {
  if (!state.clients.length) {
    els.clientsBody.innerHTML = '<tr class="empty-row"><td colspan="10">Nenhum cliente.</td></tr>';
    return;
  }
  const rows = state.clients
    .map((cl) => ({ cl, saldo: computeSaldo(cl) }))
    .sort((a, b) => b.cl.summary.total_spend - a.cl.summary.total_spend);

  els.clientsBody.innerHTML = rows.map(({ cl, saldo }) => {
    const s = cl.summary;
    const saldoCell = saldo.known
      ? `<div class="saldo-cell">
           <div class="saldo-value ${saldo.level}">${money(saldo.remaining, cl.currency)}</div>
           <div class="saldo-bar mini"><span style="width:${Math.min(saldo.consumedPct, 100)}%"></span></div>
         </div>`
      : '<span class="muted">—</span>';
    const err = cl.error
      ? `<div class="row-error">⚠️ ${esc(cl.error)}</div>` : "";
    return `
      <tr>
        <td class="client-cell" data-client="${esc(cl.name)}">
          ${esc(cl.name)}${err}
        </td>
        <td>${accountStatusLabel(cl.account_status)}</td>
        <td>${num(s.total_campaigns)} <small>${num(s.active_campaigns)} ativas</small></td>
        <td>${money(s.total_spend, cl.currency)}</td>
        <td>${money(s.total_revenue, cl.currency)}</td>
        <td class="${roasClass(s.roas)}">${s.roas.toFixed(2)}</td>
        <td>${num(s.total_purchases)}</td>
        <td>${saldoCell}</td>
        <td><small>${esc(saldo.source)}</small></td>
        <td><button class="btn-ghost btn-saldo" data-account="${cl.account_id}">Saldo</button></td>
      </tr>`;
  }).join("");
}

// ============================= CAMPANHAS ==================================
function populateClientFilter() {
  const clients = [...new Set(state.clients.map((c) => c.name))].sort();
  els.filterClient.innerHTML =
    '<option value="ALL">Todos os clientes</option>' +
    clients.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
}

function getFilteredCampaigns() {
  const status = els.filterStatus.value;
  const client = els.filterClient.value;
  const search = els.filterSearch.value.trim().toLowerCase();
  return state.campaigns.filter((c) => {
    if (status === "ACTIVE" && c.status !== "ACTIVE") return false;
    if (status === "PAUSED" && !(c.status || "").includes("PAUSED")) return false;
    if (client !== "ALL" && c.client !== client) return false;
    if (search && !c.name.toLowerCase().includes(search)) return false;
    return true;
  });
}

function renderCampaigns() {
  const campaigns = getFilteredCampaigns();
  els.filterCount.textContent =
    `${campaigns.length} de ${state.campaigns.length} campanhas`;

  if (!campaigns.length) {
    els.tableBody.innerHTML =
      '<tr class="empty-row"><td colspan="14">Nenhuma campanha para os filtros selecionados.</td></tr>';
    return;
  }
  const ordered = [...campaigns].sort((a, b) => b.spend - a.spend);
  els.tableBody.innerHTML = ordered.map((c) => `
    <tr>
      <td>${esc(c.name)}</td>
      <td>${esc(c.client)}</td>
      <td>${statusTag(c.status)}</td>
      <td>${c.budget ? money(c.budget, c.currency) + " <small>" + c.budget_type + "</small>" : "—"}</td>
      <td>${money(c.spend, c.currency)}</td>
      <td>${num(c.impressions)}</td>
      <td>${num(c.clicks)}</td>
      <td>${c.ctr.toFixed(2)}%</td>
      <td>${c.conv_rate.toFixed(1)}%</td>
      <td>${num(c.results)} <small>${esc(c.results_label)}</small></td>
      <td>${num(c.purchases)}</td>
      <td>${money(c.revenue, c.currency)}</td>
      <td class="${roasClass(c.roas)}">${c.roas.toFixed(2)}</td>
      <td>${c.cpa ? money(c.cpa, c.currency) : "—"}</td>
    </tr>`).join("");
}

// =========================== modal de saldo ===============================
function openSaldoModal(accountId) {
  const client = state.clients.find((c) => c.account_id === accountId);
  if (!client) return;
  state.saldoEditing = accountId;
  els.modalTitle.textContent = `Saldo — ${client.name}`;
  const manual = state.manualSaldo[accountId];
  els.saldoValor.value = manual ? manual.valor : "";
  els.saldoData.value = manual && manual.data ? manual.data : new Date().toISOString().slice(0, 10);
  els.modal.classList.remove("hidden");
  els.saldoValor.focus();
}

function closeSaldoModal() {
  els.modal.classList.add("hidden");
  state.saldoEditing = null;
}

function saveSaldo() {
  const id = state.saldoEditing;
  if (!id) return;
  const valor = parseFloat(els.saldoValor.value);
  if (!valor || valor <= 0) {
    els.saldoValor.focus();
    return;
  }
  state.manualSaldo[id] = { valor, data: els.saldoData.value || "" };
  persistSaldo();
  closeSaldoModal();
  renderAll();
}

function clearSaldo() {
  const id = state.saldoEditing;
  if (id) {
    delete state.manualSaldo[id];
    persistSaldo();
  }
  closeSaldoModal();
  renderAll();
}

function persistSaldo() {
  localStorage.setItem("meta_saldo", JSON.stringify(state.manualSaldo));
}

// --------------------------- análise / IA ---------------------------------
function renderMarkdown(text) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  let html = "", list = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) { if (list) { html += "</ul>"; list = false; } continue; }
    if (/^#{1,4}\s/.test(line)) {
      if (list) { html += "</ul>"; list = false; }
      html += `<h3>${inline(line.replace(/^#{1,4}\s/, ""))}</h3>`;
    } else if (/^[-*]\s/.test(line)) {
      if (!list) { html += "<ul>"; list = true; }
      html += `<li>${inline(line.replace(/^[-*]\s/, ""))}</li>`;
    } else {
      if (list) { html += "</ul>"; list = false; }
      html += `<p>${inline(line)}</p>`;
    }
  }
  if (list) html += "</ul>";
  return html;
}

async function askQuestion() {
  const question = els.question.value.trim();
  if (!question) return;
  if (!state.campaigns.length) {
    setStatus("Carregue os clientes antes de fazer perguntas.", "error");
    return;
  }
  els.answer.classList.remove("hidden");
  els.answer.innerHTML = '<p class="loading">Analisando...</p>';
  els.askBtn.disabled = true;
  try {
    const resp = await fetch(`${API_BASE}/api/analyze`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ question, campaigns: state.campaigns, currency: "BRL" }),
    });
    if (resp.status === 401) return logout();
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Erro na análise.");
    const warn = data.warning ? `<p class="warn">⚠️ ${esc(data.warning)}</p>` : "";
    els.answer.innerHTML = warn + renderMarkdown(data.answer);
    setBadge(data.source);
  } catch (err) {
    els.answer.innerHTML = `<p class="warn">${esc(err.message)}</p>`;
  } finally {
    els.askBtn.disabled = false;
  }
}

function setBadge(source) {
  if (source === "ai") {
    els.aiBadge.textContent = "IA (Claude)";
    els.aiBadge.className = "badge ai";
  } else {
    els.aiBadge.textContent = "Análise local";
    els.aiBadge.className = "badge local";
  }
}

// Vai para a aba Campanhas filtrando por um cliente.
function goToClientCampaigns(clientName) {
  els.filterClient.value = clientName;
  els.filterStatus.value = "ALL";
  renderCampaigns();
  setView("campaigns");
}

// ------------------------------- eventos ----------------------------------
els.loadBtn.addEventListener("click", loadOverview);
els.askBtn.addEventListener("click", askQuestion);
els.tabs.addEventListener("click", (e) => {
  const tab = e.target.closest(".tab");
  if (tab) setView(tab.dataset.view);
});
[els.filterStatus, els.filterClient].forEach((el) =>
  el.addEventListener("change", renderCampaigns));
els.filterSearch.addEventListener("input", renderCampaigns);
els.question.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) askQuestion();
});
document.querySelectorAll(".chip").forEach((chip) =>
  chip.addEventListener("click", () => {
    els.question.value = chip.dataset.q;
    askQuestion();
  }));

// Clique em botão de saldo (delegação — vale para Críticos e Clientes).
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".btn-saldo");
  if (btn) { openSaldoModal(btn.dataset.account); return; }
  const cell = e.target.closest(".client-cell, .mini-item, .critical-card");
  if (cell && cell.dataset.client) goToClientCampaigns(cell.dataset.client);
});

els.saldoSave.addEventListener("click", saveSaldo);
els.saldoCancel.addEventListener("click", closeSaldoModal);
els.saldoClear.addEventListener("click", clearSaldo);
els.modal.addEventListener("click", (e) => {
  if (e.target === els.modal) closeSaldoModal();
});
els.saldoValor.addEventListener("keydown", (e) => {
  if (e.key === "Enter") saveSaldo();
});

els.logoutBtn.addEventListener("click", logout);

// --------------------------- estado inicial -------------------------------
els.token.value = localStorage.getItem("meta_token") || "";
try {
  state.manualSaldo = JSON.parse(localStorage.getItem("meta_saldo") || "{}");
} catch { state.manualSaldo = {}; }

// Confirma com o backend se o JWT ainda é válido e mostra o usuário logado.
fetch(`${API_BASE}/api/auth/me`, { headers: authHeaders() })
  .then((r) => {
    if (!r.ok) throw new Error("unauthorized");
    return r.json();
  })
  .then((u) => { els.userName.textContent = u.name || u.email || ""; })
  .catch(() => logout());

fetch(`${API_BASE}/api/health`)
  .then((r) => r.json())
  .then((h) => setBadge(h.ai_enabled ? "ai" : "local"))
  .catch(() => setBadge("local"));
