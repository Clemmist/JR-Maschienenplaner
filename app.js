// Maschinenplaner – gesamte Logik der Website
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const cfg = window.APP_CONFIG || {};
const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
const $app = document.getElementById("app");

const state = {
  session: null,
  me: null,
  recovery: false,
  machines: [],
  profiles: {},
  access: new Set(),
  managers: new Map(), // Maschine -> Set der Verantwortlichen
  open: new Map(), // welche aufklappbaren Bereiche offen sind
  tab: "kalender",
  machineId: null,
  weekStart: startOfWeek(new Date()),
  renderId: 0,
};

// ---------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------

// Baut HTML-Elemente sicher (Texte werden nie als HTML interpretiert)
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else if (k === "value") value = v;
    else if (k === "checked") e.checked = true;
    else if (v === true) e.setAttribute(k, "");
    else e.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  if (value !== undefined) e.value = value;
  return e;
}

// Aufklappbarer Bereich; merkt sich, ob er offen ist
function fold(key, title, content, { open = false, cls = "card" } = {}) {
  const isOpen = state.open.has(key) ? state.open.get(key) : open;
  const d = h("details", { class: "fold " + cls, open: isOpen }, h("summary", {}, title), h("div", { class: "fold-body" }, content));
  d.addEventListener("toggle", () => state.open.set(key, d.open));
  return d;
}

let toastTimer;
function toast(msg, type = "ok") {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "show " + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ""), 4500);
}

function errText(error) {
  if (!error) return "";
  if (error.code === "23P01") return "Die Maschine ist in diesem Zeitraum bereits gebucht.";
  if (error.code === "23514") {
    const msg = error.message || "";
    if (msg.includes("bookings_time_check")) return "Das Ende muss nach dem Beginn liegen.";
    if (msg.includes("fuhren_whole")) return "Fuhren können nur als ganze Zahl eingetragen werden.";
    if (msg.includes("amount")) return "Die Menge muss größer als 0 sein.";
    if (msg.includes("who_check")) return "Bitte angeben, für wen eingetragen wird.";
    return msg;
  }
  if (error.code === "42501") return "Dafür fehlt dir die Berechtigung.";
  if (error.code === "23505") return error.message || "Das gibt es bereits.";
  const m = error.message || String(error);
  const map = [
    ["Invalid login credentials", "E-Mail oder Passwort ist falsch."],
    ["Email not confirmed", "Bitte bestätige zuerst deine E-Mail-Adresse (Link in der Bestätigungs-Mail)."],
    ["User already registered", "Diese E-Mail-Adresse ist bereits registriert."],
    ["Password should be at least", "Das Passwort ist zu kurz (mindestens 8 Zeichen)."],
    ["rate limit", "Zu viele Versuche – bitte ein paar Minuten warten."],
    ["Failed to fetch", "Keine Verbindung zum Server. Bitte Internet prüfen."],
  ];
  for (const [en, de] of map) if (m.toLowerCase().includes(en.toLowerCase())) return de;
  return m;
}

const pad = (n) => String(n).padStart(2, "0");
// Telefonnummer: mindestens 6 Ziffern, erlaubt + Leerzeichen / - ( )
const validPhone = (v) => /^[+0-9 ()/-]+$/.test(v) && v.replace(/\D/g, "").length >= 6;
function startOfWeek(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function at(d, hh, mm = 0) {
  const x = new Date(d);
  x.setHours(hh, mm, 0, 0);
  return x;
}
function toInput(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const fmtDay = (d) => d.toLocaleDateString("de-AT", { weekday: "short", day: "2-digit", month: "2-digit" });
const fmtT = (d) => d.toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit" });
const fmtDT = (d) =>
  new Date(d).toLocaleString("de-AT", {
    weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
function fmtRange(s, e) {
  s = new Date(s);
  e = new Date(e);
  return s.toDateString() === e.toDateString() ? `${fmtDT(s)} – ${fmtT(e)}` : `${fmtDT(s)} – ${fmtDT(e)}`;
}

const isAdmin = () => state.me?.role === "admin";
const isMember = () => state.me?.role === "admin" || state.me?.role === "user";
const machineById = (id) => state.machines.find((m) => m.id === id);
const personName = (id) => state.profiles[id]?.full_name || "Unbekannt";
// Verantwortliche einer Maschine (mehrere möglich)
const managerIds = (m) => [...(state.managers.get(m?.id) || [])];
const isManagerOf = (m, uid = state.me?.id) => !!m && (state.managers.get(m.id)?.has(uid) ?? false);
const managerNames = (m) => managerIds(m).map(personName).sort((a, b) => a.localeCompare(b, "de")).join(", ");
const myMachines = () => state.machines.filter((m) => isManagerOf(m));
// Darf ich diese Maschine buchen bzw. benutzen?
const canUse = (m) => isAdmin() || isManagerOf(m) || state.access.has(m?.id + ":" + state.me?.id);
const canBookForOthers = (m) => isAdmin() || isManagerOf(m);
const canEdit = (b) =>
  b.user_id === state.me.id || b.created_by === state.me.id || canBookForOthers(machineById(b.machine_id));
// Für wen ist die Buchung? (Mitglied oder Person ohne Konto)
function bookingWho(b, youLabel = "Du") {
  if (b.user_id) return b.user_id === state.me.id ? youLabel : personName(b.user_id);
  return `${b.guest_name || "Unbekannt"} (ohne Konto)`;
}
// "eingetragen von …", wenn jemand anderer gebucht hat
function bookedBy(b) {
  if (!b.created_by || b.created_by === b.user_id) return null;
  return h("div", { class: "hint" }, "eingetragen von ", b.created_by === state.me.id ? "dir" : personName(b.created_by));
}

async function cancelBooking(b) {
  const own = b.user_id === state.me.id;
  const q = own
    ? "Diese Buchung wirklich stornieren?"
    : `Buchung für ${bookingWho(b)} wirklich löschen?`;
  if (!confirm(q)) return;
  const { error } = await sb.from("bookings").delete().eq("id", b.id);
  if (error) return toast(errText(error), "err");
  toast("Buchung gelöscht.");
  render();
}

// ---------------------------------------------------------------------
// Start & Anmeldung
// ---------------------------------------------------------------------

document.title = cfg.NAME || "Maschinenplaner";

// Tab aus der Adresse übernehmen (z. B. aus einer Push-Benachrichtigung: /?tab=leistungen)
{
  const t = new URLSearchParams(location.search).get("tab");
  if (t) { state.tab = t; history.replaceState(null, "", location.pathname); }
}

// Web-App: Service Worker für Installation und Push
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

// Wenn die App wieder geöffnet wird: Glocke und offene Bestätigungen prüfen
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && isMember()) { refreshBell(); checkPending(); }
});
navigator.serviceWorker?.addEventListener("message", (e) => {
  if (e.data?.type === "open" && e.data.tab && isMember()) { state.tab = e.data.tab; render(); refreshBell(); checkPending(true); }
});

sb.auth.onAuthStateChange((event, session) => {
  state.session = session;
  if (event === "PASSWORD_RECOVERY") state.recovery = true;
  // Supabase-Aufrufe nicht direkt im Callback ausführen
  setTimeout(load, 0);
});

async function load() {
  if (state.recovery) return viewRecovery();
  if (!state.session) return viewAuth();
  const { data: me, error } = await sb.from("profiles").select("*").eq("id", state.session.user.id).maybeSingle();
  if (error) return viewMessage("Fehler", errText(error), true);
  state.me = me;
  if (!me || me.role === "pending")
    return viewMessage(
      "Fast geschafft!",
      "Dein Konto ist angelegt. Der Administrator muss dich noch freischalten. Danach kannst du hier Maschinen buchen.",
      true
    );
  if (me.role === "blocked") return viewMessage("Gesperrt", "Dein Zugang ist derzeit gesperrt. Bitte wende dich an den Administrator.", true);
  await loadBase();
  render();
  refreshBell();
  if (!state.me.phone) askPhone();
  else checkPending(true);
  syncPush();
}

// Ältere Konten ohne Telefonnummer: einmal nachfragen
function askPhone() {
  const phone = h("input", { type: "tel", required: true, placeholder: "z. B. 0664 1234567", autocomplete: "tel" });
  modal(
    "Telefonnummer ergänzen",
    h("p", {}, "Bitte trag deine Telefonnummer ein. Sie ist ab jetzt Pflicht, damit dich die anderen erreichen können."),
    h(
      "form",
      {
        class: "stack",
        onsubmit: async (e) => {
          e.preventDefault();
          if (!validPhone(phone.value.trim())) return toast("Bitte eine gültige Telefonnummer eingeben.", "err");
          const { error } = await sb.from("profiles").update({ phone: phone.value.trim() }).eq("id", state.me.id);
          if (error) return toast(errText(error), "err");
          state.me.phone = phone.value.trim();
          closeModal();
          toast("Telefonnummer gespeichert.");
          checkPending(true);
        },
      },
      phone,
      h("button", { type: "submit" }, "Speichern")
    )
  );
}

async function loadBase() {
  const [m, p] = await Promise.all([
    sb.from("machines").select("*").order("name"),
    sb.from("profiles").select("id, full_name, email, phone, role, created_at").order("full_name"),
  ]);
  if (m.error) toast(errText(m.error), "err");
  if (p.error) toast(errText(p.error), "err");
  state.machines = m.data || [];
  state.profiles = Object.fromEntries((p.data || []).map((x) => [x.id, x]));
  state.access = new Set();
  const a = await sb.from("machine_access").select("machine_id, user_id");
  if (a.error) toast(errText(a.error), "err");
  for (const r of a.data || []) state.access.add(r.machine_id + ":" + r.user_id);
  state.managers = new Map();
  const mg = await sb.from("machine_managers").select("machine_id, user_id");
  if (mg.error) toast(errText(mg.error), "err");
  for (const r of mg.data || []) {
    if (!state.managers.has(r.machine_id)) state.managers.set(r.machine_id, new Set());
    state.managers.get(r.machine_id).add(r.user_id);
  }
  const active = state.machines.filter((x) => x.active && canUse(x));
  if (!active.some((x) => x.id === state.machineId)) state.machineId = active[0]?.id ?? null;
}

function shell(...content) {
  $app.replaceChildren(
    h("header", { class: "top" }, h("div", { class: "brand" }, "🚜 ", cfg.NAME || "Maschinenplaner")),
    h("main", {}, ...content),
    footer()
  );
}

function footer() {
  return h(
    "footer",
    {},
    h("a", { href: "impressum.html" }, "Impressum"),
    " · ",
    h("a", { href: "datenschutz.html" }, "Datenschutz")
  );
}

function viewMessage(title, text, withLogout) {
  shell(
    h(
      "div",
      { class: "card narrow" },
      h("h2", {}, title),
      h("p", {}, text),
      withLogout && h("button", { class: "secondary", onclick: () => sb.auth.signOut() }, "Abmelden")
    )
  );
}

// Telefonnummer vereinheitlichen: +43 664 123 / 0664 123 / 0043664123 -> 43664123
function phoneKey(v) {
  const raw = String(v).trim();
  let d = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return d;
  if (d.startsWith("00")) return d.slice(2);
  if (d.startsWith("0")) return "43" + d.slice(1); // österreichische Nummer ohne Vorwahl
  return d;
}
// Interne Anmeldeadresse für Konten mit Telefonnummer
const phoneLogin = (v) => `${phoneKey(v)}@telefon.invalid`;

function viewAuth(mode = "login") {
  const msg = h("p", { class: "hint" });
  const login = h("input", { type: "text", required: true, autocomplete: "username", inputmode: "tel", placeholder: "Telefonnummer (oder E-Mail)" });
  const email = h("input", { type: "email", autocomplete: "email", placeholder: mode === "signup" ? "E-Mail (freiwillig)" : "E-Mail" });
  const pw = h("input", {
    type: "password", required: true, minlength: "8", placeholder: "Passwort (mind. 8 Zeichen)",
    autocomplete: mode === "signup" ? "new-password" : "current-password",
  });
  const name = h("input", { type: "text", required: true, placeholder: "Vor- und Nachname", autocomplete: "name" });
  const phone = h("input", { type: "tel", required: true, placeholder: "Telefonnummer, z. B. 0664 1234567", autocomplete: "tel" });
  const redirect = location.origin + location.pathname;

  async function submit(e) {
    e.preventDefault();
    btn.disabled = true;
    msg.textContent = "";
    let error;
    if (mode === "login") {
      const v = login.value.trim();
      const byMail = v.includes("@");
      if (!byMail && !validPhone(v)) { msg.textContent = "Bitte deine Telefonnummer (oder E-Mail) eingeben."; btn.disabled = false; return; }
      ({ error } = await sb.auth.signInWithPassword({ email: byMail ? v : phoneLogin(v), password: pw.value }));
      if (error && !byMail && /invalid login/i.test(error.message || "")) {
        msg.textContent = "Telefonnummer oder Passwort ist falsch. Wer sich früher mit E-Mail registriert hat, meldet sich bitte mit der E-Mail an.";
        btn.disabled = false;
        return;
      }
    } else if (mode === "signup") {
      if (!validPhone(phone.value.trim())) { msg.textContent = "Bitte eine gültige Telefonnummer eingeben."; btn.disabled = false; return; }
      if (pw.value.length < 8) { msg.textContent = "Das Passwort muss mindestens 8 Zeichen haben."; btn.disabled = false; return; }
      // Konto direkt in der Datenbank anlegen – ohne E-Mail-Versand, daher keine Mail-Grenze
      ({ error } = await sb.rpc("register_member", {
        p_name: name.value.trim(),
        p_phone: phone.value.trim(),
        p_password: pw.value,
        p_email: email.value.trim() || null,
      }));
      if (!error) ({ error } = await sb.auth.signInWithPassword({ email: phoneLogin(phone.value), password: pw.value }));
    } else {
      ({ error } = await sb.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: redirect }));
      if (!error) msg.textContent = "Falls die Adresse für die Anmeldung verwendet wird, bekommst du gleich eine E-Mail zum Zurücksetzen.";
    }
    if (error) msg.textContent = errText(error);
    btn.disabled = false;
  }

  const btn = h("button", { type: "submit" }, { login: "Anmelden", signup: "Registrieren", reset: "Link senden" }[mode]);
  const tabs = h(
    "div",
    { class: "tabs small" },
    h("button", { type: "button", class: mode === "login" ? "on" : "", onclick: () => viewAuth("login") }, "Anmelden"),
    h("button", { type: "button", class: mode === "signup" ? "on" : "", onclick: () => viewAuth("signup") }, "Registrieren")
  );

  let body;
  if (mode === "reset") {
    body = h(
      "div",
      { class: "stack" },
      h("h3", {}, "Passwort vergessen?"),
      h("p", {}, "Wende dich an den Administrator – er kann dir ein neues Passwort geben."),
      h("p", { class: "hint" }, "Nur wer sich früher mit E-Mail registriert hat, kann sich hier einen Link per Mail schicken:"),
      h("form", { onsubmit: submit, class: "stack" }, email, btn, msg)
    );
    email.required = true;
  } else {
    body = h(
      "form",
      { onsubmit: submit, class: "stack" },
      mode === "signup" && name,
      mode === "signup" && phone,
      mode === "login" && login,
      pw,
      mode === "signup" && email,
      btn,
      msg
    );
  }

  shell(
    h(
      "div",
      { class: "card narrow" },
      tabs,
      body,
      mode === "login" && h("button", { class: "link", onclick: () => viewAuth("reset") }, "Passwort vergessen?"),
      mode === "reset" && h("button", { class: "link", onclick: () => viewAuth("login") }, "Zurück zur Anmeldung"),
      mode === "signup" && h("p", { class: "hint" }, "Angemeldet wird mit Telefonnummer und Passwort. Nach der Registrierung muss dich der Administrator freischalten.")
    )
  );
}

