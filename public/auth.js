const byId = (id) => document.getElementById(id);

/** Renders Telegram connection badges and toggles login wizard steps. */
export function renderAuthStatus(auth) {
  byId("demo-badge").classList.toggle("hidden", !auth.isDemoMode);
  const badge = byId("connection-badge");
  const statAccount = byId("stat-account");

  if (auth.isLoggedIn) {
    badge.className = "pill pill-ok";
    badge.textContent = "Telegram Connected";
    statAccount.textContent = auth.accountLabel || "Connected";
  } else if (auth.apiConfigured) {
    badge.className = "pill pill-warn";
    badge.textContent = "API Ready (Sign In Needed)";
    statAccount.textContent = "Sign in pending";
  } else {
    badge.className = "pill pill-err";
    badge.textContent = "Setup Needed";
    statAccount.textContent = "Not connected";
  }

  byId("send-code-form").classList.toggle("hidden", auth.isLoggedIn || auth.hasPendingCode);
  byId("verify-code-form").classList.toggle("hidden", auth.isLoggedIn || !auth.hasPendingCode);
  byId("password-field").classList.toggle("hidden", !auth.requiresPassword);
  byId("logged-in-box").classList.toggle("hidden", !auth.isLoggedIn);
  byId("connected-account-label").textContent = auth.accountLabel || "Connected";
}

/** Wires credential saving, OTP/2FA login, logout, and chat refresh handlers. */
export function bindAuthControls({ apiRequest, showToast, refreshAll, refreshChats }) {
  byId("toggle-setup-btn").addEventListener("click", () => {
    const isHidden = byId("setup-body").classList.toggle("hidden");
    byId("toggle-setup-btn").textContent = isHidden ? "Expand" : "Collapse";
  });

  byId("credentials-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await apiRequest("/api/v1/auth/credentials", {
        method: "POST",
        body: JSON.stringify({
          apiId: Number.parseInt(byId("api-id-input").value, 10),
          apiHash: byId("api-hash-input").value.trim(),
        }),
      });
      byId("api-hash-input").value = "";
      showToast("API credentials saved to .env");
      await refreshAll();
    } catch (error) {
      showToast(error.message, true);
    }
  });

  byId("send-code-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await apiRequest("/api/v1/auth/send-code", {
        method: "POST",
        body: JSON.stringify({ phoneNumber: byId("phone-input").value.trim() }),
      });
      showToast("Login code sent! Check your Telegram app.");
      await refreshAll();
    } catch (error) {
      showToast(error.message, true);
    }
  });

  byId("verify-code-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const result = await apiRequest("/api/v1/auth/verify-code", {
        method: "POST",
        body: JSON.stringify({
          code: byId("code-input").value.trim() || undefined,
          password: byId("password-input").value || undefined,
        }),
      });
      showToast(result.auth.requiresPassword ? "Enter your 2FA password to finish." : "Connected to Telegram!");
      await refreshAll();
      if (result.auth.isLoggedIn) await refreshChats();
    } catch (error) {
      showToast(error.message, true);
    }
  });

  byId("logout-btn").addEventListener("click", async () => {
    try {
      await apiRequest("/api/v1/auth/logout", { method: "POST", body: "{}" });
      showToast("Signed out locally");
      await refreshAll();
    } catch (error) {
      showToast(error.message, true);
    }
  });

  byId("refresh-chats-btn").addEventListener("click", refreshChats);
}
