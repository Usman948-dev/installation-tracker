(() => {
  "use strict";

  const $app = document.getElementById("app");
  const S = { user: null, offset: 0, tab: "overview", flash: "", installEvt: null };

  // ---------- helpers ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const pad = (n) => String(n).padStart(2, "0");
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`;
  }
  function human(sec) {
    if (sec == null) return "—";
    sec = Math.round(sec);
    const hh = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (hh) return `${hh}h ${pad(m)}m`;
    if (m) return `${m}m ${pad(s)}s`;
    return `${s}s`;
  }
  const when = (ts) =>
    new Date(ts * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  const nowSec = () => Date.now() / 1000 + S.offset;
  const syncClock = (serverTime) => { if (serverTime) S.offset = serverTime - Date.now() / 1000; };

  async function api(path, opts = {}) {
    const headers = { "Content-Type": "application/json" };
    const token = localStorage.getItem("token");
    if (token) headers.Authorization = "Bearer " + token;
    let res;
    try {
      res = await fetch("/api" + path, {
        method: opts.method || "GET",
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
    } catch {
      throw new Error("No connection. Check your internet and try again.");
    }
    if (res.status === 401 && path !== "/login") {
      logout();
      throw Object.assign(new Error("Session expired. Sign in again."), { status: 401 });
    }
    if (!res.ok) {
      let msg = "Something went wrong. Try again.";
      try {
        const j = await res.json();
        msg = typeof j.detail === "string" ? j.detail : (j.detail && j.detail[0] && j.detail[0].msg) || msg;
      } catch { /* keep default */ }
      throw Object.assign(new Error(msg), { status: res.status });
    }
    return res.status === 204 ? null : res.json();
  }

  function logout() {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    S.user = null;
    viewLogin();
  }

  function fig(label, value) { return h("div", {}, h("strong", {}, value), h("span", {}, label)); }

  function table(head, rows) {
    return h("div", { class: "scroll" },
      h("table", {},
        h("thead", {}, h("tr", {}, head.map((t) => h("th", {}, t)))),
        h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, c)))))));
  }

  function shell(...content) {
    const who = h("div", { class: "who" },
      h("span", { class: "muted" }, `${S.user.username} (${S.user.role})`),
      h("button", { class: "btn ghost sm", onclick: logout }, "Sign out"));
    const flash = S.flash ? h("div", { class: "flash", role: "status" }, S.flash) : null;
    S.flash = "";
    $app.replaceChildren(
      h("header", { class: "top" }, h("div", { class: "brand" }, "Installation Timer"), who),
      h("div", { class: "offline", id: "offline", hidden: true },
        "You're offline. Starting and finishing need a connection."),
      h("main", { class: "page" }, flash, ...content));
    showInstallBtn();
    updateOnline();
  }

  // ---------- login ----------
  function viewLogin(msg = "") {
    const err = h("p", { class: "error", role: "alert" }, msg);
    const form = h("form", { class: "stack" },
      h("label", {}, "Username",
        h("input", { name: "username", autocomplete: "username", autocapitalize: "none", required: true })),
      h("label", {}, "Password",
        h("input", { name: "password", type: "password", autocomplete: "current-password", required: true })),
      err,
      h("button", { class: "btn primary big", type: "submit" }, "Sign in"));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      const btn = form.querySelector("button");
      btn.disabled = true;
      try {
        const r = await api("/login", {
          method: "POST",
          body: { username: form.elements.username.value.trim(), password: form.elements.password.value },
        });
        localStorage.setItem("token", r.token);
        localStorage.setItem("user", JSON.stringify(r.user));
        S.user = r.user;
        syncClock(r.server_time);
        route();
      } catch (ex) {
        err.textContent = ex.message;
        btn.disabled = false;
      }
    });
    $app.replaceChildren(
      h("main", { class: "login" },
        h("div", {}, h("h1", {}, "Installation Timer"), h("p", { class: "muted" }, "Sign in to time your installations.")),
        form));
  }

  // ---------- user ----------
  async function viewUser() {
    shell(h("p", { class: "muted" }, "Loading…"));
    try {
      const [a, m] = await Promise.all([api("/installations/active"), api("/installations/mine")]);
      syncClock(a.server_time);
      renderUser(a.installation, m);
    } catch (e) {
      if (e.status === 401) return;
      shell(h("p", { class: "error" }, e.message), h("button", { class: "btn", onclick: viewUser }, "Try again"));
    }
  }

  function renderUser(active, mine) {
    const label = h("input", { placeholder: "Installation name or customer (optional)", maxlength: 120, "aria-label": "Installation name" });
    const note = h("input", { placeholder: "Add a note (optional)", maxlength: 500, "aria-label": "Note" });
    const msg = h("p", { class: "error", role: "alert" });

    const clockEl = h("div", { class: "clock" + (active ? " on" : ""), "data-live": active ? active.started_at : false },
      active ? fmtClock(nowSec() - active.started_at) : "00:00:00");

    const btn = h("button", { class: "btn big " + (active ? "finish" : "primary") },
      active ? "Finish installation" : "Start installation");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      msg.textContent = "";
      try {
        if (active) {
          const r = await api(`/installations/${active.id}/finish`, { method: "POST", body: { note: note.value } });
          S.flash = `Finished in ${human(r.installation.duration_seconds)}. Saved to your history.`;
        } else {
          await api("/installations/start", { method: "POST", body: { label: label.value } });
        }
        viewUser();
      } catch (e) {
        msg.textContent = e.message;
        btn.disabled = false;
        if (e.status === 409) viewUser();
      }
    });

    const panel = h("section", { class: "timer", "aria-label": "Installation timer" },
      h("p", { class: "state" }, active ? "Installation running" : "Ready when you are"),
      clockEl,
      active
        ? h("p", { class: "what" }, h("strong", {}, active.label || "Unnamed installation"), ` started ${when(active.started_at)}`)
        : label,
      active ? note : null,
      btn,
      msg);

    const items = mine.items.length
      ? h("ul", { class: "history" }, mine.items.map((i) =>
          h("li", {},
            h("div", {}, i.label || "Unnamed installation", h("small", {}, when(i.started_at) + (i.note ? ` — ${i.note}` : ""))),
            h("div", { class: "t" }, human(i.duration_seconds)))))
      : h("p", { class: "muted" }, "No finished installations yet. Start one above.");

    shell(
      panel,
      h("div", { class: "figures" },
        fig("Completed", mine.stats.count), fig("Your average", human(mine.stats.avg)), fig("Fastest", human(mine.stats.min))),
      h("h2", {}, "Your recent installations"),
      items);
  }

  // ---------- admin ----------
  async function viewAdmin() {
    const tabs = [["overview", "Overview"], ["log", "Installations"], ["people", "People"]];
    const body = h("div", {}, h("p", { class: "muted" }, "Loading…"));
    shell(
      h("nav", { class: "tabs", role: "tablist" },
        tabs.map(([id, text]) =>
          h("button", {
            class: "tab" + (S.tab === id ? " active" : ""), role: "tab",
            "aria-selected": String(S.tab === id),
            onclick: () => { S.tab = id; viewAdmin(); },
          }, text))),
      body);
    try {
      const el = await ({ overview: adminOverview, log: adminLog, people: adminPeople }[S.tab])();
      body.replaceChildren(el);
    } catch (e) {
      if (e.status !== 401) body.replaceChildren(h("p", { class: "error" }, e.message));
    }
  }

  async function adminOverview() {
    const d = await api("/admin/summary");
    syncClock(d.server_time);
    const live = (ts) => h("span", { class: "live", "data-live": ts }, fmtClock(nowSec() - ts));
    return h("div", {},
      h("div", { class: "figures" },
        fig("Installations completed", d.overall.count),
        fig("Average time", human(d.overall.avg)),
        fig("Running now", d.running.length)),
      d.running.length
        ? h("section", {}, h("h2", {}, "Running now"),
            table(["Person", "Installation", "Started", "Elapsed"],
              d.running.map((r) => [r.username, r.label || "Unnamed", when(r.started_at), live(r.started_at)])))
        : null,
      h("section", {}, h("h2", {}, "Time per person"),
        d.people.length
          ? table(["Person", "Completed", "Average", "Fastest", "Slowest", "Total", "Last started"],
              d.people.map((p) => [p.username, p.count, human(p.avg), human(p.min), human(p.max), human(p.total), p.last ? when(p.last) : "—"]))
          : h("p", { class: "muted" }, "No user accounts yet. Add one under People.")));
  }

  async function adminLog() {
    const users = await api("/admin/users");
    const holder = h("div", {});
    const sel = h("select", { "aria-label": "Filter by person" },
      h("option", { value: "" }, "Everyone"),
      users.filter((u) => u.role === "user").map((u) => h("option", { value: u.id }, u.username)));

    async function load() {
      try {
        const d = await api("/admin/installations" + (sel.value ? `?user_id=${sel.value}` : ""));
        syncClock(d.server_time);
        holder.replaceChildren(d.items.length
          ? table(["Person", "Installation", "Started", "Finished", "Time", "Note", ""],
              d.items.map((i) => [
                i.username,
                i.label || "Unnamed",
                when(i.started_at),
                i.finished_at ? when(i.finished_at) : "—",
                i.finished_at ? h("strong", {}, human(i.duration_seconds)) : h("span", { class: "live", "data-live": i.started_at }, fmtClock(nowSec() - i.started_at)),
                h("span", { class: "wrap" }, i.note || ""),
                h("button", {
                  class: "btn sm danger",
                  onclick: async () => {
                    if (!confirm("Delete this record? This can't be undone.")) return;
                    try { await api(`/admin/installations/${i.id}`, { method: "DELETE" }); load(); }
                    catch (ex) { alert(ex.message); }
                  },
                }, "Delete"),
              ]))
          : h("p", { class: "muted" }, "No installations recorded yet."));
      } catch (e) { holder.replaceChildren(h("p", { class: "error" }, e.message)); }
    }
    sel.addEventListener("change", load);

    async function exportCsv() {
      try {
        const res = await fetch("/api/admin/export.csv", { headers: { Authorization: "Bearer " + localStorage.getItem("token") } });
        if (!res.ok) throw new Error();
        const a = h("a", { href: URL.createObjectURL(await res.blob()), download: "installations.csv" });
        document.body.append(a); a.click(); a.remove();
      } catch { alert("Export failed. Check your connection and try again."); }
    }

    await load();
    return h("div", {},
      h("div", { class: "toolbar" },
        h("label", {}, "Person", sel),
        h("button", { class: "btn", onclick: exportCsv }, "Download CSV")),
      holder);
  }

  async function adminPeople() {
    const users = await api("/admin/users");
    const err = h("p", { class: "error", role: "alert" });
    const form = h("form", { class: "addform" },
      h("label", {}, "Username", h("input", { name: "username", required: true, minlength: 3, autocapitalize: "none" })),
      h("label", {}, "Password", h("input", { name: "password", type: "text", required: true, minlength: 6 })),
      h("label", {}, "Role", h("select", { name: "role" }, h("option", { value: "user" }, "User"), h("option", { value: "admin" }, "Admin"))),
      h("button", { class: "btn primary", type: "submit" }, "Add person"));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      try {
        await api("/admin/users", {
          method: "POST",
          body: { username: form.elements.username.value.trim(), password: form.elements.password.value, role: form.elements.role.value },
        });
        viewAdmin();
      } catch (ex) { err.textContent = ex.message; }
    });

    return h("div", {},
      h("h2", {}, "Add a person"), form, err,
      h("h2", {}, "Accounts"),
      table(["Username", "Role", "Completed", ""],
        users.map((u) => [
          u.username, u.role, u.role === "user" ? u.done : "—",
          h("span", {},
            h("button", {
              class: "btn sm",
              onclick: async () => {
                const pw = prompt(`New password for ${u.username} (at least 6 characters)`);
                if (!pw) return;
                try { await api(`/admin/users/${u.id}/password`, { method: "POST", body: { password: pw } }); alert("Password changed."); }
                catch (ex) { alert(ex.message); }
              },
            }, "Reset password"),
            " ",
            u.id === S.user.id ? null : h("button", {
              class: "btn sm danger",
              onclick: async () => {
                if (!confirm(`Remove ${u.username} and all their installation records?`)) return;
                try { await api(`/admin/users/${u.id}`, { method: "DELETE" }); viewAdmin(); }
                catch (ex) { alert(ex.message); }
              },
            }, "Remove")),
        ])));
  }

  // ---------- plumbing ----------
  function route() {
    if (!S.user) return viewLogin();
    return S.user.role === "admin" ? viewAdmin() : viewUser();
  }

  setInterval(() => {
    document.querySelectorAll("[data-live]").forEach((el) => {
      el.textContent = fmtClock(nowSec() - Number(el.dataset.live));
    });
  }, 1000);

  function updateOnline() {
    const el = document.getElementById("offline");
    if (el) el.hidden = navigator.onLine;
  }
  addEventListener("online", updateOnline);
  addEventListener("offline", updateOnline);

  function showInstallBtn() {
    const who = document.querySelector(".who");
    if (!S.installEvt || !who || document.getElementById("installBtn")) return;
    who.prepend(h("button", {
      id: "installBtn", class: "btn sm",
      onclick: async () => { S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; document.getElementById("installBtn")?.remove(); },
    }, "Install app"));
  }
  addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); S.installEvt = e; showInstallBtn(); });

  async function init() {
    const cached = localStorage.getItem("user");
    if (localStorage.getItem("token")) {
      try {
        const r = await api("/me");
        S.user = r.user;
        syncClock(r.server_time);
        localStorage.setItem("user", JSON.stringify(r.user));
      } catch (e) {
        if (!e.status && cached) S.user = JSON.parse(cached); // offline: keep the session
      }
    }
    if (S.user) route();
    else if (!document.querySelector(".login")) viewLogin();
  }

  if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("/sw.js"));
  init();
})();