function viewRecovery() {
  const pw = h("input", { type: "password", required: true, minlength: "8", placeholder: "Neues Passwort", autocomplete: "new-password" });
  const msg = h("p", { class: "hint" });
  shell(
    h(
      "div",
      { class: "card narrow" },
      h("h2", {}, "Neues Passwort festlegen"),
      h(
        "form",
        {
          class: "stack",
          onsubmit: async (e) => {
            e.preventDefault();
            const { error } = await sb.auth.updateUser({ password: pw.value });
            if (error) return (msg.textContent = errText(error));
            state.recovery = false;
            toast("Passwort geändert.");
            load();
          },
        },
        pw,
        h("button", { type: "submit" }, "Speichern"),
        msg
      )
    )
  );
}

// ---------------------------------------------------------------------
// Hauptansicht
// ---------------------------------------------------------------------

function render() {
  const id = ++state.renderId;
  const pending = Object.values(state.profiles).filter((p) => p.role === "pending").length;
  const tabs = [
    ["kalender", "Kalender"],
    ["leistungen", "Leistungen"],
    ["mein", "Mein Bereich"],
    isAdmin() ? ["maschinen", "Alle Maschinen"] : myMachines().length && ["maschinen", "Meine Maschinen"],
    isAdmin() && ["auswertung", "Auswertung"],
    isAdmin() && ["admin", pending ? `Verwaltung (${pending})` : "Verwaltung"],
  ].filter(Boolean);
  if (!tabs.some(([k]) => k === state.tab)) state.tab = "kalender";

  const roleLabel = isAdmin() ? "Administrator" : myMachines().length ? "Maschinenverantwortlich" : "Mitglied";
  const main = h("main");
  $app.replaceChildren(
    h(
      "header",
      { class: "top" },
      h("div", { class: "brand" }, "🚜 ", cfg.NAME || "Maschinenplaner"),
      h(
        "div",
        { class: "user" },
        h("span", {}, state.me.full_name || state.me.email),
        h("span", { class: "badge" }, roleLabel),
        h("button", { class: "bell", id: "bell", onclick: openNotifications, "aria-label": "Benachrichtigungen" },
          "🔔", h("span", { class: "bell-count", id: "bell-count", hidden: !state.unread }, String(state.unread || ""))),
        h("button", { class: "secondary small", onclick: logout }, "Abmelden")
      )
    ),
    h(
      "nav",
      { class: "tabs" },
      tabs.map(([k, label]) =>
        h("button", { class: state.tab === k ? "on" : "", onclick: () => { state.tab = k; render(); } }, label)
      )
    ),
    main,
    footer()
  );
  const views = { kalender: viewKalender, leistungen: viewLeistungen, mein: viewMein, maschinen: viewMeineMaschinen, auswertung: viewAuswertung, admin: viewAdmin };
  views[state.tab](main, () => id === state.renderId).catch((e) => toast(errText(e), "err"));
}

// --- Kalender --------------------------------------------------------

