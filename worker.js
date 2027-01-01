const APP_ORIGIN = "https://curtisthearchmage0317-debug.github.io";
const MAX_ITEMS = 500;
const MAX_DAYS_AHEAD = 366;

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin === APP_ORIGIN ? APP_ORIGIN : "null",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}
function json(data, status = 200, origin = "") {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors(origin) }
  });
}
function validUuid(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function localDateTimeToEpoch(date, time, timeZone) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = target;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  for (let i = 0; i < 4; i++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(guess))
      .filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)]));
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day,
      parts.hour, parts.minute, parts.second);
    const adjustment = target - represented;
    guess += adjustment;
    if (adjustment === 0) break;
  }
  return guess;
}
function getSchedules(item, now, timeZone) {
  if (!item || item.completed || !item.time || !/^\d{4}-\d{2}-\d{2}$/.test(item.date || "") || !/^\d{2}:\d{2}$/.test(item.time || "")) return [];
  let due;
  try { due = localDateTimeToEpoch(item.date, item.time, timeZone); }
  catch { due = new Date(item.date + "T" + item.time + ":00Z").getTime(); }
  if (!Number.isFinite(due) || due <= now || due > now + MAX_DAYS_AHEAD * 86400000) return [];
  const title = String(item.title || "Scheduled item").slice(0, 100);
  const kind = item.kind === "event" ? "event" : "task";
  const candidates = [
    { key: "reminder", at: due - Math.max(1, Math.min(24, Number(item.reminderHours) || 1)) * 3600000,
      label: (Math.max(1, Math.min(24, Number(item.reminderHours) || 1)) + " hour(s) reminder") },
    { key: "custom", at: due - Math.max(1, Math.min(59, Number(item.alarmMinutes) || 30)) * 60000,
      label: (Math.max(1, Math.min(59, Number(item.alarmMinutes) || 30)) + " minute alarm") },
    { key: "15", at: due - 15 * 60000, label: "15-minute alarm" },
    { key: "5", at: due - 5 * 60000, label: "5-minute alarm" }
  ];
  const unique = new Map();
  for (const s of candidates) {
    if (s.at <= now) continue;
    const existing = unique.get(s.at);
    if (!existing || s.at > existing.at) unique.set(s.at, s);
  }
  return [...unique.values()].map(s => ({
    id: crypto.randomUUID(), itemId: String(item.id || crypto.randomUUID()).slice(0, 100),
    title, kind, dueAt: Math.floor(due / 1000), scheduledAt: Math.floor(s.at / 1000), label: s.label
  }));
}
async function sendOneSignal(env, reminder) {
  const response = await fetch("https://api.onesignal.com/notifications", {
    method: "POST",
    headers: {
      "Authorization": "Key " + env.ONESIGNAL_REST_API_KEY,
      "Content-Type": "application/json; charset=utf-8"
    },
    body: JSON.stringify({
      app_id: env.ONESIGNAL_APP_ID,
      target_channel: "push",
      include_aliases: { external_id: [reminder.device_id] },
      headings: { en: reminder.kind === "event" ? "Upcoming event" : "Task reminder" },
      contents: { en: reminder.title + " — " + reminder.label },
      url: "https://curtisthearchmage0317-debug.github.io/WeekWise/"
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.id) throw new Error("OneSignal send failed: " + JSON.stringify(result));
}
export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: {
        ...cors(origin), "Access-Control-Max-Age": "86400"
      }});
    }
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "WeekWise push scheduler" }, 200, origin);
    }
    if (request.method !== "POST" || url.pathname !== "/sync") {
      return json({ error: "Not found" }, 404, origin);
    }
    if (origin !== APP_ORIGIN) return json({ error: "Origin not allowed" }, 403, origin);
    let body;
    try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400, origin); }
    const deviceId = body?.deviceId;
    const items = body?.items;
    const timeZone = typeof body?.timeZone === "string" ? body.timeZone : "UTC";
    if (!validUuid(deviceId) || !Array.isArray(items) || items.length > MAX_ITEMS) {
      return json({ error: "Invalid device or item list" }, 400, origin);
    }
    try { new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date()); }
    catch { return json({ error: "Invalid time zone" }, 400, origin); }
    const now = Date.now();
    const reminders = items.flatMap(item => getSchedules(item, now, timeZone));
    await env.DB.prepare(
      "INSERT INTO devices (device_id, updated_at) VALUES (?, ?) ON CONFLICT(device_id) DO UPDATE SET updated_at = excluded.updated_at"
    ).bind(deviceId, Math.floor(now / 1000)).run();
    await env.DB.prepare("DELETE FROM reminders WHERE device_id = ? AND status = 'pending'").bind(deviceId).run();
    for (let i = 0; i < reminders.length; i += 80) {
      const batch = reminders.slice(i, i + 80).map(r => env.DB.prepare(
        "INSERT INTO reminders (id, device_id, item_id, title, kind, due_at, scheduled_at, label, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)"
      ).bind(r.id, deviceId, r.itemId, r.title, r.kind, r.dueAt, r.scheduledAt, r.label, Math.floor(now / 1000)));
      if (batch.length) await env.DB.batch(batch);
    }
    return json({ ok: true, scheduled: reminders.length }, 200, origin);
  },
  async scheduled(controller, env, ctx) {
    const now = Math.floor(Date.now() / 1000);
    const due = await env.DB.prepare(
      "SELECT id, device_id, item_id, title, kind, due_at, scheduled_at, label FROM reminders WHERE status = 'pending' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 50"
    ).bind(now).all();
    for (const reminder of due.results || []) {
      const claim = await env.DB.prepare(
        "UPDATE reminders SET status = 'sending' WHERE id = ? AND status = 'pending'"
      ).bind(reminder.id).run();
      if (!claim.meta || claim.meta.changes !== 1) continue;
      try {
        await sendOneSignal(env, reminder);
        await env.DB.prepare(
          "UPDATE reminders SET status = 'sent', sent_at = ? WHERE id = ?"
        ).bind(now, reminder.id).run();
      } catch (error) {
        console.error("Reminder send failed", reminder.id, String(error));
        await env.DB.prepare(
          "UPDATE reminders SET status = 'pending' WHERE id = ? AND status = 'sending'"
        ).bind(reminder.id).run();
      }
    }
  }
};