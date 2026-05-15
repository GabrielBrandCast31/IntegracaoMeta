"use strict";

// URL base do backend (FastAPI rodando na porta 8000).
const API_BASE = "http://localhost:8000";

// Conta de anúncios padrão (pode ser trocada no campo).
const DEFAULT_ACCOUNT = "2482818318542669";

const state = {
  campaigns: [],   // todas as campanhas carregadas
  account: { currency: "BRL", name: "" },
};

// ----------------------------- atalhos de DOM -----------------------------
const $ = (id) => document.getElementById(id);
const els = {
  token: $("token"), account: $("account"), period: $("period"),
  loadBtn: $("load-btn"), status: $("status-msg"), dashboard: $("dashboard"),
  kpis: $("kpis"), filterStatus: $("filter-status"), filterClient: $("filter-client"),
  filterSearch: $("filter-search"), filterCount: $("filter-count"),
  tableBody: document.querySelector("#campaigns-table tbody"),
  insights: $("insights-list"), accountName: $("account-name"),
  question: $("question"), askBtn: $("ask-btn"), answer: $("answer"),
  aiBadge: $("ai-badge"),
};

// ------------------------------ formatação --------------------------------
function money(v) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency", currency: state.account.currency || "BRL",
  }).format(v || 0);
}
function num(v) {
  return new Intl.NumberFormat("pt-BR").format(Math.round(v || 0));
}
function roasClass(r) {
  if (r >= 2) return "roas-good";
  if (r >= 1) return "roas-mid";
  return "roas-bad";
}
function statusTag(status) {
  if (status === "ACTIVE") return '<span class="tag tag-active">Ativa</span>';
  if (status.includes("PAUSED")) return '<span class="tag tag-paused">Pausada</span>';
  const label = { ARCHIVED: "Arquivada", DELETED: "Excluída", IN_PROCESS: "Processando",
    WITH_ISSUES: "Com problemas" }[status] || status;
  return `<span class="tag tag-other">${label}</span>`;
}

function setStatus(msg, type) {
  els.status.textContent = msg || "";
  els.status.className = "status-msg" + (type ? " " + type : "");
}