async function viewKalender(main, current) {
  const active = state.machines.filter((m) => m.active && canUse(m));
  if (!active.length) {
    main.append(
      h("div", { class: "card" }, isAdmin()
        ? "Es sind noch keine Maschinen angelegt. Lege unter „Verwaltung“ die erste Maschine an."
        : "Dir wurde noch keine Maschine freigegeben. Bitte wende dich an den Administrator.")
    );
    return;
  }
  const machine = machineById(state.machineId) || active[0];
  state.machineId = machine.id;
  const ws = state.weekStart;
  const we = addDays(ws, 7);

  const { data, error } = await sb
    .from("bookings")
    .select("*")
    .eq("machine_id", machine.id)
    .lt("starts_at", we.toISOString())
    .gt("ends_at", ws.toISOString())
    .order("starts_at");
  if (!current()) return;
  if (error) toast(errText(error), "err");
  const bookings = data || [];

  // Kopfzeile: Maschine + Woche
  const select = h(
    "select",
    { value: String(machine.id), onchange: (e) => { state.machineId = Number(e.target.value); render(); } },
    active.map((m) => h("option", { value: String(m.id) }, m.name))
  );
  const weekLabel = `${ws.toLocaleDateString("de-AT", { day: "2-digit", month: "2-digit" })} – ${addDays(ws, 6).toLocaleDateString("de-AT", { day: "2-digit", month: "2-digit", year: "numeric" })}`;
  const go = (n) => { state.weekStart = addDays(ws, n); render(); };

  // Buchungsformular
  const tomorrow = addDays(new Date(), 1);
  const fStart = h("input", { type: "datetime-local", required: true, value: toInput(at(tomorrow, 7)) });
  const fEnd = h("input", { type: "datetime-local", required: true, value: toInput(at(tomorrow, 18)) });
  const fNote = h("input", { type: "text", maxlength: "300", placeholder: "Notiz (optional), z. B. Feld, Anbaugerät" });
  const fBtn = h("button", { type: "submit" }, "Jetzt buchen");
  const forOthers = canBookForOthers(machine);
  const members = Object.values(state.profiles)
    .filter((p) => (p.role === "user" || p.role === "admin") && p.id !== state.me.id)
    .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "de"));
  const fGuest = h("input", { type: "text", maxlength: "100", placeholder: "Name (und evtl. Telefon) der Person" });
  const guestLabel = h("label", { hidden: true }, "Name der Person", fGuest);
  const fFor = h(
    "select",
    { onchange: () => { guestLabel.hidden = fFor.value !== "guest"; if (!guestLabel.hidden) fGuest.focus(); } },
    h("option", { value: "me" }, "Mich selbst"),
    members.length > 0 && h("optgroup", { label: "Mitglieder" }, members.map((p) => h("option", { value: p.id }, p.full_name || p.email))),
    h("option", { value: "guest" }, "Andere Person (ohne Konto) …")
  );
  const prefill = (day) => {
    fStart.value = toInput(at(day, 7));
    fEnd.value = toInput(at(day, 18));
    form.scrollIntoView({ behavior: "smooth", block: "center" });
    fStart.focus();
  };

  async function book(e) {
    e.preventDefault();
    const s = new Date(fStart.value);
    const en = new Date(fEnd.value);
    if (isNaN(s) || isNaN(en)) return toast("Bitte Beginn und Ende angeben.", "err");
    if (en <= s) return toast("Das Ende muss nach dem Beginn liegen.", "err");
    if (en < new Date()) return toast("Dieser Zeitraum liegt in der Vergangenheit.", "err");
    const who = forOthers ? fFor.value : "me";
    const guest = fGuest.value.trim();
    if (who === "guest" && !guest) return toast("Bitte den Namen der Person eingeben.", "err");
    fBtn.disabled = true;
    const { error } = await sb.from("bookings").insert({
      machine_id: machine.id,
      user_id: who === "me" ? state.me.id : who === "guest" ? null : who,
      guest_name: who === "guest" ? guest : null,
      created_by: state.me.id,
      starts_at: s.toISOString(),
      ends_at: en.toISOString(),
      note: fNote.value.trim() || null,
    });
    fBtn.disabled = false;
    if (error) return toast(errText(error), "err");
    const forText = who === "me" ? "" : ` für ${who === "guest" ? guest : personName(who)}`;
    toast(`${machine.name}${forText} gebucht: ${fmtRange(s, en)}`);
    state.weekStart = startOfWeek(s);
    render();
  }

  const form = h(
    "form",
    { class: "card booking", onsubmit: book },
    h("h3", {}, "Neue Buchung: ", machine.name),
    forOthers && h("label", {}, "Buchen für", fFor),
    forOthers && guestLabel,
    h("div", { class: "row" }, h("label", {}, "Von", fStart), h("label", {}, "Bis", fEnd)),
    h("label", {}, "Notiz", fNote),
    fBtn
  );

  // Wochenraster
  const days = [...Array(7)].map((_, i) => {
    const d0 = addDays(ws, i);
    const d1 = addDays(ws, i + 1);
    const today = d0.toDateString() === new Date().toDateString();
    const items = bookings
      .filter((b) => new Date(b.starts_at) < d1 && new Date(b.ends_at) > d0)
      .map((b) => {
        const s = new Date(Math.max(new Date(b.starts_at), d0));
        const e = new Date(Math.min(new Date(b.ends_at), d1));
        const whole = s.getTime() === d0.getTime() && e.getTime() === d1.getTime();
        const time = whole ? "ganztägig" : `${fmtT(s)}–${e.getTime() === d1.getTime() ? "24:00" : fmtT(e)}`;
        const own = b.user_id === state.me.id;
        return h(
          "div",
          { class: "slot" + (own ? " own" : "") },
          h("div", { class: "time" }, time),
          h("div", { class: "who" }, bookingWho(b)),
          bookedBy(b),
          b.note && h("div", { class: "note" }, b.note),
          canEdit(b) && h("button", { class: "link danger", onclick: () => cancelBooking(b) }, own ? "stornieren" : "löschen")
        );
      });
    return h(
      "div",
      { class: "day" + (today ? " today" : "") },
      h("div", { class: "dayhead" }, fmtDay(d0)),
      items.length ? items : h("div", { class: "free" }, "frei"),
      d1 > new Date() && h("button", { class: "link", onclick: () => prefill(d0) }, "+ buchen")
    );
  });

  main.append(
    h(
      "div",
      { class: "card toolbar" },
      h("label", { class: "machine" }, "Maschine", select),
      h(
        "div",
        { class: "week" },
        h("button", { class: "secondary", onclick: () => go(-7), "aria-label": "Vorige Woche" }, "‹"),
        h("span", {}, weekLabel),
        h("button", { class: "secondary", onclick: () => go(7), "aria-label": "Nächste Woche" }, "›"),
        h("button", { class: "secondary", onclick: () => { state.weekStart = startOfWeek(new Date()); render(); } }, "Heute")
      ),
      machine.description && h("p", { class: "hint" }, machine.description),
      h("p", { class: "hint" }, "Verantwortlich: ", managerNames(machine) || "niemand eingetragen")
    ),
    h("div", { class: "grid" }, days),
    form
  );
}

// --- Mein Bereich ----------------------------------------------------

async function viewMein(main, current) {
  const { data, error } = await sb
    .from("bookings")
    .select("*")
    .or(`user_id.eq.${state.me.id},created_by.eq.${state.me.id}`)
    .gte("ends_at", new Date().toISOString())
    .order("starts_at");
  if (!current()) return;
  if (error) toast(errText(error), "err");

  const name = h("input", { type: "text", required: true, value: state.me.full_name });
  const phone = h("input", { type: "tel", required: true, value: state.me.phone || "", placeholder: "z. B. 0664 1234567" });
  const mail = h("input", { type: "email", value: state.me.email || "", placeholder: "freiwillig" });
  const newPw = h("input", { type: "password", minlength: "8", autocomplete: "new-password", placeholder: "Neues Passwort (mind. 8 Zeichen)" });
  const changePw = async (e) => {
    e.preventDefault();
    if (newPw.value.length < 8) return toast("Das Passwort muss mindestens 8 Zeichen haben.", "err");
    const { error } = await sb.auth.updateUser({ password: newPw.value });
    if (error) return toast(errText(error), "err");
    newPw.value = "";
    toast("Passwort geändert.");
  };
  const saveProfile = async (e) => {
    e.preventDefault();
    if (!validPhone(phone.value.trim())) return toast("Bitte eine gültige Telefonnummer eingeben.", "err");
    const { error } = await sb
      .from("profiles")
      .update({ full_name: name.value.trim(), phone: phone.value.trim(), email: mail.value.trim() })
      .eq("id", state.me.id);
    if (error) return toast(errText(error), "err");
    toast("Profil gespeichert.");
    await load();
  };

  main.append(
    h(
      "div",
      { class: "card" },
      h("h3", {}, "Meine kommenden Buchungen"),
      h("p", { class: "hint" }, "Hier stehen deine eigenen Buchungen und die, die du für andere eingetragen hast."),
      (data || []).length
        ? h(
            "ul",
            { class: "list" },
            data.map((b) =>
              h(
                "li",
                {},
                h(
                  "div",
                  {},
                  h("strong", {}, machineById(b.machine_id)?.name || "Maschine"),
                  h("div", { class: "hint" }, fmtRange(b.starts_at, b.ends_at)),
                  b.user_id !== state.me.id && h("div", { class: "hint" }, "für ", bookingWho(b)),
                  b.user_id === state.me.id && bookedBy(b),
                  b.note && h("div", { class: "note" }, b.note)
                ),
                h("button", { class: "secondary small", onclick: () => cancelBooking(b) }, b.user_id === state.me.id ? "Stornieren" : "Löschen")
              )
            )
          )
        : h("p", { class: "hint" }, "Du hast keine kommenden Buchungen.")
    ),
    pushCard(),
    fold(
      "profil",
      "Mein Profil",
      h(
        "form",
        { class: "stack narrow-left", onsubmit: saveProfile },
        h("label", {}, "Name", name),
        h("label", {}, "Telefon", phone),
        h("label", {}, "E-Mail (freiwillig)", mail),
        h("button", { type: "submit" }, "Speichern")
      )
    ),
    fold(
      "passwort",
      "Passwort ändern",
      h("form", { class: "stack narrow-left", onsubmit: changePw }, newPw, h("button", { type: "submit" }, "Passwort ändern"))
    )
  );
}

// --- Meine Maschinen (Verantwortliche) / Alle Maschinen (Admin) -------

// Maschinen, die in diesem Reiter erscheinen
const overviewMachines = () => (isAdmin() ? state.machines : myMachines());

// Kurzer Name für Kalender-Kästchen
function shortWho(b) {
  if (!b.user_id) return (b.guest_name || "Gast").split(" ")[0];
  if (b.user_id === state.me.id) return "Du";
  return (state.profiles[b.user_id]?.full_name || "?").split(" ")[0];
}

// Ausführliche Zeile einer Buchung (mit Kontakt und Löschen)
function bookingDetail(b) {
  const p = (b.user_id && state.profiles[b.user_id]) || {};
  return h(
    "li",
    {},
    h(
      "div",
      {},
      h("strong", {}, bookingWho(b)),
      h("div", { class: "hint" }, fmtRange(b.starts_at, b.ends_at)),
      h("div", { class: "hint" }, [p.phone, p.email].filter(Boolean).join(" · ")),
      bookedBy(b),
      b.note && h("div", { class: "note" }, b.note)
    ),
    h("button", { class: "secondary small", onclick: () => cancelBooking(b) }, "Löschen")
  );
}

