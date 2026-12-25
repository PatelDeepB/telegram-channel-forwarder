import { bindAuthControls, renderAuthStatus } from "/auth.js";
import { createRouteModalController } from "/modal.js";

const POLL_INTERVAL_MS = 2500;
const byId = (id) => document.getElementById(id);

function showToast(message, isError = false) {
  const node = document.createElement("div");
  node.className = isError ? "toast toast-error" : "toast";
  node.textContent = message;
  byId("toast-region").appendChild(node);
  setTimeout(() => node.remove(), 4000);
}

async function apiRequest(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function makeElement(tag, className, textContent) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (textContent !== undefined) element.textContent = textContent;
  return element;
}

function createActionButton(label, className, onClick) {
  const button = makeElement("button", className, label);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

function stateBadgeClass(state) {
  if (state === "listening" || state === "backfilling") return "pill pill-ok";
  if (state === "paused" || state === "starting") return "pill pill-warn";
  if (state === "error") return "pill pill-err";
  return "pill pill-muted";
}

function renderRouteCard(item, openModal) {
  const { config, status } = item;
  const card = makeElement("article", "route-card");
  const top = makeElement("div", "route-card-top");
  const headingWrap = document.createElement("div");
  headingWrap.appendChild(makeElement("h3", "", config.name));
  headingWrap.appendChild(makeElement("div", "route-flow", `${config.sourceChat}  ->  ${config.targetChat}`));
  top.append(headingWrap, makeElement("span", stateBadgeClass(status.state), status.state));
  card.appendChild(top);

  const meta = makeElement("div", "route-meta");
  meta.appendChild(makeElement("span", "tag", config.forwardMode === "copy" ? "Clean Copy" : "Forward"));
  if (config.isDryRun) meta.appendChild(makeElement("span", "tag", "Dry Run"));
  if (config.filter.includeMediaTypes.length > 0) {
    meta.appendChild(makeElement("span", "tag", `Media: ${config.filter.includeMediaTypes.join(", ")}`));
  } else {
    meta.appendChild(makeElement("span", "tag", config.filter.includeText ? "All Messages" : "Media Only"));
  }
  if (config.filter.skipForwarded) meta.appendChild(makeElement("span", "tag", "Original Only"));
  meta.appendChild(makeElement("span", "tag", `Delay: ${config.forwardDelayMs}ms`));
  card.appendChild(meta);

  const stats = makeElement("div", "route-stats");
  const fwd = document.createElement("span");
  fwd.append("Forwarded: ", makeElement("strong", "", String(status.forwardedCount)));
  const skip = document.createElement("span");
  skip.append("Skipped: ", makeElement("strong", "", String(status.skippedCount)));
  const cursor = document.createElement("span");
  cursor.append("Last ID: ", makeElement("strong", "", String(status.lastMessageId)));
  stats.append(fwd, skip, cursor);
  card.appendChild(stats);

  const actions = makeElement("div", "btn-row");
  const isActive = status.state === "listening" || status.state === "backfilling" || status.state === "starting";
  if (isActive) {
    actions.appendChild(createActionButton("Pause", "btn btn-secondary", () => triggerRouteAction(config.id, "pause")));
    actions.appendChild(createActionButton("Stop", "btn btn-ghost", () => triggerRouteAction(config.id, "stop")));
  } else if (status.state === "paused") {
    actions.appendChild(createActionButton("Resume", "btn btn-primary", () => triggerRouteAction(config.id, "resume")));
    actions.appendChild(createActionButton("Stop", "btn btn-ghost", () => triggerRouteAction(config.id, "stop")));
  } else {
    actions.appendChild(createActionButton("Start", "btn btn-primary", () => triggerRouteAction(config.id, "start")));
  }
  actions.appendChild(createActionButton("Test Last 2", "btn btn-secondary", () => testRoute(config.id)));
  actions.appendChild(createActionButton("Edit", "btn btn-ghost", () => openModal(config)));
  actions.appendChild(createActionButton("Reset", "btn btn-ghost", () => resetRoute(config.id)));
  actions.appendChild(createActionButton("Delete", "btn btn-danger-outline", () => deleteRoute(config.id)));
  card.appendChild(actions);
  return card;
}

function renderRoutes(routes, openModal) {
  const container = byId("routes-list");
  container.replaceChildren();
  let totalForwarded = 0;
  let totalSkipped = 0;
  for (const item of routes) {
    totalForwarded += item.status.forwardedCount;
    totalSkipped += item.status.skippedCount;
  }
  byId("stat-forwarded").textContent = String(totalForwarded);
  byId("stat-skipped").textContent = String(totalSkipped);

  if (routes.length === 0) {
    container.appendChild(makeElement("p", "hint", "No routes yet. Click + New Route to create your first forwarding rule."));
    return;
  }
  for (const item of routes) {
    container.appendChild(renderRouteCard(item, openModal));
  }
}

function renderLogs(logs) {
  const filterLevel = byId("log-level-filter").value;
  const container = byId("logs-list");
  container.replaceChildren();
  const visible = filterLevel === "ALL" ? logs : logs.filter((entry) => entry.level === filterLevel);
  if (visible.length === 0) {
    container.appendChild(makeElement("div", "hint", "No log entries yet."));
    return;
  }
  for (const entry of visible) {
    const row = makeElement("div", "log-row");
    row.appendChild(makeElement("span", "log-time", new Date(entry.timestamp).toLocaleTimeString()));
    row.appendChild(makeElement("span", `log-level-${entry.level}`, entry.level));
    row.appendChild(makeElement("span", "", entry.message));
    if (entry.context && Object.keys(entry.context).length > 0) {
      row.appendChild(makeElement("span", "log-ctx", JSON.stringify(entry.context)));
    }
    container.appendChild(row);
  }
}

async function refreshAll() {
  try {
    const [statusData, logsData] = await Promise.all([
      apiRequest("/api/v1/status"),
      apiRequest("/api/v1/logs?limit=100"),
    ]);
    byId("stat-active").textContent = String(statusData.activeRouteCount);
    renderAuthStatus(statusData.auth);
    renderRoutes(statusData.routes, routeModal.openModal);
    renderLogs(logsData.logs);
  } catch (error) {
    showToast(error.message, true);
  }
}

async function refreshChats() {
  try {
    const data = await apiRequest("/api/v1/chats");
    const datalist = byId("chats-datalist");
    datalist.replaceChildren();
    for (const chat of data.chats) {
      const option = document.createElement("option");
      option.value = chat.username || chat.id;
      option.label = `${chat.title} (${chat.kind})`;
      datalist.appendChild(option);
    }
    showToast(`Loaded ${data.chats.length} chats for picker`);
  } catch (error) {
    showToast(error.message, true);
  }
}

async function triggerRouteAction(routeId, action) {
  try {
    await apiRequest(`/api/v1/routes/${routeId}/${action}`, { method: "POST", body: "{}" });
    showToast(`Route "${routeId}": ${action} done`);
    await refreshAll();
  } catch (error) {
    showToast(error.message, true);
  }
}

async function testRoute(routeId) {
  try {
    const result = await apiRequest(`/api/v1/routes/${routeId}/test`, {
      method: "POST",
      body: JSON.stringify({ count: 2 }),
    });
    const modeLabel = result.isDryRun ? "Dry run" : "Forwarded";
    showToast(`${modeLabel} test IDs: ${result.selectedMessageIds.join(", ") || "none"}`);
    await refreshAll();
  } catch (error) {
    showToast(error.message, true);
  }
}

async function resetRoute(routeId) {
  try {
    await apiRequest(`/api/v1/routes/${routeId}/reset-checkpoint`, { method: "POST", body: "{}" });
    showToast(`Checkpoint reset for "${routeId}"`);
    await refreshAll();
  } catch (error) {
    showToast(error.message, true);
  }
}

async function deleteRoute(routeId) {
  try {
    await apiRequest(`/api/v1/routes/${routeId}`, { method: "DELETE" });
    showToast(`Deleted route "${routeId}"`);
    await refreshAll();
  } catch (error) {
    showToast(error.message, true);
  }
}

const routeModal = createRouteModalController({ apiRequest, showToast, onSaved: refreshAll });
bindAuthControls({ apiRequest, showToast, refreshAll, refreshChats });
byId("new-route-btn").addEventListener("click", () => routeModal.openModal(null));
byId("log-level-filter").addEventListener("change", refreshAll);
byId("clear-logs-btn").addEventListener("click", async () => {
  await apiRequest("/api/v1/logs/clear", { method: "POST", body: "{}" });
  await refreshAll();
});

await refreshAll();
await refreshChats().catch(() => undefined);
setInterval(refreshAll, POLL_INTERVAL_MS);