// --------------------------- carregar dashboard ---------------------------
async function loadDashboard() {
  const token = els.token.value.trim();
  const account = els.account.value.trim();
  if (!token || !account) {
    setStatus("Informe o access token e o ID da conta de anúncios.", "error");
    return;
  }

  // Persiste no navegador para a próxima visita (apenas localmente).
  localStorage.setItem("meta_token", token);
  localStorage.setItem("meta_account", account);

  els.loadBtn.disabled = true;
  setStatus("Buscando campanhas na API do Meta...");

  try {
    const resp = await fetch(`${API_BASE}/api/dashboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        access_token: token, account_id: account, date_preset: els.period.value,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Erro ao carregar dados.");

    state.campaigns = data.campaigns;
    state.account = data.account;
    els.accountName.textContent = data.account.name
      ? `${data.account.name} · ${data.account.id}` : "";

    populateClientFilter();
    renderInsights(data.insights);
    renderAll();

    els.dashboard.classList.remove("hidden");
    setStatus(`${data.campaigns.length} campanha(s) carregada(s).`, "success");
  } catch (err) {
    setStatus(err.message, "error");
  } finally {
    els.loadBtn.disabled = false;
  }
}

// ------------------------------- filtros ----------------------------------
function populateClientFilter() {
  const clients = [...new Set(state.campaigns.map((c) => c.client))].sort();
  els.filterClient.innerHTML =
    '<option value="ALL">Todos os clientes</option>' +
    clients.map((c) => `<option value="${c}">${c}</option>`).join("");
}

function getFiltered() {
  const status = els.filterStatus.value;
  const client = els.filterClient.value;
  const search = els.filterSearch.value.trim().toLowerCase();

  return state.campaigns.filter((c) => {
    if (status === "ACTIVE" && c.status !== "ACTIVE") return false;
    if (status === "PAUSED" && !c.status.includes("PAUSED")) return false;
    if (client !== "ALL" && c.client !== client) return false;
    if (search && !c.name.toLowerCase().includes(search)) return false;
    return true;
  });
}

// ------------------------------- render -----------------------------------
function renderAll() {
  const filtered = getFiltered();
  renderKPIs(filtered);
  renderTable(filtered);
  els.filterCount.textContent =
    `${filtered.length} de ${state.campaigns.length} campanhas`;
}

function renderKPIs(campaigns) {
  const spend = campaigns.reduce((s, c) => s + c.spend, 0);
  const revenue = campaigns.reduce((s, c) => s + c.revenue, 0);
  const purchases = campaigns.reduce((s, c) => s + c.purchases, 0);
  const impressions = campaigns.reduce((s, c) => s + c.impressions, 0);
  const clicks = campaigns.reduce((s, c) => s + c.clicks, 0);
  const roas = spend ? revenue / spend : 0;
  const ctr = impressions ? (clicks / impressions) * 100 : 0;
  const active = campaigns.filter((c) => c.status === "ACTIVE").length;

  const cards = [
    { label: "Investido", value: money(spend) },
    { label: "Receita", value: money(revenue) },
    { label: "ROAS", value: roas.toFixed(2),
      cls: roas >= 2 ? "green" : roas >= 1 ? "yellow" : "red" },
    { label: "Compras", value: num(purchases) },
    { label: "Campanhas ativas", value: num(active) },
    { label: "CTR médio", value: ctr.toFixed(2) + "%" },
  ];
  els.kpis.innerHTML = cards.map((c) => `
    <div class="kpi">
      <div class="label">${c.label}</div>
      <div class="value ${c.cls || ""}">${c.value}</div>
    </div>`).join("");
}

function renderTable(campaigns) {
  if (!campaigns.length) {
    els.tableBody.innerHTML =
      '<tr class="empty-row"><td colspan="14">Nenhuma campanha para os filtros selecionados.</td></tr>';
    return;
  }
  const ordered = [...campaigns].sort((a, b) => b.spend - a.spend);
  els.tableBody.innerHTML = ordered.map((c) => `
    <tr>
      <td>${c.name}</td>
      <td>${c.client}</td>
      <td>${statusTag(c.status)}</td>
      <td>${c.budget ? money(c.budget) + " <small>" + c.budget_type + "</small>" : "—"}</td>
      <td>${money(c.spend)}</td>
      <td>${num(c.impressions)}</td>
      <td>${num(c.clicks)}</td>
      <td>${c.ctr.toFixed(2)}%</td>
      <td>${money(c.cpc)}</td>
      <td>${num(c.results)} <small>${c.results_label}</small></td>
      <td>${num(c.purchases)}</td>
      <td>${money(c.revenue)}</td>
      <td class="${roasClass(c.roas)}">${c.roas.toFixed(2)}</td>
      <td>${c.cpa ? money(c.cpa) : "—"}</td>
    </tr>`).join("");
}

function renderInsights(insights) {
  els.insights.innerHTML = (insights || [])
    .map((i) => `<li>${i}</li>`).join("") || "<li>Sem insights.</li>";
}

// --------------------------- análise / perguntas --------------------------
// Renderizador de Markdown mínimo (negrito, títulos, listas, parágrafos).
function renderMarkdown(text) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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
    setStatus("Carregue as campanhas antes de fazer perguntas.", "error");
    return;
  }

  const filtered = getFiltered();
  els.answer.classList.remove("hidden");
  els.answer.innerHTML = '<p class="loading">Analisando...</p>';
  els.askBtn.disabled = true;

  try {
    const resp = await fetch(`${API_BASE}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question, campaigns: filtered, currency: state.account.currency || "BRL",
      }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Erro na análise.");

    const warn = data.warning ? `<p class="warn">⚠️ ${data.warning}</p>` : "";
    els.answer.innerHTML = warn + renderMarkdown(data.answer);
    setBadge(data.source);
  } catch (err) {
    els.answer.innerHTML = `<p class="warn">${err.message}</p>`;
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

// ------------------------------- eventos ----------------------------------
els.loadBtn.addEventListener("click", loadDashboard);
els.askBtn.addEventListener("click", askQuestion);
[els.filterStatus, els.filterClient].forEach((el) =>
  el.addEventListener("change", renderAll));
els.filterSearch.addEventListener("input", renderAll);
els.question.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) askQuestion();
});
document.querySelectorAll(".chip").forEach((chip) =>
  chip.addEventListener("click", () => {
    els.question.value = chip.dataset.q;
    askQuestion();
  }));

// --------------------------- estado inicial -------------------------------
els.account.value = localStorage.getItem("meta_account") || DEFAULT_ACCOUNT;
els.token.value = localStorage.getItem("meta_token") || "";

// Verifica se a IA está habilitada no backend.
fetch(`${API_BASE}/api/health`)
  .then((r) => r.json())
  .then((h) => setBadge(h.ai_enabled ? "ai" : "local"))
  .catch(() => setBadge("local"));