async function viewMeineMaschinen(main, current) {
  const machines = overviewMachines();
  if (!machines.length) {
    main.append(h("div", { class: "card" }, "Noch keine Maschinen angelegt."));
    return;
  }
  const ids = machines.map((m) => m.id);

  // Sichtbarer Monat (Raster von Montag bis Sonntag)
  const today = new Date();
  const month = state.mmMonth || new Date(today.getFullYear(), today.getMonth(), 1);
  state.mmMonth = month;
  const gridStart = startOfWeek(month);
  const nextMonth = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  const gridEnd = addDays(startOfWeek(addDays(nextMonth, -1)), 7);

  const [cal, upcoming] = await Promise.all([
    sb.from("bookings").select("*").in("machine_id", ids)
      .lt("starts_at", gridEnd.toISOString()).gt("ends_at", gridStart.toISOString()).order("starts_at"),
    sb.from("bookings").select("*").in("machine_id", ids)
      .gte("ends_at", today.toISOString()).order("starts_at"),
  ]);
  if (!current()) return;
  if (cal.error) toast(errText(cal.error), "err");
  if (upcoming.error) toast(errText(upcoming.error), "err");
  const calBookings = cal.data || [];
  const upBookings = upcoming.data || [];

  const go = (n) => { state.mmMonth = new Date(month.getFullYear(), month.getMonth() + n, 1); render(); };
  const monthLabel = month.toLocaleDateString("de-AT", { month: "long", year: "numeric" });
  state.mmDay = state.mmDay || {};

  main.append(
    h(
      "div",
      { class: "card toolbar" },
      h("div", { class: "week" },
        h("button", { class: "secondary", onclick: () => go(-1), "aria-label": "Voriger Monat" }, "‹"),
        h("span", {}, monthLabel),
        h("button", { class: "secondary", onclick: () => go(1), "aria-label": "Nächster Monat" }, "›"),
        h("button", { class: "secondary", onclick: () => { state.mmMonth = null; render(); } }, "Heute")),
      h("p", { class: "hint" }, isAdmin() ? "Alle Maschinen der Gemeinschaft. Tippe auf einen Tag für die Details." : "Deine Maschinen. Tippe auf einen Tag für die Details.")
    ),
    ...machines.map((m) => {
      const mBookings = calBookings.filter((b) => b.machine_id === m.id);
      const mUpcoming = upBookings.filter((b) => b.machine_id === m.id);
      const selected = state.mmDay[m.id] ? new Date(state.mmDay[m.id]) : null;

      // Detailbereich für den gewählten Tag
      const detail = h("div", { class: "cal-detail" });
      const showDay = (d0) => {
        const d1 = addDays(d0, 1);
        const list = mBookings.filter((b) => new Date(b.starts_at) < d1 && new Date(b.ends_at) > d0);
        detail.replaceChildren(
          h("h4", {}, d0.toLocaleDateString("de-AT", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" })),
          list.length ? h("ul", { class: "list" }, list.map(bookingDetail)) : h("p", { class: "hint" }, "An diesem Tag nicht gebucht.")
        );
      };

      // Monatsraster
      const head = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((d) => h("div", { class: "cal-head" }, d));
      const cells = [];
      for (let d0 = new Date(gridStart); d0 < gridEnd; d0 = addDays(d0, 1)) {
        const day = new Date(d0);
        const d1 = addDays(day, 1);
        const list = mBookings.filter((b) => new Date(b.starts_at) < d1 && new Date(b.ends_at) > day);
        const chips = list.slice(0, 2).map((b) => {
          const s = new Date(Math.max(new Date(b.starts_at), day));
          const e = new Date(Math.min(new Date(b.ends_at), d1));
          const whole = s.getTime() === day.getTime() && e.getTime() === d1.getTime();
          const startsBefore = new Date(b.starts_at) < day;
          const time = whole ? "" : startsBefore ? `bis ${e.getTime() === d1.getTime() ? "24:00" : fmtT(e)} ` : fmtT(s) + " ";
          return h("div", { class: "chip" + (b.user_id === state.me.id ? " own" : ""), title: `${bookingWho(b)}: ${fmtRange(b.starts_at, b.ends_at)}` }, time, shortWho(b));
        });
        const cls = ["cal-day"];
        if (day.getMonth() !== month.getMonth()) cls.push("other");
        if (day.toDateString() === today.toDateString()) cls.push("today");
        if (list.length) cls.push("busy");
        if (selected && day.toDateString() === selected.toDateString()) cls.push("sel");
        cells.push(
          h(
            "button",
            {
              type: "button",
              class: cls.join(" "),
              onclick: (ev) => {
                state.mmDay[m.id] = day.toISOString();
                ev.currentTarget.parentElement.querySelectorAll(".sel").forEach((x) => x.classList.remove("sel"));
                ev.currentTarget.classList.add("sel");
                showDay(day);
              },
            },
            h("span", { class: "num" }, String(day.getDate())),
            chips,
            list.length > 2 && h("div", { class: "chip more" }, `+${list.length - 2}`)
          )
        );
      }
      if (selected) showDay(new Date(selected.getFullYear(), selected.getMonth(), selected.getDate()));

      return fold(
        "mm-" + m.id,
        [
          m.name,
          h("span", { class: "hint" }, ` – ${mUpcoming.length} ${mUpcoming.length === 1 ? "kommende Buchung" : "kommende Buchungen"}`,
            isAdmin() ? ` · ${managerNames(m) || "kein Verantwortlicher"}` : ""),
          !m.active && h("span", { class: "badge muted" }, "deaktiviert"),
        ],
        [
          h("div", { class: "cal" }, head, cells),
          detail,
          fold(
            "mm-list-" + m.id,
            `Liste der kommenden Buchungen (${mUpcoming.length})`,
            mUpcoming.length ? h("ul", { class: "list" }, mUpcoming.map(bookingDetail)) : h("p", { class: "hint" }, "Keine kommenden Buchungen."),
            { cls: "sub" }
          ),
        ]
      );
    })
  );
}

// --- Leistungen (Stunden / Fuhren / Hektar) ---------------------------

const UNITS = { stunden: "Stunden", fuhren: "Fuhren", hektar: "ha" };
const fmtNum = (n) => Number(n).toLocaleString("de-AT", { maximumFractionDigits: 2 });
const fmtAmount = (n, u) => `${fmtNum(n)} ${UNITS[u] || ""}`;
const fmtDate = (d) => new Date(d + "T00:00:00").toLocaleDateString("de-AT", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const machineName = (id) => machineById(id)?.name || "Maschine";
const canDeleteEntry = (e) => isAdmin() || e.created_by === state.me.id || isManagerOf(machineById(e.machine_id));

function unitSelect(value) {
  return h(
    "select",
    { value: value || "" },
    h("option", { value: "" }, "Nichts erfassen"),
    h("option", { value: "stunden" }, "Stunden (z. B. Traktor)"),
    h("option", { value: "fuhren" }, "Fuhren (z. B. Güllefass)"),
    h("option", { value: "hektar" }, "Hektar (z. B. Sämaschine)")
  );
}

// Summen: Person → Liste "Maschine: Menge Einheit"
function sumsByPerson(entries) {
  const people = new Map();
  for (const e of entries.filter((x) => x.status === "confirmed")) {
    const who = e.user_id ? personName(e.user_id) : `${e.guest_name} (ohne Konto)`;
    if (!people.has(who)) people.set(who, new Map());
    const key = e.machine_id + "|" + e.unit;
    const m = people.get(who);
    m.set(key, (m.get(key) || 0) + Number(e.amount));
  }
  return [...people.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], "de"))
    .map(([who, m]) => [who, [...m.entries()].map(([k, v]) => { const [mid, u] = k.split("|"); return `${machineName(Number(mid))}: ${fmtAmount(v, u)}`; })]);
}

function sumsByMachine(entries) {
  const m = new Map();
  for (const e of entries) {
    const key = e.machine_id + "|" + e.unit;
    m.set(key, (m.get(key) || 0) + Number(e.amount));
  }
  return [...m.entries()].map(([k, v]) => { const [mid, u] = k.split("|"); return [machineName(Number(mid)), fmtAmount(v, u)]; });
}

async function viewLeistungen(main, current) {
  const thisYear = new Date().getFullYear();
  const year = state.usageYear || thisYear;
  const { data, error } = await sb
    .from("usage_entries")
    .select("*")
    .gte("work_date", `${year}-01-01`)
    .lte("work_date", `${year}-12-31`)
    .order("work_date", { ascending: false })
    .order("id", { ascending: false });
  if (!current()) return;
  if (error) toast(errText(error), "err");
  const entries = data || [];
  const me = state.me.id;

  // Jahr wählen
  const years = [];
  for (let y = thisYear; y >= Math.min(year, thisYear - 3); y--) years.push(y);
  const ySel = h(
    "select",
    { value: String(year), onchange: (e) => { state.usageYear = Number(e.target.value); render(); } },
    years.map((y) => h("option", { value: String(y) }, String(y)))
  );

  // Formular
  const usable = state.machines.filter((m) => m.active && m.usage_unit && canUse(m));
  let formCard;
  if (!usable.length) {
    formCard = h(
      "div",
      { class: "card" },
      h("h3", {}, "Leistung eintragen"),
      h("p", { class: "hint" }, isAdmin()
        ? "Lege unter „Verwaltung → Maschinen“ bei „Leistungen erfassen“ fest, ob Stunden, Fuhren oder Hektar erfasst werden."
        : "Bei deinen Maschinen werden derzeit keine Leistungen erfasst.")
    );
  } else {
    const unitLabel = h("span", { class: "unit" });
    const unitLabel2 = h("span", { class: "unit" });
    const fMachine = h(
      "select",
      { onchange: () => applyMachine() },
      usable.map((m) => h("option", { value: String(m.id) }, m.name))
    );
    // Vorschlag: heute 07:00 abgeholt, jetzt (auf Viertelstunde gerundet) zurückgestellt
    const nowQ = new Date(); nowQ.setMinutes(Math.round(nowQ.getMinutes() / 15) * 15, 0, 0);
    const pickDefault = at(new Date(), 7) < nowQ ? at(new Date(), 7) : nowQ;
    const fPickup = h("input", { type: "datetime-local", required: true, value: toInput(pickDefault) });
    const fReturn = h("input", { type: "datetime-local", required: true, value: toInput(nowQ), min: toInput(pickDefault) });
    fPickup.addEventListener("change", () => {
      fReturn.min = fPickup.value;
      if (fReturn.value < fPickup.value) fReturn.value = fPickup.value;
    });
    const fStart = h("input", { type: "number", required: true, min: "0" });
    const fEnd = h("input", { type: "number", required: true, min: "0" });
    const fNote = h("input", { type: "text", maxlength: "300", placeholder: "Notiz (optional), z. B. Feld, Arbeit" });
    const noteText = h("span", {}, "Notiz");
    const diff = h("div", { class: "diff" });
    const meterHint = h("p", { class: "hint" });
    const curMachine = () => machineById(Number(fMachine.value));
    const round2 = (n) => Math.round(n * 100) / 100;

    // Differenz live anzeigen
    const showDiff = () => {
      const m = curMachine();
      if (fStart.value === "" || fEnd.value === "") { diff.textContent = ""; diff.className = "diff"; return; }
      const d = round2(Number(fEnd.value) - Number(fStart.value));
      diff.textContent = d > 0 ? `= ${fmtAmount(d, m.usage_unit)}` : "Der Endstand muss größer als der Anfangsstand sein.";
      diff.className = "diff" + (d > 0 ? "" : " bad");
    };
    fStart.addEventListener("input", showDiff);
    fEnd.addEventListener("input", showDiff);

    // Maschine gewählt: Einheit, Ganzzahl bei Fuhren, letzten Zählerstand vorausfüllen
    function applyMachine() {
      const m = curMachine();
      const u = m?.usage_unit;
      const whole = u === "fuhren";
      unitLabel.textContent = unitLabel2.textContent = UNITS[u] || "";
      for (const f of [fStart, fEnd]) {
        f.step = whole ? "1" : "any";
        f.inputMode = whole ? "numeric" : "decimal";
      }
      const last = m?.meter_reading != null ? Number(m.meter_reading) : null;
      fStart.value = last != null ? String(last) : "";
      fEnd.value = "";
      fEnd.placeholder = whole ? "z. B. 30" : "z. B. 1238,5";
      fStart.placeholder = whole ? "z. B. 20" : "z. B. 1234,5";
      meterHint.textContent = last != null
        ? `Letzter Zählerstand: ${fmtNum(last)} ${UNITS[u]}`
        : "Noch kein Zählerstand bekannt – bitte den Anfangsstand vom Zähler ablesen.";
      showDiff();
    }
    applyMachine();

    const members = Object.values(state.profiles)
      .filter((p) => (p.role === "user" || p.role === "admin") && p.id !== me)
      .sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "de"));
    const fGuest = h("input", { type: "text", maxlength: "100", placeholder: "Name der Person" });
    const guestLabel = h("label", { hidden: true }, "Name der Person", fGuest);
    const fFor = h(
      "select",
      {
        onchange: () => {
          guestLabel.hidden = fFor.value !== "guest";
          if (!guestLabel.hidden) fGuest.focus();
          const forMember = fFor.value !== "me" && fFor.value !== "guest";
          noteText.textContent = forMember ? "Grund / Arbeit (Pflicht – wird dem Mitglied zur Bestätigung angezeigt)" : "Notiz";
          fNote.required = forMember;
          fNote.placeholder = forMember ? "z. B. Wiese gemäht, Gülle ausgebracht" : "Notiz (optional), z. B. Feld, Arbeit";
        },
      },
      h("option", { value: "me" }, "Mich selbst"),
      members.length > 0 && h("optgroup", { label: "Mitglieder (Lohndienst)" }, members.map((p) => h("option", { value: p.id }, p.full_name || p.email))),
      h("option", { value: "guest" }, "Andere Person (ohne Konto) …")
    );
    const fBtn = h("button", { type: "submit" }, "Eintragen");

    formCard = h(
      "form",
      {
        class: "booking stack",
        onsubmit: async (e) => {
          e.preventDefault();
          const machine = curMachine();
          const start = Number(fStart.value);
          const end = Number(fEnd.value);
          if (fStart.value === "" || fEnd.value === "") return toast("Bitte Anfangs- und Endstand eingeben.", "err");
          if (!(end > start)) return toast("Der Endstand muss größer als der Anfangsstand sein.", "err");
          if (machine.usage_unit === "fuhren" && (!Number.isInteger(start) || !Number.isInteger(end)))
            return toast("Fuhren können nur als ganze Zahl eingetragen werden.", "err");
          const last = machine.meter_reading != null ? Number(machine.meter_reading) : null;
          if (last != null && start !== last &&
              !confirm(`Der Anfangsstand (${fmtNum(start)}) passt nicht zum letzten Zählerstand (${fmtNum(last)}).\n\nTrotzdem eintragen?`))
            return;
          const pickAt = new Date(fPickup.value);
          const retAt = new Date(fReturn.value);
          if (isNaN(pickAt) || isNaN(retAt)) return toast("Bitte Abholung und Rückstellung mit Datum und Uhrzeit angeben.", "err");
          if (retAt < pickAt) return toast("Die Rückstellung darf nicht vor der Abholung liegen.", "err");
          const who = fFor.value;
          const guest = fGuest.value.trim();
          if (who === "guest" && !guest) return toast("Bitte den Namen der Person eingeben.", "err");
          if (who !== "me" && who !== "guest" && !fNote.value.trim())
            return toast("Bitte einen Grund angeben – das Mitglied sieht ihn bei der Bestätigung.", "err");
          const amount = round2(end - start);
          fBtn.disabled = true;
          const { error } = await sb.from("usage_entries").insert({
            machine_id: machine.id,
            user_id: who === "me" ? me : who === "guest" ? null : who,
            guest_name: who === "guest" ? guest : null,
            created_by: me,
            work_date: fPickup.value.slice(0, 10),
            pickup_at: pickAt.toISOString(),
            return_at: retAt.toISOString(),
            start_reading: start,
            end_reading: end,
            amount,
            note: fNote.value.trim() || null,
          });
          fBtn.disabled = false;
          if (error) return toast(errText(error), "err");
          const forText = who === "me" ? "" : ` für ${who === "guest" ? guest : personName(who)}`;
          toast(who !== "me" && who !== "guest"
            ? `${fmtAmount(amount, machine.usage_unit)} ${machine.name}${forText} eingetragen. ${personName(who)} muss noch bestätigen.`
            : `${fmtAmount(amount, machine.usage_unit)} ${machine.name}${forText} eingetragen.`);
          state.usageYear = Number(fPickup.value.slice(0, 4));
          await loadBase(); // neuen Zählerstand holen
          render();
        },
      },
      h("label", {}, "Maschine", fMachine),
      meterHint,
      h("label", {}, "Für wen", fFor),
      guestLabel,
      h("div", { class: "row" }, h("label", {}, "Abgeholt (Datum & Uhrzeit)", fPickup), h("label", {}, "Zurückgestellt (Datum & Uhrzeit)", fReturn)),
      h("div", { class: "row" },
        h("label", {}, "Anfangsstand", h("div", { class: "amount" }, fStart, unitLabel2)),
        h("label", {}, "Endstand", h("div", { class: "amount" }, fEnd, unitLabel))),
      diff,
      h("label", {}, noteText, fNote),
      fBtn
    );
    formCard = fold("lst-form", "Leistung eintragen", formCard);
  }

  // Ein Eintrag als Listenzeile
  const fmtCreated = (t) => new Date(t).toLocaleString("de-AT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const entryRow = (e) =>
    h(
      "li",
      {},
      h(
        "div",
        {},
        h("strong", {}, fmtAmount(e.amount, e.unit), " · für ", bookingWho(e, "dich")),
        e.status === "pending" && h("div", {}, h("span", { class: "status pending" }, "wartet auf Bestätigung")),
        e.status === "rejected" && h("div", {}, h("span", { class: "status rejected" }, "abgelehnt"), e.response_note && h("span", { class: "hint" }, " – ", e.response_note)),
        e.status === "pending" && e.user_id === state.me.id && h("div", { class: "actions" },
          h("button", { class: "small", onclick: () => respond(e, true) }, "Bestätigen"),
          h("button", { class: "secondary small", onclick: () => respond(e, false) }, "Ablehnen")),
        e.pickup_at
          ? h("div", { class: "hint" }, "Abgeholt ", fmtDT(e.pickup_at), h("br"), "Zurückgestellt ", fmtDT(e.return_at || e.pickup_at))
          : h("div", { class: "hint" }, fmtDate(e.work_date)),
        e.start_reading != null && h("div", { class: "hint" }, `Zähler ${fmtNum(e.start_reading)} → ${fmtNum(e.end_reading)}`),
        bookedBy(e),
        h("div", { class: "hint small" }, "Eingetragen am ", fmtCreated(e.created_at)),
        e.note && h("div", { class: "note" }, e.note)
      ),
      canDeleteEntry(e) &&
        h("button", {
          class: "secondary small",
          onclick: async () => {
            if (!confirm(`Eintrag „${machineName(e.machine_id)}: ${fmtAmount(e.amount, e.unit)}“ wirklich löschen?`)) return;
            const { error } = await sb.from("usage_entries").delete().eq("id", e.id);
            if (error) return toast(errText(error), "err");
            toast("Eintrag gelöscht.");
            await loadBase(); // Zählerstand der Maschine aktualisieren
            render();
          },
        }, "Löschen")
    );

  // Einträge nach Maschine gruppiert, jede Maschine aufklappbar
  const byMachine = (list, keyPrefix) => {
    const groups = new Map();
    for (const e of list) {
      if (!groups.has(e.machine_id)) groups.set(e.machine_id, []);
      groups.get(e.machine_id).push(e);
    }
    return [...groups.entries()]
      .sort((a, b) => machineName(a[0]).localeCompare(machineName(b[0]), "de"))
      .map(([mid, items]) => {
        const total = items.filter((e) => e.status === "confirmed").reduce((sum, e) => sum + Number(e.amount), 0);
        const open = items.filter((e) => e.status === "pending").length;
        return fold(
          keyPrefix + mid,
          [machineName(mid), h("span", { class: "hint" }, ` – ${fmtAmount(total, items[0].unit)} · ${items.length} ${items.length === 1 ? "Eintrag" : "Einträge"}${open ? ` · ${open} offen` : ""}`)],
          h("ul", { class: "list" }, items.map(entryRow)),
          { cls: "sub" }
        );
      });
  };

  // Meine Leistungen (für mich verrechnet)
  const mine = entries.filter((e) => e.user_id === me);
  const myCard = h(
    "div",
    { class: "card" },
    h("div", { class: "head-row" }, h("h3", {}, "Meine Leistungen"), h("label", { class: "inline" }, "Jahr ", ySel)),
    mine.length ? byMachine(mine, "lst-my-") : h("p", { class: "hint" }, `Für ${year} ist noch nichts für dich eingetragen.`)
  );

  // Übersicht für Admin / Verantwortliche
  let overview = null;
  const personList = (rows) =>
    rows.length
      ? h("ul", { class: "list" }, rows.map(([who, items]) => h("li", {}, h("div", {}, h("strong", {}, who), items.map((t) => h("div", { class: "hint" }, t))))))
      : h("p", { class: "hint" }, "Noch keine Einträge.");
  if (isAdmin()) {
    overview = fold("lst-overview", `Übersicht aller Mitglieder ${year}`, personList(sumsByPerson(entries)));
  } else if (myMachines().length) {
    const ids = new Set(myMachines().map((m) => m.id));
    overview = fold("lst-overview", `Meine Maschinen – wer hat wie viel ${year}`, personList(sumsByPerson(entries.filter((e) => ids.has(e.machine_id)))));
  }

  // Alle Einträge, die ich sehen darf
  const listCard = fold(
    "lst-entries",
    `Alle Einträge ${year} (${entries.length})`,
    entries.length ? byMachine(entries, "lst-all-") : h("p", { class: "hint" }, "Keine Einträge.")
  );

  main.append(...[formCard, myCard, overview, listCard].filter(Boolean));
}

