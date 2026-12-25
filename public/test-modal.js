const byId = (id) => document.getElementById(id);

function makeElement(tag, className, textContent) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (textContent !== undefined) element.textContent = textContent;
  return element;
}

function renderTestItems(container, items) {
  container.replaceChildren();
  if (!items || items.length === 0) {
    container.appendChild(makeElement("p", "hint", "No recent messages were found in the source chat."));
    return;
  }

  for (const item of items) {
    const row = makeElement("article", "test-row");
    const top = makeElement("div", "test-row-top");
    const idAndMedia = makeElement("div", "btn-row");
    idAndMedia.append(
      makeElement("strong", "", `#${item.id}`),
      makeElement("span", "tag", item.mediaKind === "none" ? "text" : item.mediaKind),
    );
    const statusPill = item.willForward
      ? makeElement("span", "pill pill-ok", "match")
      : makeElement("span", "pill pill-warn", `skip: ${item.skipReason || "filtered"}`);
    top.append(idAndMedia, statusPill);
    row.appendChild(top);

    const timeLabel = item.dateEpochSeconds
      ? new Date(item.dateEpochSeconds * 1000).toLocaleString()
      : "Unknown time";
    row.appendChild(makeElement("div", "hint", `${timeLabel} | ${item.previewText || "(media message without caption)"}`));
    container.appendChild(row);
  }
}

/** Manages the interactive Test Studio modal (preview, real send, and target ping). */
export function createTestModalController({ apiRequest, showToast, onAfterChange }) {
  let activeRoute = null;

  const openModal = (config) => {
    activeRoute = config;
    byId("test-modal-title").textContent = `Test Route: ${config.name}`;
    byId("test-modal-sub").textContent = `${config.sourceChat}  ->  ${config.targetChat} (${config.forwardMode})`;
    byId("test-dry-run-banner").classList.toggle("hidden", !config.isDryRun);
    byId("test-summary").textContent =
      "Click Preview to inspect matching messages safely, Forward Now to send immediately, or Ping Target to check destination permissions.";
    byId("test-results-list").replaceChildren();
    byId("test-dialog").showModal();
  };

  const runTest = async (dryRun) => {
    if (!activeRoute) return;
    const count = Number.parseInt(byId("test-count-select").value, 10) || 2;
    const summaryEl = byId("test-summary");
    summaryEl.textContent = dryRun ? "Scanning recent messages..." : `Sending last ${count} matching messages...`;
    try {
      const result = await apiRequest(`/api/v1/routes/${activeRoute.id}/test`, {
        method: "POST",
        body: JSON.stringify({ count, dryRun }),
      });
      const protectionText = result.isSourceProtected ? " | Source restricts forwarding!" : "";
      summaryEl.textContent = dryRun
        ? `Preview complete: matched IDs [${result.selectedMessageIds.join(", ") || "none"}], skipped ${result.skippedCount}${protectionText}.`
        : `Sent ${result.forwardedCount} message(s): [${result.selectedMessageIds.join(", ") || "none"}], skipped ${result.skippedCount}${protectionText}.`;
      renderTestItems(byId("test-results-list"), result.items);
      showToast(dryRun ? "Preview ready" : `Forwarded ${result.forwardedCount} test message(s)`);
      if (!dryRun) await onAfterChange();
    } catch (error) {
      summaryEl.textContent = `Test failed: ${error.message}`;
      showToast(error.message, true);
    }
  };

  byId("close-test-modal-btn").addEventListener("click", () => byId("test-dialog").close());
  byId("test-preview-btn").addEventListener("click", () => void runTest(true));
  byId("test-send-btn").addEventListener("click", () => void runTest(false));
  byId("test-ping-btn").addEventListener("click", async () => {
    if (!activeRoute) return;
    try {
      const result = await apiRequest(`/api/v1/routes/${activeRoute.id}/ping`, { method: "POST", body: "{}" });
      byId("test-summary").textContent = `Target ping sent successfully to ${result.targetChat}.`;
      showToast(`Ping sent to ${result.targetChat}`);
    } catch (error) {
      byId("test-summary").textContent = `Target ping failed: ${error.message}`;
      showToast(error.message, true);
    }
  });

  return { openModal };
}
