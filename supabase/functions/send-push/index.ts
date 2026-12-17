// Maschinenplaner – Push-Benachrichtigungen verschicken
// Wird von der Datenbank (Trigger auf public.notifications) aufgerufen.
// Die VAPID-Schlüssel erzeugt die Funktion beim ersten Aufruf selbst und speichert sie in private.push_keys.
import webpush from "npm:web-push@3.6.7";
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });
const CONTACT = "mailto:misticlemens2000@gmail.com";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

async function vapidKeys() {
  const rows = await sql`select public_key, private_key from private.push_keys where id = 1`;
  if (rows.length) return rows[0];
  const k = webpush.generateVAPIDKeys();
  await sql`insert into private.push_keys (id, public_key, private_key)
            values (1, ${k.publicKey}, ${k.privateKey}) on conflict (id) do nothing`;
  return (await sql`select public_key, private_key from private.push_keys where id = 1`)[0];
}

Deno.serve(async (req) => {
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* leer */ }

  // Schlüssel anlegen (harmlos, gibt nur den öffentlichen Schlüssel zurück)
  if (body.action === "init") {
    const k = await vapidKeys();
    return json({ ok: true, publicKey: k.public_key });
  }

  // Selbsttest: verschlüsselt eine Nachricht an ein erfundenes Abo, ohne etwas zu senden
  if (body.action === "selftest") {
    const k = await vapidKeys();
    const ecdh = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", ecdh.publicKey));
    const b64u = (a: Uint8Array) => btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const details = webpush.generateRequestDetails(
      { endpoint: "https://example.invalid/push/test", keys: { p256dh: b64u(raw), auth: b64u(crypto.getRandomValues(new Uint8Array(16))) } },
      JSON.stringify({ title: "Test", body: "Test" }),
      { vapidDetails: { subject: CONTACT, publicKey: k.public_key, privateKey: k.private_key } },
    );
    return json({ ok: true, encryptedBytes: details.body.length, hasVapidHeader: !!details.headers.Authorization });
  }

  // Normale Benachrichtigung: nur mit dem geheimen Schlüssel aus der Datenbank
  const [cfg] = await sql`select hook_secret from private.app_config where id = 1`;
  if (!cfg || req.headers.get("x-hook-secret") !== cfg.hook_secret) return json({ error: "nicht erlaubt" }, 403);

  const id = Number(body.id);
  const [n] = await sql`select id, user_id, title, body, url from public.notifications where id = ${id}`;
  if (!n) return json({ error: "nicht gefunden" }, 404);

  const k = await vapidKeys();
  webpush.setVapidDetails(CONTACT, k.public_key, k.private_key);
  const subs = await sql`select endpoint, p256dh, auth from public.push_subscriptions where user_id = ${n.user_id}`;
  const payload = JSON.stringify({ title: n.title, body: n.body, url: n.url || "/", tag: "n" + n.id });

  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) {
        await sql`delete from public.push_subscriptions where endpoint = ${s.endpoint}`; // Abo abgelaufen
      } else {
        console.error("push failed", code, String(e));
      }
    }
  }
  return json({ ok: true, sent, total: subs.length });
});