// --- Verwaltung (Administrator) --------------------------------------

async function viewAdmin(main) {
  const people = Object.values(state.profiles).sort((a, b) =>
    a.role === "pending" && b.role !== "pending" ? -1 : b.role === "pending" && a.role !== "pending" ? 1 : (a.full_name || "").localeCompare(b.full_name || "", "de")
  );
  const members = people.filter((p) => p.role === "user" || p.role === "admin");
  const roleNames = { pending: "Wartet auf Freischaltung", user: "Mitglied", admin: "Administrator", blocked: "Gesperrt" };


  async function setRole(p, role) {
    const { error } = await sb.from("profiles").update({ role }).eq("id", p.id);
    if (error) return toast(errText(error), "err");
    toast(role === "user" && p.role === "pending"
      ? `${p.full_name || p.email} freigeschaltet. Gib jetzt unten bei den Maschinen frei, was gebucht werden darf.`
      : `${p.full_name || p.email}: ${roleNames[role]}`);
    await loadBase();
    render();
  }

  // Mitglieder
  const memberRow = (p) => {
        const self = p.id === state.me.id;
        const managed = state.machines.filter((m) => isManagerOf(m, p.id)).map((m) => m.name);
        const allowed = state.machines.filter((m) => !isManagerOf(m, p.id) && state.access.has(m.id + ":" + p.id)).map((m) => m.name);
        return h(
          "li",
          { class: p.role === "pending" ? "pending" : "" },
          h(
            "div",
            {},
            h("strong", {}, p.full_name || "(ohne Namen)"),
            h("div", { class: "hint" }, [p.email, p.phone].filter(Boolean).join(" · ")),
            managed.length > 0 && h("div", { class: "hint" }, "Verantwortlich für: ", managed.join(", ")),
            p.role === "user" && h("div", { class: "hint" }, "Darf buchen: ", [...managed, ...allowed].join(", ") || "noch keine Maschine")
          ),
          p.role === "pending"
            ? h("div", { class: "actions" },
                h("button", { class: "small", onclick: () => setRole(p, "user") }, "Freischalten"),
                h("button", { class: "secondary small", onclick: () => setRole(p, "blocked") }, "Sperren"),
                h("button", { class: "secondary small danger", onclick: () => deleteUser(p) }, "Löschen"))
            : h("div", { class: "actions" },
                h(
                  "select",
                  { value: p.role, disabled: self, title: self ? "Die eigene Rolle kann nicht geändert werden" : null, onchange: (e) => setRole(p, e.target.value) },
                  Object.entries(roleNames).map(([k, v]) => h("option", { value: k }, v))
                ),
                !self && h("button", { class: "secondary small", onclick: () => resetPassword(p) }, "Neues Passwort"),
                !self && h("button", { class: "secondary small danger", onclick: () => deleteUser(p) }, "Löschen")
              )
        );
  };

  async function resetPassword(p) {
    const n = p.full_name || p.email;
    if (!confirm(`Für „${n}“ ein neues Passwort erzeugen?\n\nDas alte Passwort funktioniert danach nicht mehr.`)) return;
    const { data, error } = await sb.rpc("admin_reset_password", { p_id: p.id });
    if (error) return toast(errText(error), "err");
    modal(
      "Neues Passwort",
      h("p", {}, "Neues Passwort für ", h("strong", {}, n), ":"),
      h("p", { class: "big-code" }, data),
      h("p", { class: "hint" }, "Gib es der Person weiter (z. B. telefonisch). Sie meldet sich mit ihrer Telefonnummer und diesem Passwort an und kann es unter „Mein Bereich → Passwort ändern“ ändern. Dieses Passwort wird nur jetzt angezeigt."),
      h("button", { onclick: closeModal }, "Fertig")
    );
  }

  async function deleteUser(p) {
    const n = p.full_name || p.email;
    if (!confirm(`Konto von „${n}“ endgültig löschen?\n\nDie Person kann sich danach nicht mehr anmelden. Ihre Buchungen und Leistungen bleiben als „${n} (ohne Konto)“ erhalten.`)) return;
    const { error } = await sb.rpc("admin_delete_user", { p_id: p.id });
    if (error) return toast(errText(error), "err");
    toast(`Konto von ${n} gelöscht.`);
    await loadBase();
    render();
  }
  const groups = [
    ["pending", "Warten auf Freischaltung", false],
    ["member", "Mitglieder", false],
    ["blocked", "Gesperrt", false],
  ];
  const groupOf = (p) => (p.role === "pending" ? "pending" : p.role === "blocked" ? "blocked" : "member");
  const memberCard = h(
    "div",
    { class: "card" },
    h("h3", {}, "Mitglieder"),
    groups
      .map(([g, label, open]) => {
        const list = people.filter((p) => groupOf(p) === g);
        if (!list.length) return null;
        return fold("adm-" + g, `${label} (${list.length})`, h("ul", { class: "list" }, list.map(memberRow)), { open, cls: "sub" });
      })
  );

  // Neue Maschine
  const nName = h("input", { type: "text", required: true, placeholder: "z. B. Steyr 6150 CVT" });
  const nDesc = h("input", { type: "text", placeholder: "Beschreibung (optional), z. B. Standort, Hinweise" });
  // Neue Maschine: Verantwortliche ankreuzen
  const nMgrBoxes = members.map((p) => ({ p, cb: h("input", { type: "checkbox" }) }));
  const nMgr = h("fieldset", { class: "access" }, h("legend", {}, "Verantwortliche (mehrere möglich)"),
    nMgrBoxes.length ? nMgrBoxes.map(({ p, cb }) => h("label", { class: "check" }, cb, " ", p.full_name || p.email)) : h("p", { class: "hint" }, "Noch keine Mitglieder."));
  const nUnit = unitSelect("");
  const nMeter = h("input", { type: "number", min: "0", step: "any", inputmode: "decimal", placeholder: "z. B. 1234,5" });
  const addForm = h(
    "form",
    {
      class: "stack",
      onsubmit: async (e) => {
        e.preventDefault();
        const { data: created, error } = await sb.from("machines").insert({
          name: nName.value.trim(),
          description: nDesc.value.trim() || null,
          usage_unit: nUnit.value || null,
          meter_base: nMeter.value === "" ? null : Number(nMeter.value),
        }).select("id").single();
        if (error) return toast(errText(error), "err");
        const chosen = nMgrBoxes.filter((x) => x.cb.checked).map((x) => ({ machine_id: created.id, user_id: x.p.id }));
        if (chosen.length) {
          const { error: e2 } = await sb.from("machine_managers").insert(chosen);
          if (e2) toast(errText(e2), "err");
        }
        toast("Maschine angelegt.");
        await loadBase();
        render();
      },
    },
    nName,
    nDesc,
    nMgr,
    h("label", {}, "Leistungen erfassen", nUnit),
    h("label", {}, "Aktueller Zählerstand (optional)", nMeter),
    h("button", { type: "submit" }, "Anlegen")
  );

  // Bestehende Maschinen
  const machineRows = state.machines.map((m) => {
    const name = h("input", { type: "text", required: true, value: m.name });
    const desc = h("input", { type: "text", value: m.description || "", placeholder: "Beschreibung" });
    // Verantwortliche: Häkchen speichern sofort
    const mgr = h(
      "fieldset",
      { class: "access" },
      h("legend", {}, "Verantwortliche (mehrere möglich)"),
      members.length
        ? members.map((p) => {
            const cb = h("input", {
              type: "checkbox",
              checked: isManagerOf(m, p.id),
              onchange: async (e) => {
                cb.disabled = true;
                const { error } = e.target.checked
                  ? await sb.from("machine_managers").insert({ machine_id: m.id, user_id: p.id })
                  : await sb.from("machine_managers").delete().eq("machine_id", m.id).eq("user_id", p.id);
                cb.disabled = false;
                if (error) { e.target.checked = !e.target.checked; return toast(errText(error), "err"); }
                toast(`${p.full_name || p.email} ist ${e.target.checked ? "jetzt" : "nicht mehr"} verantwortlich für „${m.name}“.`);
                await loadBase();
                render();
              },
            });
            return h("label", { class: "check" }, cb, " ", p.full_name || p.email);
          })
        : h("p", { class: "hint" }, "Noch keine freigeschalteten Mitglieder."),
      h("p", { class: "hint" }, "Verantwortliche dürfen ihre Maschine immer buchen, für andere buchen, sehen alle Buchungen und Leistungen der Maschine und werden bei Buchungen benachrichtigt.")
    );
    const unit = unitSelect(m.usage_unit);
    const meterNow = m.meter_reading != null ? String(Number(m.meter_reading)) : "";
    const meter = h("input", { type: "number", min: "0", step: "any", inputmode: "decimal", value: meterNow, placeholder: "z. B. 1234,5" });
    const act = h("input", { type: "checkbox", checked: m.active });
    const users = members.filter((p) => p.role === "user");
    const accessBox = h(
      "fieldset",
      { class: "access" },
      h("legend", {}, "Darf buchen"),
      users.length
        ? users.map((p) => {
            const isMgr = isManagerOf(m, p.id);
            const cb = h("input", {
              type: "checkbox",
              checked: isMgr || state.access.has(m.id + ":" + p.id),
              disabled: isMgr,
              title: isMgr ? "Der Verantwortliche darf seine Maschine immer buchen" : null,
              onchange: async (e) => {
                cb.disabled = true;
                const { error } = e.target.checked
                  ? await sb.from("machine_access").insert({ machine_id: m.id, user_id: p.id })
                  : await sb.from("machine_access").delete().eq("machine_id", m.id).eq("user_id", p.id);
                cb.disabled = false;
                if (error) { e.target.checked = !e.target.checked; return toast(errText(error), "err"); }
                const key = m.id + ":" + p.id;
                e.target.checked ? state.access.add(key) : state.access.delete(key);
                toast(`${p.full_name || p.email} ${e.target.checked ? "darf" : "darf nicht mehr"} „${m.name}“ buchen.`);
              },
            });
            return h("label", { class: "check" }, cb, " ", p.full_name || p.email, isMgr && h("span", { class: "hint" }, " (verantwortlich)"));
          })
        : h("p", { class: "hint" }, "Noch keine freigeschalteten Mitglieder."),
      h("p", { class: "hint" }, "Administratoren dürfen immer alle Maschinen buchen.")
    );
    const unitText = m.usage_unit ? UNITS[m.usage_unit] : null;
    return fold(
      "adm-m-" + m.id,
      [
        m.name,
        h("span", { class: "hint" },
          " – ", managerNames(m) || "kein Verantwortlicher",
          unitText ? ` · ${unitText}` : "",
          unitText && m.meter_reading != null ? ` (Stand ${fmtNum(m.meter_reading)})` : "",
          !m.active ? " · deaktiviert" : ""),
      ],
      h("div", { class: "machine-edit" },
      h("div", { class: "stack" },
        name,
        desc,
        mgr,
        h("label", {}, "Leistungen erfassen", unit),
        h("label", {}, "Aktueller Zählerstand", meter),
        h("label", { class: "check" }, act, " buchbar (aktiv)"),
        accessBox),
      h(
        "div",
        { class: "actions" },
        h("button", {
          class: "small",
          onclick: async () => {
            const { error } = await sb
              .from("machines")
              .update({
                name: name.value.trim(),
                description: desc.value.trim() || null,
                usage_unit: unit.value || null,
                active: act.checked,
                // Zählerstand nur mitschicken, wenn er geändert wurde
                ...(meter.value !== meterNow ? { meter_base: meter.value === "" ? null : Number(meter.value) } : {}),
              })
              .eq("id", m.id);
            if (error) return toast(errText(error), "err");
            toast("Gespeichert.");
            await loadBase();
            render();
          },
        }, "Speichern"),
        h("button", {
          class: "secondary small danger",
          onclick: async () => {
            if (!confirm(`„${m.name}“ endgültig löschen? Alle Buchungen dieser Maschine werden ebenfalls gelöscht.\n\nTipp: Stattdessen „buchbar“ abhaken.`)) return;
            const { error } = await sb.from("machines").delete().eq("id", m.id);
            if (error) return toast(errText(error), "err");
            toast("Maschine gelöscht.");
            await loadBase();
            render();
          },
        }, "Löschen")
      )
      ),
      { cls: "sub" }
    );
  });

  main.append(
    memberCard,
    h(
      "div",
      { class: "card" },
      h("h3", {}, "Maschinen"),
      machineRows.length ? machineRows : h("p", { class: "hint" }, "Noch keine Maschinen."),
      fold("adm-new", "+ Neue Maschine anlegen", addForm, { cls: "sub" })
    )
  );
}


