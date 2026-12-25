import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";

import { createDashboardServer } from "../src/dashboard-http.js";
import { LogBuffer } from "../src/log-buffer.js";
import { createLogger } from "../src/logger.js";
import { RouteManager } from "../src/route-manager.js";

describe("dashboard HTTP API", () => {
  it("should serve health, demo routes, and reject cross-origin mutations", async () => {
    // Arrange
    const logBuffer = new LogBuffer(50);
    const logger = createLogger("error", (entry) => logBuffer.push(entry));
    const routeManager = new RouteManager({
      routesFile: "data/unused.json",
      authService: null,
      logger,
      isDemoMode: true,
    });
    await routeManager.initialize();

    const server = createDashboardServer({
      publicDir: path.resolve("public"),
      routeManager,
      authService: null,
      logBuffer,
      isDemoMode: true,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      // Act
      const healthRes = await fetch(`${baseUrl}/health`);
      const healthJson = (await healthRes.json()) as { status: string; demoMode: boolean };
      const csrfRes = await fetch(`${baseUrl}/api/v1/routes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example",
        },
        body: "{}",
      });
      const statusRes = await fetch(`${baseUrl}/api/v1/status`);
      const statusJson = (await statusRes.json()) as { routes: unknown[] };
      const previewRes = await fetch(`${baseUrl}/api/v1/routes/telegram-news-to-saved/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ count: 2, dryRun: true }),
      });
      const previewJson = (await previewRes.json()) as {
        isDryRun: boolean;
        items: unknown[];
        forwardedCount: number;
      };
      const pingRes = await fetch(`${baseUrl}/api/v1/routes/telegram-news-to-saved/ping`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const pingJson = (await pingRes.json()) as { sent: boolean };

      // Assert
      assert.equal(healthRes.status, 200);
      assert.equal(healthJson.status, "ok");
      assert.equal(healthJson.demoMode, true);
      assert.equal(csrfRes.status, 403);
      assert.equal(statusJson.routes.length, 2);
      assert.equal(previewRes.status, 200);
      assert.equal(previewJson.isDryRun, true);
      assert.equal(previewJson.forwardedCount, 0);
      assert.ok(previewJson.items.length > 0);
      assert.equal(pingRes.status, 200);
      assert.equal(pingJson.sent, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
