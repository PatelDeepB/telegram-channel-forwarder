const byId = (id) => document.getElementById(id);

function splitKeywords(value) {
  return value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

/** Manages the Create/Edit Route modal form lifecycle. */
export function createRouteModalController({ apiRequest, showToast, onSaved }) {
  let editingRouteId = null;

  const openModal = (config = null) => {
    editingRouteId = config ? config.id : null;
    byId("modal-title").textContent = config ? "Edit Forwarding Route" : "Create Forwarding Route";
    byId("route-id").disabled = Boolean(config);
    byId("route-name").value = config ? config.name : "";
    byId("route-id").value = config ? config.id : "";
    byId("route-source").value = config ? String(config.sourceChat) : "";
    byId("route-target").value = config ? String(config.targetChat) : "me";
    byId("route-mode").value = config ? config.forwardMode : "forward";
    byId("route-delay").value = config ? String(config.forwardDelayMs) : "1500";
    byId("route-batch-size").value = config ? String(config.maxBatchSize) : "10";
    byId("route-backfill-limit").value = config ? String(config.backfillLimit) : "50";
    byId("route-include-keywords").value = config ? config.filter.includeKeywords.join(", ") : "";
    byId("route-exclude-keywords").value = config ? config.filter.excludeKeywords.join(", ") : "";
    byId("route-include-text").checked = config ? config.filter.includeText : true;
    byId("route-skip-forwarded").checked = config ? config.filter.skipForwarded : false;
    byId("route-backfill").checked = config ? config.shouldBackfillExisting : false;
    byId("route-dry-run").checked = config ? config.isDryRun : false;
    byId("route-enabled").checked = config ? config.enabled : true;

    const selectedMedia = new Set(config ? config.filter.includeMediaTypes : []);
    for (const checkbox of byId("media-chips").querySelectorAll("input[type=checkbox]")) {
      checkbox.checked = selectedMedia.has(checkbox.value);
    }
    byId("route-dialog").showModal();
  };

  byId("close-modal-btn").addEventListener("click", () => byId("route-dialog").close());
  byId("cancel-route-btn").addEventListener("click", () => byId("route-dialog").close());
  byId("route-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const mediaTypes = [...byId("media-chips").querySelectorAll("input:checked")].map((box) => box.value);
    const payload = {
      id: byId("route-id").value.trim(),
      name: byId("route-name").value.trim(),
      sourceChat: byId("route-source").value.trim(),
      targetChat: byId("route-target").value.trim(),
      forwardMode: byId("route-mode").value,
      forwardDelayMs: Number.parseInt(byId("route-delay").value, 10),
      maxBatchSize: Number.parseInt(byId("route-batch-size").value, 10),
      backfillLimit: Number.parseInt(byId("route-backfill-limit").value, 10),
      shouldBackfillExisting: byId("route-backfill").checked,
      isDryRun: byId("route-dry-run").checked,
      enabled: byId("route-enabled").checked,
      filter: {
        includeText: byId("route-include-text").checked,
        includeMediaTypes: mediaTypes,
        includeKeywords: splitKeywords(byId("route-include-keywords").value),
        excludeKeywords: splitKeywords(byId("route-exclude-keywords").value),
        skipForwarded: byId("route-skip-forwarded").checked,
      },
    };
    try {
      const targetUrl = editingRouteId ? `/api/v1/routes/${editingRouteId}` : "/api/v1/routes";
      const method = editingRouteId ? "PUT" : "POST";
      await apiRequest(targetUrl, { method, body: JSON.stringify(payload) });
      showToast(editingRouteId ? "Route updated" : "Route created");
      byId("route-dialog").close();
      await onSaved();
    } catch (error) {
      showToast(error.message, true);
    }
  });

  return { openModal };
}