// =====================================================================
// Benachrichtigungen, Bestätigungen, Push
// =====================================================================

const fmtWhen = (t) => new Date(t).toLocaleString("de-AT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

// Ein gesperrtes Fenster (Bestätigung) lässt sich nur durch eine Antwort schließen
function closeModal(force = false) {
  const m = document.getElementById("modal");
  if (m && (force === true || !m.dataset.locked)) m.remove();
}
function modal(title, ...content) {
  if (document.getElementById("modal")?.dataset.locked) return null; // erst bestätigen
  closeModal();
  const ov = h(
    "div",
    { class: "modal", id: "modal", onclick: (e) => { if (e.target === ov) closeModal(); } },
    h(
      "div",
      { class: "modal-box", role: "dialog", "aria-modal": "true" },
      h("div", { class: "modal-head" }, h("h3", {}, title), h("button", { class: "link close-x", onclick: () => closeModal(), "aria-label": "Schließen" }, "✕")),
      ...content
    )
  );
  document.body.append(ov);
  return ov;
}

async function logout() {
  // Push auf diesem Gerät abmelden, damit der Nächste nichts Fremdes bekommt
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await sb.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      await sub.unsubscribe();
    }
  } catch { /* egal */ }
  state.unread = 0;
  sb.auth.signOut();
}

// --- Glocke ---
async function refreshBell() {
  if (!isMember()) return;
  const { count } = await sb.from("notifications").select("id", { count: "exact", head: true }).is("read_at", null);
  state.unread = count || 0;
  const el = document.getElementById("bell-count");
  if (el) { el.textContent = String(state.unread || ""); el.hidden = !state.unread; }
}

async function openNotifications() {
  const { data, error } = await sb.from("notifications").select("*").order("created_at", { ascending: false }).limit(40);
  if (error) return toast(errText(error), "err");
  const list = data || [];
  const goTo = (n) => {
    const t = n.url ? new URL(n.url, location.origin).searchParams.get("tab") : null;
    closeModal();
    if (t) { state.tab = t; render(); }
  };
  modal(
    "Benachrichtigungen",
    list.length
      ? h(
          "ul",
          { class: "list notif-list" },
          list.map((n) =>
            h(
              "li",
              { class: n.read_at ? "" : "unread", onclick: () => goTo(n) },
              h("div", {}, h("strong", {}, n.title), n.body && h("div", {}, n.body), h("div", { class: "hint small" }, fmtWhen(n.created_at)))
            )
          )
        )
      : h("p", { class: "hint" }, "Noch keine Benachrichtigungen."),
    list.length > 0 && h("div", { class: "actions" },
      h("button", {
        class: "secondary small",
        onclick: async () => {
          if (!confirm("Alle Benachrichtigungen löschen?")) return;
          await sb.from("notifications").delete().eq("user_id", state.me.id);
          closeModal();
          refreshBell();
        },
      }, "Alle löschen"))
  );
  // als gelesen markieren
  if (list.some((n) => !n.read_at)) {
    await sb.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
    refreshBell();
  }
}

// --- Bestätigen / Ablehnen ---
async function respond(e, accept, reason) {
  if (!accept && reason === undefined) {
    reason = prompt("Grund für die Ablehnung (optional):", "");
    if (reason === null) return false; // abgebrochen
  }
  const { error } = await sb.rpc("respond_usage", { p_id: e.id, p_accept: accept, p_note: reason || null });
  if (error) { toast(errText(error), "err"); return false; }
  toast(accept ? "Bestätigt." : "Abgelehnt.");
  if (!document.getElementById("modal")) render();
  return true;
}

async function checkPending() {
  if (!isMember()) return;
  if (document.getElementById("modal")?.dataset.locked) return; // Bestätigung ist schon offen
  const { data } = await sb
    .from("usage_entries")
    .select("*")
    .eq("user_id", state.me.id)
    .eq("status", "pending")
    .order("created_at");
  const list = data || [];
  if (!list.length) return;

  const cards = list.map((e) => {
    const reasonBox = h("input", { type: "text", maxlength: "300", placeholder: "Grund für die Ablehnung (optional)" });
    const rejectArea = h("div", { class: "stack", hidden: true },
      reasonBox,
      h("button", { class: "secondary small danger", onclick: async () => { if (await respond(e, false, reasonBox.value.trim())) done(card); } }, "Ablehnung senden"));
    const card = h(
      "div",
      { class: "confirm-card" },
      h("p", {}, h("strong", {}, personName(e.created_by)), " möchte dir ", h("strong", {}, fmtAmount(e.amount, e.unit)), " auf ", h("strong", {}, machineName(e.machine_id)), " einbuchen."),
      e.note && h("p", {}, "Grund: ", h("em", {}, e.note)),
      e.pickup_at && h("p", { class: "hint" }, "Abgeholt ", fmtDT(e.pickup_at), h("br"), "Zurückgestellt ", fmtDT(e.return_at || e.pickup_at)),
      e.start_reading != null && h("p", { class: "hint" }, `Zähler ${fmtNum(e.start_reading)} → ${fmtNum(e.end_reading)}`),
      h("p", { class: "hint small" }, "Eingetragen am ", fmtWhen(e.created_at)),
      h("div", { class: "actions" },
        h("button", { onclick: async () => { if (await respond(e, true)) done(card); } }, "✓ Bestätigen"),
        h("button", { class: "secondary danger", onclick: () => { rejectArea.hidden = false; reasonBox.focus(); } }, "✕ Ablehnen")),
      rejectArea
    );
    return card;
  });

  function done(card) {
    card.remove();
    if (!document.querySelector(".confirm-card")) { closeModal(true); render(); }
  }

  closeModal(); // z. B. offene Benachrichtigungsliste schließen
  const ov = modal(list.length === 1 ? "Bitte bestätigen" : `Bitte bestätigen (${list.length})`, ...cards,
    h("p", { class: "hint" }, "Bitte jeden Eintrag bestätigen oder ablehnen, damit es weitergeht."));
  if (!ov) return;
  ov.dataset.locked = "1"; // kein Schließen, kein "später"
  ov.querySelector(".close-x")?.remove();
}

// --- Push aufs Handy ---
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function b64ToU8(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function saveSub(sub) {
  const j = sub.toJSON();
  return sb.rpc("save_push_subscription", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
}

// Beim Start: vorhandenes Abo diesem Konto zuordnen
async function syncPush() {
  try {
    if (!pushSupported() || Notification.permission !== "granted") return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) await saveSub(sub);
  } catch { /* egal */ }
}

async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") { toast("Benachrichtigungen wurden nicht erlaubt.", "err"); return false; }
  const { data: key, error } = await sb.rpc("get_push_public_key");
  if (error || !key) { toast("Push ist auf dem Server noch nicht bereit.", "err"); return false; }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(key) });
  const { error: e2 } = await saveSub(sub);
  if (e2) { toast(errText(e2), "err"); return false; }
  toast("Benachrichtigungen sind auf diesem Gerät aktiv.");
  return true;
}

function pushCard() {
  const status = h("p", {}, "Wird geprüft …");
  const onBtn = h("button", { hidden: true }, "Benachrichtigungen aktivieren");
  const testBtn = h("button", { class: "secondary", hidden: true }, "Test-Benachrichtigung senden");
  const offBtn = h("button", { class: "secondary", hidden: true }, "Auf diesem Gerät ausschalten");
  const card = fold("push", "🔔 Benachrichtigungen aufs Handy", h("div", { class: "stack" }, status, onBtn, testBtn, offBtn,
    h("p", { class: "hint" }, "Du bekommst eine Nachricht, wenn deine Maschine gebucht wird oder jemand für dich Leistungen einträgt. Das muss auf jedem Gerät einzeln eingeschaltet werden.")));

  async function update() {
    onBtn.hidden = testBtn.hidden = offBtn.hidden = true;
    if (!pushSupported()) {
      status.textContent = isIOS() && !isStandalone()
        ? "📱 iPhone: Tippe in Safari unten auf „Teilen“ (□↑) → „Zum Home-Bildschirm“. Öffne dann die App über das neue Symbol am Home-Bildschirm und komm hierher zurück."
        : "Dieser Browser unterstützt keine Push-Benachrichtigungen. Am besten Chrome (Android) oder Safari (iPhone, als App installiert) verwenden.";
      return;
    }
    if (Notification.permission === "denied") {
      status.textContent = "Benachrichtigungen sind für diese Seite blockiert. Bitte in den Einstellungen des Browsers bzw. Handys für diese Seite erlauben.";
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === "granted") {
      status.textContent = "✅ Auf diesem Gerät aktiv.";
      testBtn.hidden = offBtn.hidden = false;
    } else {
      status.textContent = "Auf diesem Gerät noch nicht aktiv.";
      onBtn.hidden = false;
    }
  }
  onBtn.onclick = async () => { onBtn.disabled = true; await enablePush(); onBtn.disabled = false; update(); };
  testBtn.onclick = async () => {
    const { error } = await sb.rpc("send_test_notification");
    if (error) return toast(errText(error), "err");
    toast("Test verschickt – sollte gleich am Handy erscheinen.");
    setTimeout(refreshBell, 1500);
  };
  offBtn.onclick = async () => {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await sb.from("push_subscriptions").delete().eq("endpoint", sub.endpoint); await sub.unsubscribe(); }
    toast("Auf diesem Gerät ausgeschaltet.");
    update();
  };
  update();
  return card;
}


// =====================================================================
// Auswertung (nur Administrator) mit PDF
// =====================================================================

// PDF-Bibliotheken erst laden, wenn sie gebraucht werden
let pdfLib;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement("script");
    el.src = src;
    el.onload = resolve;
    el.onerror = () => reject(new Error("PDF-Werkzeug konnte nicht geladen werden. Bitte Internet prüfen."));
    document.head.append(el);
  });
}
function getPdfLib() {
  if (!pdfLib) {
    pdfLib = (async () => {
      await loadScript("https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js");
      await loadScript("https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js");
      return window.jspdf.jsPDF;
    })().catch((e) => { pdfLib = null; throw e; });
  }
  return pdfLib;
}

const entryPerson = (e) => (e.user_id ? personName(e.user_id) : `${e.guest_name || "Unbekannt"} (ohne Konto)`);
const fmtD = (d) => new Date(d).toLocaleDateString("de-AT", { day: "2-digit", month: "2-digit", year: "numeric" });
const fmtDTshort = (d) => new Date(d).toLocaleString("de-AT", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

// Summen pro Person für eine Maschine (nur bestätigte)
function personTotals(entries) {
  const m = new Map();
  for (const e of entries) {
    const who = entryPerson(e);
    const cur = m.get(who) || { who, count: 0, sum: 0 };
    cur.count++;
    cur.sum += Number(e.amount);
    m.set(who, cur);
  }
  return [...m.values()].sort((a, b) => b.sum - a.sum || a.who.localeCompare(b.who, "de"));
}

async function viewAuswertung(main, current) {
  const thisYear = new Date().getFullYear();
  const a = state.report || { from: `${thisYear}-01-01`, to: `${thisYear}-12-31` };
  state.report = a;

  const { data, error } = await sb
    .from("usage_entries")
    .select("*")
    .gte("work_date", a.from)
    .lte("work_date", a.to)
    .order("work_date")
    .order("id");
  if (!current()) return;
  if (error) toast(errText(error), "err");
  const all = data || [];
  const confirmed = all.filter((e) => e.status === "confirmed");
  const openCount = all.filter((e) => e.status === "pending").length;

  // Zeitraum wählen
  const years = [];
  for (let y = thisYear; y >= thisYear - 5; y--) years.push(y);
  const yearOf = a.from.slice(0, 4) === a.to.slice(0, 4) && a.from.endsWith("-01-01") && a.to.endsWith("-12-31") ? a.from.slice(0, 4) : "";
  const ySel = h(
    "select",
    { value: yearOf, onchange: (e) => { if (e.target.value) { state.report = { from: `${e.target.value}-01-01`, to: `${e.target.value}-12-31` }; render(); } } },
    h("option", { value: "" }, "Eigener Zeitraum"),
    years.map((y) => h("option", { value: String(y) }, `Jahr ${y}`))
  );
  const fFrom = h("input", { type: "date", value: a.from });
  const fTo = h("input", { type: "date", value: a.to });
  const apply = () => {
    if (!fFrom.value || !fTo.value || fTo.value < fFrom.value) return toast("Bitte einen gültigen Zeitraum wählen.", "err");
    state.report = { from: fFrom.value, to: fTo.value };
    render();
  };
  const periodText = yearOf ? `Jahr ${yearOf}` : `${fmtD(a.from)} – ${fmtD(a.to)}`;

  const machines = state.machines.filter((m) => m.usage_unit || all.some((e) => e.machine_id === m.id));
  const btnAll = h("button", { onclick: () => makePdf(null) }, "📄 PDF für alle Maschinen");

  main.append(
    h(
      "div",
      { class: "card stack" },
      h("h3", {}, "Auswertung der Leistungen"),
      h("label", {}, "Zeitraum", ySel),
      h("div", { class: "row" }, h("label", {}, "Von", fFrom), h("label", {}, "Bis", fTo)),
      h("button", { class: "secondary", onclick: apply }, "Zeitraum übernehmen"),
      h("p", { class: "hint" }, `${periodText}: ${confirmed.length} bestätigte Einträge.`,
        openCount ? ` ${openCount} Einträge warten noch auf Bestätigung und sind nicht enthalten.` : ""),
      btnAll
    ),
    ...(machines.length
      ? machines.map((m) => {
          const list = confirmed.filter((e) => e.machine_id === m.id);
          const tot = personTotals(list);
          const sum = list.reduce((x, e) => x + Number(e.amount), 0);
          const unit = list[0]?.unit || m.usage_unit;
          return fold(
            "rep-" + m.id,
            [m.name, h("span", { class: "hint" }, ` – ${fmtAmount(sum, unit)} · ${list.length} ${list.length === 1 ? "Eintrag" : "Einträge"}`)],
            [
              tot.length
                ? h(
                    "table",
                    { class: "report" },
                    h("thead", {}, h("tr", {}, h("th", {}, "Person"), h("th", {}, "Einträge"), h("th", {}, UNITS[unit] || "Menge"), h("th", {}, "Anteil"))),
                    h(
                      "tbody",
                      {},
                      tot.map((t) =>
                        h("tr", {}, h("td", {}, t.who), h("td", {}, String(t.count)), h("td", {}, fmtNum(t.sum)), h("td", {}, sum ? `${Math.round((t.sum / sum) * 100)} %` : ""))
                      )
                    ),
                    h("tfoot", {}, h("tr", {}, h("td", {}, "Gesamt"), h("td", {}, String(list.length)), h("td", {}, fmtNum(sum)), h("td", {}, "100 %")))
                  )
                : h("p", { class: "hint" }, "Keine bestätigten Einträge in diesem Zeitraum."),
              h("button", { class: "secondary", onclick: () => makePdf(m) }, `📄 PDF für ${m.name}`),
            ]
          );
        })
      : [h("div", { class: "card" }, h("p", { class: "hint" }, "Bei keiner Maschine werden Leistungen erfasst."))])
  );

  // ---------- PDF erzeugen ----------
  async function makePdf(onlyMachine) {
    let jsPDF;
    try {
      toast("PDF wird erstellt …");
      jsPDF = await getPdfLib();
    } catch (e) {
      return toast(e.message, "err");
    }
    const doc = new jsPDF({ unit: "mm", format: "a4" });
    const green = [47, 107, 58];
    const W = doc.internal.pageSize.getWidth();
    const created = new Date().toLocaleString("de-AT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const list = onlyMachine ? [onlyMachine] : machines;

    const header = (title, sub) => {
      doc.setFillColor(...green);
      doc.rect(0, 0, W, 22, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(15);
      doc.text(title, 14, 10);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.text(sub, 14, 17);
      doc.setTextColor(0, 0, 0);
    };
    // Zahlen-Spalten auch in Kopf- und Summenzeile rechtsbündig
    const rightCols = (cols) => ({ didParseCell: (d) => { if (cols.includes(d.column.index)) d.cell.styles.halign = "right"; } });
    const tableStyle = { styles: { fontSize: 9, cellPadding: 1.8 }, headStyles: { fillColor: green }, footStyles: { fillColor: [231, 241, 232], textColor: 0, fontStyle: "bold" }, margin: { left: 14, right: 14 } };

    // Gesamtübersicht (nur bei allen Maschinen)
    if (!onlyMachine) {
      header("Leistungsauswertung – alle Maschinen", `${cfg.NAME || "Maschinengemeinschaft"} · ${periodText}`);
      doc.setFontSize(9);
      doc.text(`Erstellt am ${created}. Nur bestätigte Einträge.`, 14, 29);
      const rows = [];
      for (const m of list) {
        const ml = confirmed.filter((e) => e.machine_id === m.id);
        const unit = ml[0]?.unit || m.usage_unit;
        for (const t of personTotals(ml)) rows.push([m.name, t.who, String(t.count), `${fmtNum(t.sum)} ${UNITS[unit] || ""}`]);
        if (ml.length) rows.push([{ content: `Summe ${m.name}`, colSpan: 2, styles: { fontStyle: "bold" } }, String(ml.length), { content: fmtAmount(ml.reduce((x, e) => x + Number(e.amount), 0), unit), styles: { fontStyle: "bold" } }]);
      }
      doc.autoTable({ ...tableStyle, ...rightCols([2, 3]), startY: 34, head: [["Maschine", "Person", "Einträge", "Menge"]], body: rows.length ? rows : [["–", "Keine Einträge", "", ""]] });
    }

    // Je Maschine eine eigene Seite
    list.forEach((m, i) => {
      if (!onlyMachine || i > 0) doc.addPage();
      const ml = confirmed.filter((e) => e.machine_id === m.id);
      const unit = ml[0]?.unit || m.usage_unit;
      const sum = ml.reduce((x, e) => x + Number(e.amount), 0);
      header(`Leistungsauswertung – ${m.name}`, `${cfg.NAME || "Maschinengemeinschaft"} · ${periodText}`);
      doc.setFontSize(9);
      const mgr = managerNames(m) || "–";
      doc.text(`Verantwortlich: ${mgr}   ·   Erfasst in: ${UNITS[unit] || "–"}   ·   Erstellt am ${created}`, 14, 29);
      const pend = all.filter((e) => e.machine_id === m.id && e.status === "pending").length;
      if (pend) doc.text(`Hinweis: ${pend} Eintrag/Einträge warten noch auf Bestätigung und sind nicht enthalten.`, 14, 34);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.text("Summe pro Person", 14, pend ? 42 : 38);
      doc.setFont("helvetica", "normal");
      const tot = personTotals(ml);
      doc.autoTable({
        ...tableStyle,
        startY: pend ? 45 : 41,
        head: [["Person", "Einträge", UNITS[unit] || "Menge", "Anteil"]],
        body: tot.length ? tot.map((t) => [t.who, String(t.count), fmtNum(t.sum), sum ? `${Math.round((t.sum / sum) * 100)} %` : ""]) : [["Keine Einträge", "", "", ""]],
        foot: tot.length ? [["Gesamt", String(ml.length), fmtNum(sum), "100 %"]] : undefined,
        ...rightCols([1, 2, 3]),
      });

      let y = doc.lastAutoTable.finalY + 10;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.text("Alle Fahrten im Detail", 14, y);
      doc.setFont("helvetica", "normal");
      doc.autoTable({
        ...tableStyle,
        startY: y + 3,
        head: [["Abgeholt", "Zurück", "Person", "Zähler", UNITS[unit] || "Menge", "Notiz / eingetragen von"]],
        body: ml.length
          ? ml.map((e) => [
              e.pickup_at ? fmtDTshort(e.pickup_at) : fmtD(e.work_date),
              e.return_at ? fmtDTshort(e.return_at) : "",
              entryPerson(e),
              e.start_reading != null ? `${fmtNum(e.start_reading)} - ${fmtNum(e.end_reading)}` : "",
              fmtNum(e.amount),
              [e.note, e.created_by && e.created_by !== e.user_id ? `eingetr. von ${personName(e.created_by)}` : ""].filter(Boolean).join(" · "),
            ])
          : [["", "", "Keine Einträge", "", "", ""]],
        foot: ml.length ? [["", "", "Gesamt", "", fmtNum(sum), ""]] : undefined,
        columnStyles: { 5: { cellWidth: 52 } },
        ...rightCols([4]),
        styles: { fontSize: 8, cellPadding: 1.5 },
      });
    });

    // Seitenzahlen
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      doc.setPage(i);
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text(`Seite ${i} von ${n}`, W - 14, doc.internal.pageSize.getHeight() - 8, { align: "right" });
      doc.text(cfg.NAME || "Maschinenplaner", 14, doc.internal.pageSize.getHeight() - 8);
    }

    const safe = (t) => t.normalize("NFKD").replace(/[^\w-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
    const period = yearOf || `${a.from}_bis_${a.to}`;
    doc.save(`Auswertung_${period}_${safe(onlyMachine ? onlyMachine.name : "alle_Maschinen")}.pdf`);
  }
}
