import { connect } from "cloudflare:sockets";

export default {
  async fetch(request, env, ctx) {
const json = (data, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

const toBase64Url = (bytes) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).split("+").join("-").split("/").join("_").replace(/=+$/g, "");
};

async function hashPassword(password, saltBytes) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: saltBytes,
      iterations: 100000,
    },
    key,
    256
  );

  return toBase64Url(new Uint8Array(bits));
}

function fromBase64Url(value) {
  const normal = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normal + "=".repeat((4 - normal.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function sha256Base64Url(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(digest));
}

async function sendBrevoSmtp(env, recipient, code) {
  if (!env.BREVO_SMTP_LOGIN || !env.BREVO_SMTP_KEY) {
    throw new Error("Brevo SMTP credentials are not configured.");
  }
  let socket;
  let reader;
  let writer;
  let buffer = "";
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  const attachStreams = (activeSocket) => {
    reader = activeSocket.readable.getReader();
    writer = activeSocket.writable.getWriter();
  };
  const readReply = async () => {
    const lines = [];
    while (true) {
      let end = buffer.indexOf("\r\n");
      while (end < 0) {
        const part = await reader.read();
        if (part.done) throw new Error("SMTP connection closed unexpectedly.");
        buffer += decoder.decode(part.value, { stream: true });
        end = buffer.indexOf("\r\n");
      }
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      lines.push(line);
      if (/^\d{3} /.test(line)) return lines.join("\n");
    }
  };
  const expect = async (codes) => {
    const reply = await readReply();
    const status = Number(reply.slice(0, 3));
    if (!codes.includes(status)) throw new Error("SMTP server returned " + status + ".");
    return reply;
  };
  const command = async (value, codes) => {
    await writer.write(encoder.encode(value + "\r\n"));
    return expect(codes);
  };

  try {
    socket = connect({ hostname: "smtp-relay.brevo.com", port: 587 }, { secureTransport: "starttls" });
    await socket.opened;
    attachStreams(socket);
    await expect([220]);
    await command("EHLO nxtrecords.jacobswevans.workers.dev", [250]);
    await command("STARTTLS", [220]);
    reader.releaseLock();
    writer.releaseLock();
    socket = socket.startTls();
    await socket.opened;
    buffer = "";
    attachStreams(socket);
    await command("EHLO nxtrecords.jacobswevans.workers.dev", [250]);
    const auth = btoa("\u0000" + env.BREVO_SMTP_LOGIN + "\u0000" + env.BREVO_SMTP_KEY);
    await command("AUTH PLAIN " + auth, [235]);
    await command("MAIL FROM:<accounts@nxtrecords.co.uk>", [250]);
    await command("RCPT TO:<" + recipient + ">", [250, 251]);
    await command("DATA", [354]);

    const message = [
      "From: NXT Records <accounts@nxtrecords.co.uk>",
      "To: <" + recipient + ">",
      "Subject: Your NXT Records sign-in code",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 7bit",
      "",
      "Your NXT Records sign-in code is " + code + ".",
      "It expires in 10 minutes.",
      "If you did not request this code, you can ignore this email."
    ].join("\r\n").replace(/(^|\r\n)\./g, "$1..");
    await writer.write(encoder.encode(message + "\r\n.\r\n"));
    await expect([250]);
    await command("QUIT", [221]);
  } finally {
    try { reader?.releaseLock(); } catch {}
    try { writer?.releaseLock(); } catch {}
    try { await socket?.close(); } catch {}
  }
}

function isSameOriginRequest(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function readCookie(request, name) {
  const cookieHeader = request.headers.get("Cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}

async function getSessionUser(request, env) {
  if (!env.DB) return null;
  const token = readCookie(request, "nxt_session");
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) return null;
  const tokenHash = await sha256Base64Url(token);
  return await env.DB.prepare(
    "SELECT users.id, users.email, users.role FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.revoked_at IS NULL AND sessions.expires_at > ? AND users.account_status = 'active' AND users.email_verified_at IS NOT NULL"
  ).bind(tokenHash, new Date().toISOString()).first();
}

async function saveArtistProfile(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (!(request.headers.get("content-type") || "").includes("application/json")) {
      return json({ success: false, error: "JSON request required." }, 415);
    }
    const raw = await request.text();
    if (raw.length > 8192) return json({ success: false, error: "Profile details are too long." }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ success: false, error: "Invalid request." }, 400); }
    const artistName = typeof body.artist_name === "string" ? body.artist_name.trim() : "";
    const biography = typeof body.biography === "string" ? body.biography.trim() : "";
    const country = typeof body.country === "string" ? body.country.trim() : "";
    if (artistName.length < 2 || artistName.length > 80) {
      return json({ success: false, error: "Artist name must be between 2 and 80 characters." }, 400);
    }
    if (biography.length > 1000 || country.length > 80) {
      return json({ success: false, error: "Biography or country is too long." }, 400);
    }
    await env.DB.prepare(
      "INSERT INTO artist_profiles (user_id, artist_name, biography, country) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET artist_name = excluded.artist_name, biography = excluded.biography, country = excluded.country"
    ).bind(account.id, artistName, biography || null, country || null).run();
    return json({ success: true, message: "Artist profile saved." });
  } catch {
    return json({ success: false, error: "Could not save your artist profile." }, 503);
  }
}


async function adminRoyalties(request, env) {
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    if (request.method === "GET") {
      const result = await env.DB.prepare(
        `SELECT royalty_entries.id, royalty_entries.release_id, royalty_entries.period,
                royalty_entries.gross_amount, royalty_entries.deductions, royalty_entries.net_amount,
                royalty_entries.currency, royalty_entries.payment_status, royalty_entries.notes,
                royalty_entries.created_at, royalty_entries.paid_at,
                releases.title AS release_title, users.email, artist_profiles.artist_name
         FROM royalty_entries
         JOIN releases ON releases.id = royalty_entries.release_id
         JOIN users ON users.id = releases.artist_id
         LEFT JOIN artist_profiles ON artist_profiles.user_id = users.id
         ORDER BY royalty_entries.created_at DESC LIMIT 300`
      ).all();
      const releases = await env.DB.prepare(
        `SELECT releases.id, releases.title, users.email, artist_profiles.artist_name
         FROM releases JOIN users ON users.id = releases.artist_id
         LEFT JOIN artist_profiles ON artist_profiles.user_id = users.id
         ORDER BY releases.created_at DESC LIMIT 200`
      ).all();
      return json({ success: true, entries: result.results || [], releases: releases.results || [] });
    }
    if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
    if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
    if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) return json({ success: false, error: "JSON request required." }, 415);
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 8192) return json({ success: false, error: "Request is too large." }, 413);
    let body; try { body = JSON.parse(raw); } catch { return json({ success: false, error: "Invalid request." }, 400); }
    if (body.action === "mark_paid") {
      const entryId = typeof body.id === "string" ? body.id.trim() : "";
      if (!entryId || entryId.length > 80) return json({ success: false, error: "Choose a valid royalty entry." }, 400);
      const paidAt = new Date().toISOString();
      const result = await env.DB.prepare("UPDATE royalty_entries SET payment_status = 'paid', paid_at = ? WHERE id = ? AND payment_status = 'unpaid'").bind(paidAt, entryId).run();
      if (!result.meta?.changes) return json({ success: false, error: "Entry not found or already marked paid." }, 404);
      return json({ success: true, message: "Royalty entry marked as paid." });
    }
    const releaseId = typeof body.release_id === "string" ? body.release_id.trim() : ""
    const period = typeof body.period === "string" ? body.period.trim() : "";
    const gross = Number(body.gross_amount), deductions = Number(body.deductions);
    const notes = typeof body.notes === "string" ? body.notes.trim() : "";
    if (!releaseId || releaseId.length > 80) return json({ success: false, error: "Choose a release." }, 400);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return json({ success: false, error: "Enter the reporting period as YYYY-MM." }, 400);
    if (!Number.isFinite(gross) || !Number.isFinite(deductions) || gross < 0 || deductions < 0 || gross > 100000000 || deductions > gross) return json({ success: false, error: "Enter valid amounts. Deductions cannot exceed gross earnings." }, 400);
    if (notes.length > 2000) return json({ success: false, error: "Notes are too long." }, 400);
    const release = await env.DB.prepare("SELECT id FROM releases WHERE id = ?").bind(releaseId).first();
    if (!release) return json({ success: false, error: "Release not found." }, 404);
    const id = crypto.randomUUID(), now = new Date().toISOString();
    const grossPence = Math.round(gross * 100), deductionPence = Math.round(deductions * 100);
    await env.DB.prepare(
      `INSERT INTO royalty_entries
       (id, release_id, period, gross_amount, deductions, net_amount, currency, payment_status, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'GBP', 'unpaid', ?, ?)`
    ).bind(id, releaseId, period, grossPence, deductionPence, grossPence - deductionPence, notes || null, now).run();
    return json({ success: true, message: "Royalty entry saved.", id });
  } catch (error) {
    console.error("Admin royalty operation failed:", error?.message || String(error));
    return json({ success: false, error: "Could not load or save royalties. Check that the royalty_entries table has been created." }, 503);
  }
}

async function artistRoyalties(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "artist" && account.role !== "admin") return json({ success: false, error: "Artist account required." }, 403);
    const result = await env.DB.prepare(
      `SELECT royalty_entries.id, royalty_entries.period, royalty_entries.gross_amount,
              royalty_entries.deductions, royalty_entries.net_amount, royalty_entries.currency,
              royalty_entries.payment_status, royalty_entries.created_at, royalty_entries.paid_at,
              releases.title AS release_title
       FROM royalty_entries JOIN releases ON releases.id = royalty_entries.release_id
       WHERE releases.artist_id = ?
       ORDER BY royalty_entries.period DESC, royalty_entries.created_at DESC LIMIT 200`
    ).bind(account.id).all();
    return json({ success: true, entries: result.results || [] });
  } catch (error) {
    console.error("Artist royalties failed:", error?.message || String(error));
    return json({ success: false, error: "Could not load your royalty statements." }, 503);
  }
}

async function adminAccess(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    return json({ success: true, account: { id: account.id, email: account.email, role: account.role } });
  } catch {
    return json({ success: false, error: "Could not verify administrator access." }, 503);
  }
}

async function adminArtists(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    const result = await env.DB.prepare(
      `SELECT users.id, users.email, users.account_status, users.email_verified_at,
              users.created_at, artist_profiles.artist_name,
              COUNT(DISTINCT releases.id) AS release_count,
              COUNT(DISTINCT royalty_entries.id) AS royalty_statement_count,
              COALESCE(SUM(royalty_entries.net_amount), 0) AS total_net_pence
       FROM users
       LEFT JOIN artist_profiles ON artist_profiles.user_id = users.id
       LEFT JOIN releases ON releases.artist_id = users.id
       LEFT JOIN royalty_entries ON royalty_entries.release_id = releases.id
       WHERE users.role = 'artist' OR artist_profiles.user_id IS NOT NULL
       GROUP BY users.id, users.email, users.account_status, users.email_verified_at,
                users.created_at, artist_profiles.artist_name
       ORDER BY users.email ASC
       LIMIT 100`
    ).all();
    return json({ success: true, artists: result.results || [] });
  } catch {
    return json({ success: false, error: "Could not load artist accounts." }, 503);
  }
}


async function adminReleases(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    const result = await env.DB.prepare(
      `SELECT releases.id, releases.title, releases.release_type, releases.genre,
              releases.release_date, releases.upc, releases.copyright_year,
              releases.copyright_owner, releases.status, releases.admin_notes,
              releases.submitted_at, releases.created_at,
              users.email, artist_profiles.artist_name
       FROM releases
       JOIN users ON users.id = releases.artist_id
       LEFT JOIN artist_profiles ON artist_profiles.user_id = users.id
       ORDER BY releases.submitted_at DESC, releases.created_at DESC
       LIMIT 200`
    ).all();
    return json({ success: true, releases: result.results || [] });
  } catch {
    return json({ success: false, error: "Could not load release submissions." }, 503);
  }
}

async function adminOnceConnection(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    if (!env.ONCE_API_KEY) return json({ success: false, configured: false, error: "ONCE_API_KEY is not configured in Cloudflare Worker secrets." }, 503);
    const headers = { "Authorization": "Bearer " + env.ONCE_API_KEY, "Accept": "application/json" };
    const [profileResponse, creditsResponse] = await Promise.all([
      fetch("https://once.app/v1/me", { headers }),
      fetch("https://once.app/v1/me/credits", { headers })
    ]);
    const profile = await profileResponse.json().catch(() => ({}));
    const credits = await creditsResponse.json().catch(() => ({}));
    if (!profileResponse.ok || !creditsResponse.ok) {
      const status = !profileResponse.ok ? profileResponse.status : creditsResponse.status;
      console.error("ONCE connection check failed:", status);
      return json({ success: false, configured: true, error: status === 401 ? "ONCE rejected the token. Check that the Personal Access Token is valid and active." : status === 403 ? "ONCE denied access. Check token permissions or account verification." : "ONCE connection check failed (HTTP " + status + ")." }, 502);
    }
    return json({ success: true, configured: true, account: profile, credits });
  } catch (error) {
    console.error("ONCE connection check failed:", error?.message || String(error));
    return json({ success: false, configured: true, error: "Could not reach ONCE. Try again shortly." }, 502);
  }
}

async function adminDeliveryCentre(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    const result = await env.DB.prepare(
      `SELECT releases.id, releases.title, releases.release_type, releases.genre,
              releases.release_date, releases.upc, releases.copyright_year,
              releases.copyright_owner, releases.status,
              users.email, artist_profiles.artist_name,
              release_deliveries.distributor_name,
              release_deliveries.distributor_reference,
              release_deliveries.delivery_status,
              release_deliveries.platforms,
              release_deliveries.submitted_at AS distributor_submitted_at,
              release_deliveries.last_updated_at AS delivery_updated_at,
              release_deliveries.notes AS delivery_notes
       FROM releases
       JOIN users ON users.id = releases.artist_id
       LEFT JOIN artist_profiles ON artist_profiles.user_id = users.id
       LEFT JOIN release_deliveries ON release_deliveries.release_id = releases.id
       WHERE releases.status IN ('approved', 'delivered', 'live')
       ORDER BY releases.updated_at DESC, releases.created_at DESC
       LIMIT 200`
    ).all();
    return json({ success: true, releases: result.results || [] });
  } catch (error) {
    console.error("Admin delivery centre load failed:", error?.message || String(error));
    return json({ success: false, error: "Could not load delivery records. Check that the release_deliveries database table has been created." }, 503);
  }
}

async function updateAdminDelivery(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
      return json({ success: false, error: "JSON request required." }, 415);
    }
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 8192) return json({ success: false, error: "Request is too large." }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ success: false, error: "Invalid request." }, 400); }
    const releaseId = typeof body.release_id === "string" ? body.release_id.trim() : "";
    const distributor = typeof body.distributor_name === "string" ? body.distributor_name.trim() : "";
    const reference = typeof body.distributor_reference === "string" ? body.distributor_reference.trim() : "";
    const deliveryStatus = typeof body.delivery_status === "string" ? body.delivery_status.trim().toLowerCase() : "";
    const platforms = typeof body.platforms === "string" ? body.platforms.trim() : "";
    const notes = typeof body.notes === "string" ? body.notes.trim() : "";
    if (!releaseId || releaseId.length > 80) return json({ success: false, error: "Choose a valid release." }, 400);
    if (!["not_submitted", "submitted", "accepted", "delivered", "live", "rejected"].includes(deliveryStatus)) {
      return json({ success: false, error: "Choose a valid delivery status." }, 400);
    }
    if (distributor.length > 120 || reference.length > 160 || platforms.length > 500 || notes.length > 2000) {
      return json({ success: false, error: "One or more delivery fields are too long." }, 400);
    }
    const release = await env.DB.prepare("SELECT id, status FROM releases WHERE id = ?").bind(releaseId).first();
    if (!release) return json({ success: false, error: "Release not found." }, 404);
    if (!["approved", "delivered", "live"].includes(release.status)) {
      return json({ success: false, error: "Only approved releases can be managed in the delivery centre." }, 409);
    }
    if (["submitted", "accepted", "delivered", "live"].includes(deliveryStatus) && !distributor) {
      return json({ success: false, error: "Enter the distributor name before recording a submission or later stage." }, 400);
    }
    if (["submitted", "accepted", "delivered", "live"].includes(deliveryStatus) && !reference) {
      return json({ success: false, error: "Enter the distributor submission reference before recording a submission or later stage." }, 400);
    }
    if (deliveryStatus === "live" && !platforms) {
      return json({ success: false, error: "Enter at least one platform before marking a release live." }, 400);
    }
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO release_deliveries
        (release_id, distributor_name, distributor_reference, delivery_status, platforms, submitted_at, last_updated_at, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(release_id) DO UPDATE SET
        distributor_name = excluded.distributor_name,
        distributor_reference = excluded.distributor_reference,
        delivery_status = excluded.delivery_status,
        platforms = excluded.platforms,
        submitted_at = CASE WHEN excluded.delivery_status IN ('submitted', 'accepted', 'delivered', 'live')
          THEN COALESCE(release_deliveries.submitted_at, excluded.submitted_at)
          ELSE release_deliveries.submitted_at END,
        last_updated_at = excluded.last_updated_at,
        notes = excluded.notes`
    ).bind(releaseId, distributor || null, reference || null, deliveryStatus, platforms || null,
      ["submitted", "accepted", "delivered", "live"].includes(deliveryStatus) ? now : null, now, notes || null).run();
    await env.DB.prepare(
      `INSERT INTO release_delivery_events
        (id, release_id, delivery_status, distributor_name, distributor_reference, platforms, notes, changed_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(crypto.randomUUID(), releaseId, deliveryStatus, distributor || null, reference || null,
      platforms || null, notes || null, account.id, now).run();
    if (deliveryStatus === "delivered" || deliveryStatus === "live") {
      await env.DB.prepare("UPDATE releases SET status = 'delivered', updated_at = ? WHERE id = ? AND status = 'approved'").bind(now, releaseId).run();
    }
    if (deliveryStatus === "live") {
      await env.DB.prepare("UPDATE releases SET status = 'live', updated_at = ? WHERE id = ?").bind(now, releaseId).run();
    }
    if (deliveryStatus === "rejected" || deliveryStatus === "not_submitted" || deliveryStatus === "submitted" || deliveryStatus === "accepted") {
      await env.DB.prepare("UPDATE releases SET status = 'approved', updated_at = ? WHERE id = ? AND status IN ('delivered', 'live')").bind(now, releaseId).run();
    }
    return json({ success: true, message: "Delivery record saved." });
  } catch (error) {
    console.error("Admin delivery update failed:", error?.message || String(error));
    return json({ success: false, error: "Could not save the delivery record. Check that the release_deliveries database table exists." }, 503);
  }
}

async function adminDeliveryHistory(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    const releaseId = new URL(request.url).searchParams.get("release_id") || "";
    if (!releaseId || releaseId.length > 80) return json({ success: false, error: "Choose a valid release." }, 400);
    const result = await env.DB.prepare(
      `SELECT release_delivery_events.id, release_delivery_events.delivery_status,
              release_delivery_events.distributor_name, release_delivery_events.distributor_reference,
              release_delivery_events.platforms, release_delivery_events.notes,
              release_delivery_events.created_at, users.email AS changed_by_email
       FROM release_delivery_events
       LEFT JOIN users ON users.id = release_delivery_events.changed_by
       WHERE release_delivery_events.release_id = ?
       ORDER BY release_delivery_events.created_at DESC
       LIMIT 50`
    ).bind(releaseId).all();
    return json({ success: true, events: result.results || [] });
  } catch (error) {
    console.error("Admin delivery history load failed:", error?.message || String(error));
    return json({ success: false, error: "Could not load delivery history. Check that the release_delivery_events table has been created." }, 503);
  }
}
async function adminReleaseFiles(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    const releaseId = new URL(request.url).searchParams.get("release_id") || "";
    if (!releaseId || releaseId.length > 80) return json({ success: false, error: "Choose a valid release." }, 400);
    const release = await env.DB.prepare("SELECT id FROM releases WHERE id = ?").bind(releaseId).first();
    if (!release) return json({ success: false, error: "Release not found." }, 404);
    const result = await env.DB.prepare(
      "SELECT id, file_type, filename, content_type, size_bytes, created_at FROM release_files WHERE release_id = ? ORDER BY created_at ASC"
    ).bind(releaseId).all();
    return json({ success: true, files: result.results || [] });
  } catch {
    return json({ success: false, error: "Could not load release files." }, 503);
  }
}

async function adminReleaseFile(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    if (!env.RELEASE_FILES || !env.DB) return json({ success: false, error: "Release file storage is not configured." }, 503);
    const fileId = new URL(request.url).searchParams.get("id") || "";
    if (!fileId || fileId.length > 80) return json({ success: false, error: "Choose a valid file." }, 400);
    const file = await env.DB.prepare(
      "SELECT object_key, filename, content_type FROM release_files WHERE id = ?"
    ).bind(fileId).first();
    if (!file) return json({ success: false, error: "Release file not found." }, 404);
    const object = await env.RELEASE_FILES.get(file.object_key);
    if (!object) return json({ success: false, error: "Stored file could not be found." }, 404);
    const safeName = String(file.filename || "release-file").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 180);
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("Content-Type", file.content_type || "application/octet-stream");
    headers.set("Content-Disposition", 'inline; filename="' + safeName + '"');
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(object.body, { headers });
  } catch {
    return json({ success: false, error: "Could not retrieve release file." }, 503);
  }
}

async function updateAdminRelease(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
      return json({ success: false, error: "JSON request required." }, 415);
    }
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 4096) return json({ success: false, error: "Request is too large." }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ success: false, error: "Invalid request." }, 400); }
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const status = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
    const notes = typeof body.admin_notes === "string" ? body.admin_notes.trim() : "";
    if (!id || id.length > 80) return json({ success: false, error: "Invalid release ID." }, 400);
    if (!["submitted", "under_review", "approved", "rejected", "delivered", "live"].includes(status)) {
      return json({ success: false, error: "Choose a valid release workflow status." }, 400);
    }
    if (notes.length > 2000) return json({ success: false, error: "Admin notes must be 2,000 characters or fewer." }, 400);
    const existing = await env.DB.prepare("SELECT id FROM releases WHERE id = ?").bind(id).first();
    if (!existing) return json({ success: false, error: "Release submission not found." }, 404);
    const now = new Date().toISOString();
    await env.DB.prepare(
      "UPDATE releases SET status = ?, admin_notes = ?, approved_at = CASE WHEN ? = 'approved' THEN ? WHEN ? IN ('delivered', 'live') THEN approved_at ELSE NULL END, updated_at = ? WHERE id = ?"
    ).bind(status, notes || null, status, now, status, now, id).run();
    return json({ success: true, message: "Release review updated." });
  } catch (error) {
    const diagnostic = error?.message || error?.cause?.message || String(error);
    console.error("Admin release review update failed:", {
      message: diagnostic,
      cause: error?.cause ? String(error.cause) : null,
      stack: error?.stack || null
    });
    return json({
      success: false,
      error: "Could not update release review.",
      diagnostic
    }, 503);
  }
}

async function deleteVerificationTestArtist(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (account.role !== "admin") return json({ success: false, error: "Administrator access required." }, 403);
    const target = await env.DB.prepare("SELECT id FROM users WHERE role = 'artist' AND email = 'verification-test-c45f9b52-0db6-44f5-9395-a62d7031bb1c@example.invalid' LIMIT 1").first();
    if (!target) return json({ success: false, error: "The verification test account was not found." }, 404);
    const releaseColumnsResult = await env.DB.prepare('PRAGMA table_info("releases")').all();
    const releaseColumns = (releaseColumnsResult.results || []).map(column => column.name);
    const releaseForeignKeysResult = await env.DB.prepare('PRAGMA foreign_key_list("releases")').all();
    const releaseForeignKeys = releaseForeignKeysResult.results || [];
    const artistIdReferencesUser = releaseColumns.includes("artist_id") &&
      releaseForeignKeys.some(key => key.from === "artist_id" && key.table === "users" && key.to === "id");
    if (!artistIdReferencesUser) {
      return json({
        success: false,
        error: "The test account was not deleted. Release ownership relationship could not be verified.",
        diagnostic: JSON.stringify({ releases_columns: releaseColumns, releases_foreign_keys: releaseForeignKeys })
      }, 409);
    }
    const release = await env.DB.prepare("SELECT id FROM releases WHERE artist_id = ? LIMIT 1").bind(target.id).first();
    if (release) return json({ success: false, error: "The test account has release records and cannot be safely removed automatically." }, 409);
    const schema = {};
    for (const table of ["email_verification_tokens", "sessions", "artist_profiles", "users"]) {
      const columns = await env.DB.prepare(`PRAGMA table_info("${table}")`).all();
      schema[table] = (columns.results || []).map(column => column.name);
    }
    if (!schema.email_verification_tokens.includes("user_id")) {
      return json({ success: false, error: "The test account was not deleted. Database schema check required.", diagnostic: "email_verification_tokens columns: " + schema.email_verification_tokens.join(", ") }, 409);
    }
    if (!schema.sessions.includes("user_id") || !schema.artist_profiles.includes("user_id") || !schema.users.includes("id") || !schema.users.includes("role")) {
      return json({ success: false, error: "The test account was not deleted. Database schema check required.", diagnostic: JSON.stringify(schema) }, 409);
    }
    await env.DB.batch([
      env.DB.prepare("DELETE FROM email_verification_tokens WHERE user_id = ?").bind(target.id),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(target.id),
      env.DB.prepare("DELETE FROM artist_profiles WHERE user_id = ?").bind(target.id),
      env.DB.prepare("DELETE FROM users WHERE id = ? AND role = 'artist'").bind(target.id)
    ]);
    return json({ success: true, message: "Temporary verification test account deleted." });
  } catch (error) {
    // Keep the detailed database failure in Cloudflare Worker logs only.
    console.error("Verification test account deletion failed:", { message: error?.message || String(error), cause: error?.cause ? String(error.cause) : null, stack: error?.stack || null });
    const diagnostic = error?.message || error?.cause?.message || String(error);
    return json({ success: false, error: "Could not safely remove the verification test account.", diagnostic }, 503);
  }
}


async function listArtistReleases(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    const result = await env.DB.prepare(
      "SELECT id, title, release_type, genre, release_date, upc, copyright_year, copyright_owner, status, submitted_at, created_at FROM releases WHERE artist_id = ? ORDER BY created_at DESC LIMIT 100"
    ).bind(account.id).all();
    return json({ success: true, releases: result.results || [] });
  } catch {
    return json({ success: false, error: "Could not load your release submissions." }, 503);
  }
}

async function submitArtistRelease(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
      return json({ success: false, error: "JSON request required." }, 415);
    }
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 8192) return json({ success: false, error: "Submission is too large." }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ success: false, error: "Invalid request." }, 400); }
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const releaseType = typeof body.release_type === "string" ? body.release_type.trim().toLowerCase() : "";
    const genre = typeof body.genre === "string" ? body.genre.trim() : "";
    const releaseDate = typeof body.release_date === "string" ? body.release_date.trim() : "";
    const upc = typeof body.upc === "string" ? body.upc.trim() : "";
    const copyrightYear = Number(body.copyright_year);
    const copyrightOwner = typeof body.copyright_owner === "string" ? body.copyright_owner.trim() : "";
    if (title.length < 1 || title.length > 150) return json({ success: false, error: "Release title must be between 1 and 150 characters." }, 400);
    if (!["single", "ep", "album"].includes(releaseType)) return json({ success: false, error: "Choose Single, EP or Album." }, 400);
    if (genre.length < 2 || genre.length > 80) return json({ success: false, error: "Genre must be between 2 and 80 characters." }, 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(releaseDate) || !Number.isFinite(Date.parse(releaseDate + "T00:00:00Z")) || new Date(releaseDate + "T00:00:00Z").toISOString().slice(0,10) !== releaseDate) {
      return json({ success: false, error: "Enter a valid release date." }, 400);
    }
    if (upc && !/^(?:\d{12}|\d{13}|\d{14})$/.test(upc)) return json({ success: false, error: "UPC/EAN must contain 12, 13 or 14 digits, or be left blank." }, 400);
    const currentYear = new Date().getUTCFullYear();
    if (!Number.isInteger(copyrightYear) || copyrightYear < 1900 || copyrightYear > currentYear + 1) {
      return json({ success: false, error: "Enter a valid copyright year." }, 400);
    }
    if (copyrightOwner.length < 2 || copyrightOwner.length > 150) return json({ success: false, error: "Copyright owner must be between 2 and 150 characters." }, 400);
    const now = new Date().toISOString();
    const releaseId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO releases (id, artist_id, title, release_type, genre, release_date, upc, copyright_year, copyright_owner, status, submitted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?)"
    ).bind(releaseId, account.id, title, releaseType, genre, releaseDate, upc || null, copyrightYear, copyrightOwner, now, now, now).run();
    return json({ success: true, message: "Release details submitted to NXT Records for review.", release: { id: releaseId, title, release_type: releaseType, genre, release_date: releaseDate, status: "submitted", submitted_at: now } }, 201);
  } catch {
    return json({ success: false, error: "Could not save your release submission. Please try again." }, 503);
  }
}


async function uploadArtistReleaseFile(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    if (!env.RELEASE_FILES || !env.DB) return json({ success: false, error: "Release file storage is not configured." }, 503);
    const length = Number(request.headers.get("content-length") || 0);
    if (length > 60 * 1024 * 1024) return json({ success: false, error: "Upload is too large. The maximum request size is 60 MB." }, 413);
    if (!(request.headers.get("content-type") || "").toLowerCase().includes("multipart/form-data")) {
      return json({ success: false, error: "Upload a file using the upload form." }, 415);
    }
    const form = await request.formData();
    const releaseId = String(form.get("release_id") || "").trim();
    const fileType = String(form.get("file_type") || "").trim().toLowerCase();
    const file = form.get("file");
    if (!releaseId || releaseId.length > 80) return json({ success: false, error: "Choose a valid release." }, 400);
    if (!["audio", "artwork"].includes(fileType)) return json({ success: false, error: "Choose audio or artwork." }, 400);
    if (!(file instanceof File) || !file.size) return json({ success: false, error: "Choose a file to upload." }, 400);
    const maxSize = fileType === "audio" ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
    if (file.size > maxSize) return json({ success: false, error: fileType === "audio" ? "WAV and MP3 files must be 50 MB or smaller for this upload stage." : "Artwork must be 10 MB or smaller." }, 413);

    const release = await env.DB.prepare(
      "SELECT id, status FROM releases WHERE id = ? AND artist_id = ?"
    ).bind(releaseId, account.id).first();
    if (!release) return json({ success: false, error: "Release not found in your account." }, 404);
    if (!["submitted", "under_review", "approved"].includes(release.status)) {
      return json({ success: false, error: "Files can only be added while a release is submitted, under review or approved." }, 409);
    }

    const filename = String(file.name || "upload").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 180);
    const lowerName = filename.toLowerCase();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = (file.type || "").toLowerCase();
    let contentType = "";
    if (fileType === "audio") {
      const isWav = lowerName.endsWith(".wav") && bytes.length >= 12 &&
        String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
        String.fromCharCode(...bytes.slice(8, 12)) === "WAVE";
      const isMp3 = lowerName.endsWith(".mp3") && bytes.length >= 3 &&
        (String.fromCharCode(...bytes.slice(0, 3)) === "ID3" ||
          (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0));
      if ((!isWav && !isMp3) || (mime && !(
        ["audio/wav", "audio/wave", "audio/x-wav"].includes(mime) && isWav ||
        ["audio/mpeg", "audio/mp3"].includes(mime) && isMp3 ||
        mime === "application/octet-stream"
      ))) {
        return json({ success: false, error: "Please upload a valid WAV or MP3 audio file." }, 400);
      }
      contentType = isMp3 ? "audio/mpeg" : "audio/wav";
    } else {
      const isPng = bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
      const isJpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
      const isWebp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
      if (!lowerName.match(/\.(png|jpe?g|webp)$/) || !(isPng || isJpeg || isWebp)) {
        return json({ success: false, error: "Artwork must be a valid PNG, JPG or WebP image." }, 400);
      }
      contentType = isPng ? "image/png" : isJpeg ? "image/jpeg" : "image/webp";
    }

    const existing = await env.DB.prepare(
      "SELECT id FROM release_files WHERE release_id = ? AND artist_id = ? AND file_type = ?"
    ).bind(releaseId, account.id, fileType).first();
    if (existing) return json({ success: false, error: "A file of this type is already uploaded for this release. Contact NXT Records if it needs replacing." }, 409);

    const fileId = crypto.randomUUID();
    const objectKey = "artists/" + account.id + "/releases/" + releaseId + "/" + fileType + "/" + fileId;
    await env.RELEASE_FILES.put(objectKey, bytes, {
      httpMetadata: { contentType },
      customMetadata: { releaseId, artistId: account.id, fileType, filename }
    });
    try {
      await env.DB.prepare(
        "INSERT INTO release_files (id, release_id, artist_id, file_type, object_key, filename, content_type, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(fileId, releaseId, account.id, fileType, objectKey, filename, contentType, file.size).run();
    } catch (error) {
      await env.RELEASE_FILES.delete(objectKey);
      throw error;
    }
    return json({ success: true, message: fileType === "audio" ? "WAV audio uploaded securely." : "Cover artwork uploaded securely.", file: { id: fileId, file_type: fileType, filename, size_bytes: file.size } }, 201);
  } catch (error) {
    console.error("Release file upload failed:", error?.message || String(error));
    return json({ success: false, error: "Could not upload this file. Please try again." }, 503);
  }
}

async function listArtistReleaseFiles(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    const releaseId = new URL(request.url).searchParams.get("release_id") || "";
    if (!releaseId || releaseId.length > 80) return json({ success: false, error: "Choose a valid release." }, 400);
    const release = await env.DB.prepare("SELECT id FROM releases WHERE id = ? AND artist_id = ?").bind(releaseId, account.id).first();
    if (!release) return json({ success: false, error: "Release not found." }, 404);
    const result = await env.DB.prepare(
      "SELECT id, file_type, filename, content_type, size_bytes, created_at FROM release_files WHERE release_id = ? AND artist_id = ? ORDER BY created_at ASC"
    ).bind(releaseId, account.id).all();
    return json({ success: true, files: result.results || [] });
  } catch {
    return json({ success: false, error: "Could not load release files." }, 503);
  }
}

async function getArtistProfile(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success: false, error: "Sign in required." }, 401);
    const profile = await env.DB.prepare(
      "SELECT artist_name, legal_name, biography, country FROM artist_profiles WHERE user_id = ?"
    ).bind(account.id).first();
    return json({
      success: true,
      account: { id: account.id, email: account.email, role: account.role },
      profile: profile || null
    });
  } catch {
    return json({ success: false, error: "Could not load your artist profile." }, 503);
  }
}

async function authMe(request, env) {
  if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
  try {
    const user = await getSessionUser(request, env);
    if (!user) return json({ success: false, authenticated: false }, 401);
    return json({ success: true, authenticated: true, account: user });
  } catch {
    return json({ success: false, error: "Could not check your session." }, 503);
  }
}

async function logoutArtist(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  try {
    const token = readCookie(request, "nxt_session");
    if (token && env.DB) {
      const tokenHash = await sha256Base64Url(token);
      await env.DB.prepare(
        "UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL"
      ).bind(new Date().toISOString(), tokenHash).run();
    }
    return new Response(JSON.stringify({ success: true, message: "Signed out." }), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Set-Cookie": "nxt_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"
      }
    });
  } catch {
    return json({ success: false, error: "Could not sign out. Please try again." }, 503);
  }
}

async function loginArtist(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return json({ success: false, error: "Send a JSON request." }, 415);
  }
  if (!env.DB) return json({ success: false, error: "Login service is unavailable." }, 503);

  let body;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 4096) return json({ success: false, error: "Request is too large." }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ success: false, error: "Invalid JSON." }, 400);
  }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (email.length < 3 || email.length > 254 || !email.includes("@") || password.length < 1 || password.length > 128) {
    return json({ success: false, error: "Enter your email and password." }, 400);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const cutoffIso = new Date(now.getTime() - 15 * 60 * 1000).toISOString();
  const blockedIso = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const bucketKey = await sha256Base64Url(ip + "|" + email);

  try {
    await env.DB.prepare(
      `INSERT INTO auth_rate_limits (bucket_key, window_started_at, attempts, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         attempts = CASE WHEN auth_rate_limits.window_started_at <= ? THEN 1 ELSE auth_rate_limits.attempts + 1 END,
         window_started_at = CASE WHEN auth_rate_limits.window_started_at <= ? THEN ? ELSE auth_rate_limits.window_started_at END,
         blocked_until = CASE
           WHEN auth_rate_limits.window_started_at <= ? THEN NULL
           WHEN auth_rate_limits.attempts + 1 >= 5 THEN ?
           ELSE auth_rate_limits.blocked_until
         END,
         updated_at = ?
      `
    ).bind(bucketKey, nowIso, nowIso, cutoffIso, cutoffIso, nowIso, cutoffIso, blockedIso, nowIso).run();

    const limit = await env.DB.prepare(
      "SELECT attempts, blocked_until FROM auth_rate_limits WHERE bucket_key = ?"
    ).bind(bucketKey).first();
    if (limit?.blocked_until && limit.blocked_until > nowIso) {
      return json({ success: false, error: "Too many attempts. Try again in 15 minutes." }, 429);
    }

    const user = await env.DB.prepare(
      "SELECT id, email, password_hash, password_salt, role, account_status, email_verified_at FROM users WHERE email = ?"
    ).bind(email).first();

    const saltBytes = user?.password_salt ? fromBase64Url(user.password_salt) : new Uint8Array(16);
    const candidateHash = await hashPassword(password, saltBytes);
    if (!user || candidateHash !== user.password_hash) {
      return json({ success: false, error: "Invalid email or password." }, 401);
    }
    if (user.account_status !== "active" || !user.email_verified_at) {
      return json({ success: false, error: "Please verify your email address before signing in." }, 403);
    }

    const sessionBytes = crypto.getRandomValues(new Uint8Array(32));
    const sessionToken = toBase64Url(sessionBytes);
    const sessionHash = await sha256Base64Url(sessionToken);
    const sessionId = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await env.DB.prepare(
      "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
    ).bind(sessionId, user.id, sessionHash, expiresAt).run();

    await env.DB.prepare("DELETE FROM auth_rate_limits WHERE bucket_key = ?").bind(bucketKey).run();

    return new Response(JSON.stringify({
      success: true,
      message: "Signed in successfully.",
      account: { id: user.id, email: user.email, role: user.role }
    }), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Set-Cookie": `nxt_session=${sessionToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800`
      }
    });
  } catch {
    return json({ success: false, error: "Login service could not complete the request." }, 503);
  }
}


async function requestArtistLoginCode(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  if (!env.DB || !env.BREVO_SMTP_LOGIN || !env.BREVO_SMTP_KEY) return json({ success: false, error: "Email login is temporarily unavailable." }, 503);
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) return json({ success: false, error: "JSON request required." }, 415);
  let body;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 2048) return json({ success: false, error: "Request is too large." }, 413);
    body = JSON.parse(raw);
  } catch { return json({ success: false, error: "Invalid request." }, 400); }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length < 3 || email.length > 254 || !email.includes("@")) return json({ success: false, error: "Enter a valid email address." }, 400);
  const now = new Date(), nowIso = now.toISOString();
  const cutoffIso = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const blockedIso = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const bucketKey = await sha256Base64Url("otp-send|" + ip + "|" + email);
  try {
    await env.DB.prepare(`
      INSERT INTO auth_rate_limits (bucket_key, window_started_at, attempts, updated_at)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(bucket_key) DO UPDATE SET
        attempts = CASE WHEN auth_rate_limits.window_started_at <= ? THEN 1 ELSE auth_rate_limits.attempts + 1 END,
        window_started_at = CASE WHEN auth_rate_limits.window_started_at <= ? THEN ? ELSE auth_rate_limits.window_started_at END,
        blocked_until = CASE WHEN auth_rate_limits.window_started_at <= ? THEN NULL WHEN auth_rate_limits.attempts + 1 >= 3 THEN ? ELSE auth_rate_limits.blocked_until END,
        updated_at = ?
    `).bind(bucketKey, nowIso, nowIso, cutoffIso, cutoffIso, nowIso, cutoffIso, blockedIso, nowIso).run();
    const limit = await env.DB.prepare("SELECT attempts, blocked_until FROM auth_rate_limits WHERE bucket_key = ?").bind(bucketKey).first();
    if (limit?.blocked_until && limit.blocked_until > nowIso) return json({ success: false, error: "Too many code requests. Try again in an hour." }, 429);

    const user = await env.DB.prepare("SELECT id, email, role, account_status, email_verified_at FROM users WHERE email = ?").bind(email).first();
    // Only active, verified artist accounts can use email-code login. Admins retain password login.
    if (user && user.role === "artist" && user.account_status === "active" && user.email_verified_at) {
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
      const codeHash = await sha256Base64Url("nxt-login-code|" + user.id + "|" + code);
      const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
      await env.DB.prepare("UPDATE email_verification_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL").bind(nowIso, user.id).run();
      await env.DB.prepare("INSERT INTO email_verification_tokens (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), user.id, codeHash, expiresAt).run();
      try {
        await sendBrevoSmtp(env, user.email, code);
      } catch (mailError) {
        await env.DB.prepare("UPDATE email_verification_tokens SET used_at = ? WHERE user_id = ? AND token_hash = ? AND used_at IS NULL").bind(nowIso, user.id, codeHash).run();
        console.error("Brevo SMTP rejected artist login email:", mailError?.message || String(mailError));
        return json({ success: false, error: "The sign-in email could not be sent. Please try again later." }, 502);
      }
    }
    return json({ success: true, message: "If an eligible artist account exists for that address, a sign-in code has been sent. Check your inbox." });
  } catch (error) {
    console.error("Artist login code request failed:", error?.message || String(error));
    return json({ success: false, error: "Could not request a sign-in code. Please try again later." }, 503);
  }
}

async function verifyArtistLoginCode(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  if (!env.DB) return json({ success: false, error: "Login service is unavailable." }, 503);
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) return json({ success: false, error: "JSON request required." }, 415);
  let body;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 2048) return json({ success: false, error: "Request is too large." }, 413);
    body = JSON.parse(raw);
  } catch { return json({ success: false, error: "Invalid request." }, 400); }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (email.length < 3 || email.length > 254 || !email.includes("@") || !/^\d{6}$/.test(code)) return json({ success: false, error: "Enter your email address and six-digit code." }, 400);
  const now = new Date(), nowIso = now.toISOString();
  const cutoffIso = new Date(now.getTime() - 15 * 60 * 1000).toISOString();
  const blockedIso = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const bucketKey = await sha256Base64Url("otp-verify|" + ip + "|" + email);
  try {
    await env.DB.prepare(`
      INSERT INTO auth_rate_limits (bucket_key, window_started_at, attempts, updated_at)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(bucket_key) DO UPDATE SET
        attempts = CASE WHEN auth_rate_limits.window_started_at <= ? THEN 1 ELSE auth_rate_limits.attempts + 1 END,
        window_started_at = CASE WHEN auth_rate_limits.window_started_at <= ? THEN ? ELSE auth_rate_limits.window_started_at END,
        blocked_until = CASE WHEN auth_rate_limits.window_started_at <= ? THEN NULL WHEN auth_rate_limits.attempts + 1 >= 5 THEN ? ELSE auth_rate_limits.blocked_until END,
        updated_at = ?
    `).bind(bucketKey, nowIso, nowIso, cutoffIso, cutoffIso, nowIso, cutoffIso, blockedIso, nowIso).run();
    const limit = await env.DB.prepare("SELECT attempts, blocked_until FROM auth_rate_limits WHERE bucket_key = ?").bind(bucketKey).first();
    if (limit?.blocked_until && limit.blocked_until > nowIso) return json({ success: false, error: "Too many attempts. Try again in 15 minutes." }, 429);
    const user = await env.DB.prepare("SELECT id, email, role, account_status, email_verified_at FROM users WHERE email = ?").bind(email).first();
    if (!user || user.role !== "artist" || user.account_status !== "active" || !user.email_verified_at) return json({ success: false, error: "The code is invalid or has expired." }, 401);
    const codeHash = await sha256Base64Url("nxt-login-code|" + user.id + "|" + code);
    const record = await env.DB.prepare("SELECT id FROM email_verification_tokens WHERE user_id = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ? ORDER BY expires_at DESC LIMIT 1").bind(user.id, codeHash, nowIso).first();
    if (!record) return json({ success: false, error: "The code is invalid or has expired." }, 401);
    const consumed = await env.DB.prepare("UPDATE email_verification_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(nowIso, record.id).run();
    if (!consumed.meta?.changes) return json({ success: false, error: "The code is invalid or has expired." }, 401);
    const sessionBytes = crypto.getRandomValues(new Uint8Array(32));
    const sessionToken = toBase64Url(sessionBytes);
    const sessionHash = await sha256Base64Url(sessionToken);
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await env.DB.prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), user.id, sessionHash, expiresAt).run();
    await env.DB.prepare("DELETE FROM auth_rate_limits WHERE bucket_key = ?").bind(bucketKey).run();
    return new Response(JSON.stringify({ success: true, message: "Signed in successfully.", account: { id: user.id, email: user.email, role: user.role } }), {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Set-Cookie": `nxt_session=${sessionToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800` }
    });
  } catch (error) {
    console.error("Artist login code verification failed:", error?.message || String(error));
    return json({ success: false, error: "Could not verify the sign-in code. Please try again." }, 503);
  }
}

async function bootstrapAdmin(request, env) {
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
  if (!isSameOriginRequest(request)) return json({ success: false, error: "Request origin could not be verified." }, 403);
  const suppliedToken = request.headers.get("authorization") || "";
  if (!env.ADMIN_BOOTSTRAP_TOKEN) {
    return json({ success: false, error: "Bootstrap secret is not configured on this Worker environment." }, 503);
  }
  if (suppliedToken !== `Bearer ${env.ADMIN_BOOTSTRAP_TOKEN}`) {
    return json({ success: false, error: "Bootstrap secret did not match." }, 401);
  }
  if (!env.DB) return json({ success: false, error: "Account service is unavailable." }, 503);
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
    return json({ success: false, error: "JSON request required." }, 415);
  }
  let body;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 4096) return json({ success: false, error: "Request is too large." }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ success: false, error: "Invalid request." }, 400);
  }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (email.length < 3 || email.length > 254 ||
      !(email.includes("@") && email.lastIndexOf(".") > email.indexOf("@") + 1 && !email.includes(" "))) {
    return json({ success: false, error: "Enter a valid email address." }, 400);
  }
  if (password.length < 14 || password.length > 128) {
    return json({ success: false, error: "Administrator password must be between 14 and 128 characters." }, 400);
  }
  try {
    const existingAdmin = await env.DB.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").first();
    if (existingAdmin) return json({ success: false, error: "Administrator setup has already been completed." }, 409);

    const saltBytes = crypto.getRandomValues(new Uint8Array(16));
    const salt = toBase64Url(saltBytes);
    const passwordHash = await hashPassword(password, saltBytes);
    const now = new Date().toISOString();

    const existingUser = await env.DB.prepare("SELECT id FROM users WHERE email = ? LIMIT 1").bind(email).first();
    if (existingUser) {
      await env.DB.prepare(
        "UPDATE users SET password_hash = ?, password_salt = ?, role = 'admin', account_status = 'active', email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')"
      ).bind(passwordHash, salt, now, existingUser.id).run();
    } else {
      await env.DB.prepare(
        "INSERT INTO users (id, email, password_hash, password_salt, role, account_status, email_verified_at) SELECT ?, ?, ?, ?, 'admin', 'active', ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')"
      ).bind(crypto.randomUUID(), email, passwordHash, salt, now).run();
    }

    const createdAdmin = await env.DB.prepare("SELECT id FROM users WHERE email = ? AND role = 'admin' LIMIT 1").bind(email).first();
    if (!createdAdmin) return json({ success: false, error: "Administrator setup could not be completed. Please retry or contact support." }, 409);
    return json({ success: true, message: "NXT Records administrator account created. You can now sign in." }, 201);
  } catch (error) {
    const diagnostic = String(error?.message || error || "Unknown database error").replace(/[\\r\\n]+/g, " ").slice(0, 180);
    console.error("NXT admin bootstrap database operation failed:", diagnostic);
    return json({
      success: false,
      error: "Administrator setup database error.",
      diagnostic
    }, 500);
  }
}

async function registerArtist(request, env) {
  // Keep public registration disabled until rate limiting and email verification
  // have been configured and tested in production.
  if (env.REGISTRATION_ENABLED !== "true") {
    return json({ success: false, error: "Registration is temporarily unavailable." }, 503);
  }

  if (request.method !== "POST") {
    return json({ success: false, error: "Method not allowed." }, 405);
  }
  if (!isSameOriginRequest(request)) {
    return json({ success: false, error: "Request origin could not be verified." }, 403);
  }

  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return json({ success: false, error: "Send a JSON request." }, 415);
  }

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > 4096) {
    return json({ success: false, error: "Request is too large." }, 413);
  }

  let rawBody;
  let body;
  try {
    rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > 4096) {
      return json({ success: false, error: "Request is too large." }, 413);
    }
    body = JSON.parse(rawBody);
  } catch {
    return json({ success: false, error: "Invalid JSON." }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ success: false, error: "Invalid request body." }, 400);
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (email.length < 3 || email.length > 254 ||
      !(email.includes("@") && email.lastIndexOf(".") > email.indexOf("@") + 1 && !email.includes(" "))) {
    return json({ success: false, error: "Enter a valid email address." }, 400);
  }

  if (password.length < 12 || password.length > 128) {
    return json({ success: false, error: "Password must be between 12 and 128 characters." }, 400);
  }

  if (!env.DB) {
    return json({ success: false, error: "Registration service is unavailable." }, 503);
  }

  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const passwordSalt = toBase64Url(saltBytes);
  const passwordHash = await hashPassword(password, saltBytes);
  const userId = crypto.randomUUID();

  try {
    await env.DB.prepare(
      "INSERT INTO users (id, email, password_hash, password_salt, role, account_status) VALUES (?, ?, ?, ?, 'artist', 'pending')"
    ).bind(userId, email, passwordHash, passwordSalt).run();
  } catch (error) {
    // Do not return database details or reveal whether an email is registered.
    return json({
      success: false,
      error: "Unable to create this account. Check the details or try signing in.",
    }, 409);
  }

  // Create a single-use verification token. Only its SHA-256 hash is stored.
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const verificationToken = toBase64Url(tokenBytes);
  const tokenHashBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verificationToken));
  const tokenHash = toBase64Url(new Uint8Array(tokenHashBytes));
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  try {
    await env.DB.prepare(
      "INSERT INTO email_verification_tokens (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, tokenHash, expiresAt).run();
  } catch {
    return json({ success: false, error: "Could not prepare email verification. Please try again." }, 503);
  }

  const verifyUrl = new URL("/api/auth/verify", new URL(request.url).origin);
  verifyUrl.searchParams.set("token", verificationToken);

  if (!env.RESEND_API_KEY) {
    return json({ success: false, error: "Email verification is not configured. Your account remains pending." }, 503);
  }

  let mailResponse;
  try {
    mailResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `nxt-verification-${userId}`,
      },
      body: JSON.stringify({
        from: "NXT Records <onboarding@resend.dev>",
        to: [email],
        subject: "Verify your NXT Records account",
        text: `Welcome to NXT Records. Verify your email within 24 hours using this link: ${verifyUrl.toString()}`,
        html: `<p>Welcome to NXT Records.</p><p><a href="${verifyUrl.toString()}">Verify your email address</a></p><p>This link expires in 24 hours. If you did not create this account, ignore this email.</p>`,
      }),
    });
  } catch {
    return json({ success: false, error: "Could not send the verification email. Your account remains pending." }, 502);
  }

  if (!mailResponse.ok) {
    return json({ success: false, error: "The email provider rejected the verification email. Your account remains pending. A verified sending domain is required for public sign-ups." }, 502);
  }

  return json({
    success: true,
    message: "Account created. Check your email and follow the verification link. Sign-in is not available yet.",
    account: { id: userId, email, role: "artist", status: "pending" },
  }, 201);
}


async function ensureChatTables(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS chat_conversations (
      id TEXT PRIMARY KEY, artist_id TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,
      sender_id TEXT NOT NULL, sender_role TEXT NOT NULL,
      message TEXT NOT NULL, created_at TEXT NOT NULL
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation ON chat_messages(conversation_id, created_at)")
  ]);
}
async function getOrCreateChatConversation(env, artistId) {
  let row = await env.DB.prepare("SELECT id FROM chat_conversations WHERE artist_id = ?").bind(artistId).first();
  if (!row) {
    const id = crypto.randomUUID(), now = new Date().toISOString();
    await env.DB.prepare("INSERT OR IGNORE INTO chat_conversations (id, artist_id, created_at, updated_at) VALUES (?, ?, ?, ?)").bind(id, artistId, now, now).run();
    row = await env.DB.prepare("SELECT id FROM chat_conversations WHERE artist_id = ?").bind(artistId).first();
  }
  return row;
}
async function artistChat(request, env) {
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({ success:false, error:"Sign in required." }, 401);
    if (account.role !== "artist" && account.role !== "admin") return json({ success:false, error:"Artist account required." }, 403);
    if (request.method === "POST" && !isSameOriginRequest(request)) return json({success:false,error:"Request origin could not be verified."},403);
    await ensureChatTables(env);
    const conversation = await getOrCreateChatConversation(env, account.id);
    if (request.method === "GET") {
      const after = new URL(request.url).searchParams.get("after") || "";
      const rows = await env.DB.prepare(
        "SELECT id, sender_id, sender_role, message, created_at FROM chat_messages WHERE conversation_id = ? AND (? = '' OR created_at > ?) ORDER BY created_at ASC LIMIT 100"
      ).bind(conversation.id, after, after).all();
      return json({success:true,conversation_id:conversation.id,messages:rows.results||[]});
    }
    if (request.method !== "POST") return json({success:false,error:"Method not allowed."},405);
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 4096) return json({success:false,error:"Message is too long."},413);
    let body; try { body=JSON.parse(raw); } catch { return json({success:false,error:"Invalid request."},400); }
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message || message.length > 2000) return json({success:false,error:"Write a message of 1–2,000 characters."},400);
    const now = new Date().toISOString(), id = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO chat_messages (id,conversation_id,sender_id,sender_role,message,created_at) VALUES (?,?,?,?,?,?)").bind(id,conversation.id,account.id,account.role,message,now),
      env.DB.prepare("UPDATE chat_conversations SET updated_at = ? WHERE id = ?").bind(now,conversation.id)
    ]);
    return json({success:true,message:{id,sender_id:account.id,sender_role:account.role,message,created_at:now}},201);
  } catch (error) {
    console.error("Artist chat failed:",error?.message||String(error));
    return json({success:false,error:"Chat is temporarily unavailable. Please try again."},503);
  }
}
async function adminChat(request, env) {
  try {
    const account = await getSessionUser(request, env);
    if (!account) return json({success:false,error:"Sign in required."},401);
    if (account.role !== "admin") return json({success:false,error:"Administrator access required."},403);
    if (request.method === "POST" && !isSameOriginRequest(request)) return json({success:false,error:"Request origin could not be verified."},403);
    await ensureChatTables(env);
    const url = new URL(request.url);
    if (request.method === "GET" && !url.searchParams.get("conversation_id")) {
      const rows = await env.DB.prepare(
        `SELECT c.id, c.updated_at, c.created_at, u.email, ap.artist_name,
          (SELECT m.message FROM chat_messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
          (SELECT m.created_at FROM chat_messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_at,
          (SELECT m.sender_role FROM chat_messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_role
         FROM chat_conversations c JOIN users u ON u.id=c.artist_id
         LEFT JOIN artist_profiles ap ON ap.user_id=u.id
         ORDER BY c.updated_at DESC LIMIT 200`
      ).all();
      return json({success:true,conversations:rows.results||[]});
    }
    const conversationId = request.method === "GET" ? (url.searchParams.get("conversation_id")||"") : "";
    let body = {};
    if (request.method === "POST") {
      const raw=await request.text();
      if (new TextEncoder().encode(raw).byteLength>4096) return json({success:false,error:"Message is too long."},413);
      try { body=JSON.parse(raw); } catch { return json({success:false,error:"Invalid request."},400); }
    }
    const id = conversationId || (typeof body.conversation_id==="string"?body.conversation_id:"");
    if (!id || id.length>80) return json({success:false,error:"Choose a conversation."},400);
    const conversation = await env.DB.prepare("SELECT id FROM chat_conversations WHERE id = ?").bind(id).first();
    if (!conversation) return json({success:false,error:"Conversation not found."},404);
    if (request.method === "GET") {
      const after=url.searchParams.get("after")||"";
      const rows=await env.DB.prepare("SELECT id,sender_id,sender_role,message,created_at FROM chat_messages WHERE conversation_id=? AND (?='' OR created_at>?) ORDER BY created_at ASC LIMIT 100").bind(id,after,after).all();
      return json({success:true,conversation_id:id,messages:rows.results||[]});
    }
    if (request.method !== "POST") return json({success:false,error:"Method not allowed."},405);
    const message=typeof body.message==="string"?body.message.trim():"";
    if (!message || message.length>2000) return json({success:false,error:"Write a message of 1–2,000 characters."},400);
    const now=new Date().toISOString(), messageId=crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO chat_messages (id,conversation_id,sender_id,sender_role,message,created_at) VALUES (?,?,?,?,?,?)").bind(messageId,id,account.id,"admin",message,now),
      env.DB.prepare("UPDATE chat_conversations SET updated_at=? WHERE id=?").bind(now,id)
    ]);
    return json({success:true,message:{id:messageId,sender_id:account.id,sender_role:"admin",message,created_at:now}},201);
  } catch(error) {
    console.error("Admin chat failed:",error?.message||String(error));
    return json({success:false,error:"Chat is temporarily unavailable. Please try again."},503);
  }
}


async function ensurePublicSupportTables(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS public_support_conversations (
      id TEXT PRIMARY KEY, visitor_token TEXT NOT NULL UNIQUE,
      visitor_name TEXT, visitor_email TEXT, human_requested INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    `),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS public_support_messages (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, sender_role TEXT NOT NULL,
      message TEXT NOT NULL, created_at TEXT NOT NULL
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_public_support_messages ON public_support_messages(conversation_id,created_at)")
  ]);
  try { await env.DB.prepare("ALTER TABLE public_support_conversations ADD COLUMN human_requested INTEGER NOT NULL DEFAULT 0").run(); } catch {}
}
function supportCookie(request) {
  const match=(request.headers.get("Cookie")||"").match(/(?:^|;\s*)nxt_support=([A-Za-z0-9_-]{30,60})/);
  return match?match[1]:"";
}
async function publicSupportChat(request,env) {
  if(!env.DB)return json({success:false,error:"Support chat is temporarily unavailable."},503);
  if(request.method!=="GET"&&request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  if(request.method==="POST"&&!isSameOriginRequest(request))return json({success:false,error:"Request origin could not be verified."},403);
  await ensurePublicSupportTables(env);
  let token=supportCookie(request),fresh=false;
  if(!token){token=toBase64Url(crypto.getRandomValues(new Uint8Array(32)));fresh=true;}
  let conversation=await env.DB.prepare("SELECT id FROM public_support_conversations WHERE visitor_token=?").bind(token).first();
  if(!conversation){
    const id=crypto.randomUUID(),now=new Date().toISOString();
    await env.DB.prepare("INSERT INTO public_support_conversations (id,visitor_token,created_at,updated_at) VALUES (?,?,?,?)").bind(id,token,now,now).run();
    conversation={id};fresh=true;
  }
  const headers=fresh?{"Set-Cookie":`nxt_support=${token}; Path=/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax`}:{};
  const url=new URL(request.url);
  if(request.method==="GET"){
    const after=url.searchParams.get("after")||"";
    const rows=await env.DB.prepare("SELECT id,sender_role,message,created_at FROM public_support_messages WHERE conversation_id=? AND (?='' OR created_at>?) ORDER BY created_at ASC LIMIT 100").bind(conversation.id,after,after).all();
    return Response.json({success:true,messages:rows.results||[]},{headers:{...headers,"Cache-Control":"no-store"}});
  }
  const raw=await request.text();if(new TextEncoder().encode(raw).byteLength>4096)return json({success:false,error:"Message too long."},413);
  let body;try{body=JSON.parse(raw)}catch{return json({success:false,error:"Invalid request."},400)}
  const message=typeof body.message==="string"?body.message.trim():"";
  if(!message||message.length>2000)return json({success:false,error:"Write a message of 1–2,000 characters."},400);
  const name=typeof body.name==="string"?body.name.trim().slice(0,80):null;
  const email=typeof body.email==="string"?body.email.trim().slice(0,254):null;
  const now=new Date().toISOString(),id=crypto.randomUUID();
  const state=await env.DB.prepare("SELECT human_requested FROM public_support_conversations WHERE id=?").bind(conversation.id).first();
  await env.DB.batch([
    env.DB.prepare("UPDATE public_support_conversations SET visitor_name=COALESCE(?,visitor_name),visitor_email=COALESCE(?,visitor_email),updated_at=? WHERE id=?").bind(name||null,email||null,now,conversation.id),
    env.DB.prepare("INSERT INTO public_support_messages (id,conversation_id,sender_role,message,created_at) VALUES (?,?,?,?,?)").bind(id,conversation.id,"visitor",message,now)
  ]);
  const visitorMessage={id,sender_role:"visitor",message,created_at:now};
  if(state?.human_requested)return Response.json({success:true,message:visitorMessage,human_requested:true},{status:201,headers:{...headers,"Cache-Control":"no-store"}});
  let reply="",human=false;
  const explicitHuman=/\b(human|person|real agent|someone from support|speak to (a )?person|talk to (a )?person)\b/i.test(message);
  if(explicitHuman){human=true;reply="Of course — I’m requesting a human support agent to take over this conversation. Your messages have been sent to the NXT Records support team.";}
  else if(!env.AI){human=true;reply="I’m temporarily unable to access the AI support assistant, so I’m requesting a human support agent to take over. Your message has been sent to the NXT Records support team.";}
  else{
    try{
      const history=await env.DB.prepare("SELECT sender_role,message FROM public_support_messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 12").bind(conversation.id).all();
      const messages=(history.results||[]).reverse().map(item=>({role:item.sender_role==="visitor"?"user":"assistant",content:item.message}));
      const result=await env.AI.run("@cf/meta/llama-3.1-8b-instruct",{messages:[
        {role:"system",content:"You are the NXT Records website support agent. Help visitors with artist accounts, release submissions, music distribution, release delivery, royalties, label policies and general NXT Records enquiries. Be friendly, concise and accurate. Never invent account-specific facts, release statuses, payment information, promises, or policies. You cannot access private accounts or change records. If a request needs account access, a human decision, sensitive billing/royalty investigation, complaints, legal matters, or you do not know the answer, set needs_human=true and briefly explain that a human agent is being requested. If the visitor explicitly asks for a human, always escalate. Return ONLY valid JSON with keys reply (string) and needs_human (boolean)."},
        ...messages
      ]});
      const rawReply=typeof result?.response==="string"?result.response:"";
      let parsed=null;try{parsed=JSON.parse(rawReply.replace(/^\s*```(?:json)?/i,"").replace(/```\s*$/,"").trim());}catch{}
      if(parsed&&typeof parsed.reply==="string"){reply=parsed.reply.slice(0,3000);human=parsed.needs_human===true;}
      else{reply=rawReply.slice(0,3000);human=!reply||/cannot help|don't know|not sure|unable to|speak to.*human/i.test(reply);}
      if(!reply){human=true;reply="I’m unable to resolve this reliably, so I’m requesting a human support agent to take over.";}
      if(human&&!/human|support agent|team/i.test(reply))reply+=" I’m requesting a human support agent to take over.";
    }catch(error){console.error("Public support AI failed:",error?.message||String(error));human=true;reply="I’m unable to resolve this right now, so I’m requesting a human support agent to take over. Your message has been sent to the NXT Records support team.";}
  }
  const aiId=crypto.randomUUID(),aiTime=new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO public_support_messages (id,conversation_id,sender_role,message,created_at) VALUES (?,?,?,?,?)").bind(aiId,conversation.id,"assistant",reply,aiTime),
    env.DB.prepare("UPDATE public_support_conversations SET human_requested=?,updated_at=? WHERE id=?").bind(human?1:0,aiTime,conversation.id)
  ]);
  return Response.json({success:true,message:visitorMessage,reply:{id:aiId,sender_role:"assistant",message:reply,created_at:aiTime},human_requested:human},{status:201,headers:{...headers,"Cache-Control":"no-store"}});
}
async function adminPublicSupport(request,env) {
  const account=await getSessionUser(request,env);
  if(!account)return json({success:false,error:"Sign in required."},401);
  if(account.role!=="admin")return json({success:false,error:"Administrator access required."},403);
  if(request.method!=="GET"&&!isSameOriginRequest(request))return json({success:false,error:"Request origin could not be verified."},403);
  await ensurePublicSupportTables(env);
  const url=new URL(request.url),id=url.searchParams.get("conversation_id")||"";
  if(request.method==="GET"&&!id){
    const rows=await env.DB.prepare(`SELECT c.id,c.visitor_name,c.visitor_email,c.updated_at,
      (SELECT m.message FROM public_support_messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
      (SELECT m.sender_role FROM public_support_messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_sender,
      c.human_requested
      FROM public_support_conversations c ORDER BY c.updated_at DESC LIMIT 200`).all();
    return json({success:true,conversations:rows.results||[]});
  }
  if(request.method==="GET"&&id){
    const after=url.searchParams.get("after")||"";
    const rows=await env.DB.prepare("SELECT id,sender_role,message,created_at FROM public_support_messages WHERE conversation_id=? AND (?='' OR created_at>?) ORDER BY created_at ASC LIMIT 100").bind(id,after,after).all();
    return json({success:true,messages:rows.results||[]});
  }
  if(request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  const raw=await request.text();if(new TextEncoder().encode(raw).byteLength>4096)return json({success:false,error:"Message too long."},413);
  let body;try{body=JSON.parse(raw)}catch{return json({success:false,error:"Invalid request."},400)}
  const conversationId=typeof body.conversation_id==="string"?body.conversation_id:"";
  const message=typeof body.message==="string"?body.message.trim():"";
  if(!conversationId||!message||message.length>2000)return json({success:false,error:"Select a conversation and write a reply."},400);
  const exists=await env.DB.prepare("SELECT id FROM public_support_conversations WHERE id=?").bind(conversationId).first();
  if(!exists)return json({success:false,error:"Conversation not found."},404);
  const now=new Date().toISOString(),messageId=crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO public_support_messages (id,conversation_id,sender_role,message,created_at) VALUES (?,?,?,?,?)").bind(messageId,conversationId,"admin",message,now),
    env.DB.prepare("UPDATE public_support_conversations SET updated_at=?,human_requested=0 WHERE id=?").bind(now,conversationId)
  ]);
  return json({success:true,message:{id:messageId,sender_role:"admin",message,created_at:now}},201);
}

    const requestUrl = new URL(request.url);

    if (requestUrl.pathname === "/api/email/test") {
      if (request.method !== "POST") {
        return json({ success: false, error: "Method not allowed." }, 405);
      }

      const suppliedToken = request.headers.get("authorization") || "";
      if (!env.EMAIL_TEST_TOKEN || suppliedToken !== `Bearer ${env.EMAIL_TEST_TOKEN}`) {
        return json({ success: false, error: "Unauthorized." }, 401);
      }

      if (!env.RESEND_API_KEY || !env.RESEND_TEST_TO) {
        return json({ success: false, error: "Email test is not configured." }, 503);
      }

      let resendResponse;
      try {
        resendResponse = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${env.RESEND_API_KEY}`,
            "Content-Type": "application/json",
            "Idempotency-Key": `nxt-email-test-${crypto.randomUUID()}`,
          },
          body: JSON.stringify({
            from: "NXT Records <onboarding@resend.dev>",
            to: [env.RESEND_TEST_TO],
            subject: "NXT Records email setup test",
            text: "This is a test email from NXT Records. If you received this message, the Resend connection is working.",
          }),
        });
      } catch {
        return json({ success: false, error: "Could not contact the email service." }, 502);
      }

      if (!resendResponse.ok) {
        return json({ success: false, error: "The email service rejected the test message. Check the Resend configuration." }, 502);
      }

      const resendData = await resendResponse.json().catch(() => ({}));
      return json({
        success: true,
        message: "Test email accepted by Resend.",
        email_id: resendData.id || null,
      });
    }

    if (requestUrl.pathname === "/api/email/verification-test") {
      if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);
      const suppliedToken = request.headers.get("authorization") || "";
      if (!env.EMAIL_TEST_TOKEN || suppliedToken !== `Bearer ${env.EMAIL_TEST_TOKEN}`) {
        return json({ success: false, error: "Unauthorized." }, 401);
      }
      if (!env.DB || !env.RESEND_API_KEY || !env.RESEND_TEST_TO) {
        return json({ success: false, error: "Verification test is not configured." }, 503);
      }
      const testId = crypto.randomUUID();
      const salt = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
      const fakeHash = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
      const testEmail = `verification-test-${testId}@example.invalid`;
      const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const tokenHash = toBase64Url(new Uint8Array(digest));
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO users (id, email, password_hash, password_salt, role, account_status) VALUES (?, ?, ?, ?, 'artist', 'pending')").bind(testId, testEmail, fakeHash, salt),
          env.DB.prepare("INSERT INTO email_verification_tokens (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), testId, tokenHash, expiresAt)
        ]);
      } catch {
        return json({ success: false, error: "Could not create the temporary verification test." }, 503);
      }
      const verifyUrl = new URL("/api/auth/verify", requestUrl.origin);
      verifyUrl.searchParams.set("token", token);
      let mail;
      try {
        mail = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": `nxt-verification-test-${testId}` },
          body: JSON.stringify({
            from: "NXT Records <onboarding@resend.dev>",
            to: [env.RESEND_TEST_TO],
            subject: "NXT Records verification flow test",
            text: `This is a temporary verification test. Open this one-time link: ${verifyUrl.toString()}`,
            html: `<p>This is a temporary verification test.</p><p><a href="${verifyUrl.toString()}">Verify the test account</a></p><p>This link expires in 24 hours.</p>`
          })
        });
      } catch {
        return json({ success: false, error: "Email service could not be reached. A temporary test account was created." }, 502);
      }
      if (!mail.ok) return json({ success: false, error: "Email service rejected the message. A temporary test account was created." }, 502);
      return json({ success: true, message: "Verification test email sent to the configured test inbox." });
    }

    if (requestUrl.pathname === "/api/auth/verify") {
      if (request.method !== "GET") {
        return json({ success: false, error: "Method not allowed." }, 405);
      }
      const token = requestUrl.searchParams.get("token") || "";
      if (!/^[A-Za-z0-9_-]{40,50}$/.test(token) || !env.DB) {
        return new Response("This verification link is invalid or has expired.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const tokenHash = toBase64Url(new Uint8Array(digest));
      try {
        const record = await env.DB.prepare(
          "SELECT id, user_id FROM email_verification_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?"
        ).bind(tokenHash, new Date().toISOString()).first();
        if (!record) {
          return new Response("This verification link is invalid, expired, or already used.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }
        const now = new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare("UPDATE users SET account_status = 'active', email_verified_at = ?, updated_at = ? WHERE id = ? AND account_status = 'pending'").bind(now, now, record.user_id),
          env.DB.prepare("UPDATE email_verification_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(now, record.id),
        ]);
        return new Response("Your NXT Records email address is verified. You can return to the website. Sign-in will be available once the login system is complete.", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
      } catch {
        return new Response("Verification could not be completed. Please try again later.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
    }

    if (requestUrl.pathname === "/api/admin/bootstrap") {
      return bootstrapAdmin(request, env);
    }

    if (requestUrl.pathname === "/api/support/chat") return publicSupportChat(request,env);
    if (requestUrl.pathname === "/api/admin/public-support") return adminPublicSupport(request,env);

    if (requestUrl.pathname === "/api/artist/chat") {
      return artistChat(request, env);
    }
    if (requestUrl.pathname === "/api/admin/chat") {
      return adminChat(request, env);
    }

    if (requestUrl.pathname === "/api/admin/access") {
      return adminAccess(request, env);
    }

    if (requestUrl.pathname === "/api/admin/royalties") {
      return adminRoyalties(request, env);
    }

    if (requestUrl.pathname === "/api/admin/once/connection") {
      return adminOnceConnection(request, env);
    }

    if (requestUrl.pathname === "/api/admin/delivery-centre") {
      if (request.method === "POST") return updateAdminDelivery(request, env);
      return adminDeliveryCentre(request, env);
    }
    if (requestUrl.pathname === "/api/admin/delivery-history") {
      return adminDeliveryHistory(request, env);
    }

    if (requestUrl.pathname === "/api/admin/release-files") {
      return adminReleaseFiles(request, env);
    }

    if (requestUrl.pathname === "/api/admin/release-file") {
      return adminReleaseFile(request, env);
    }

    if (requestUrl.pathname === "/api/admin/releases") {
      if (request.method === "POST") return updateAdminRelease(request, env);
      return adminReleases(request, env);
    }

    if (requestUrl.pathname === "/api/admin/artists") {
      return adminArtists(request, env);
    }

    if (requestUrl.pathname === "/api/admin/delete-verification-test") {
      return deleteVerificationTestArtist(request, env);
    }

    if (requestUrl.pathname === "/api/artist/royalties") {
      return artistRoyalties(request, env);
    }

    if (requestUrl.pathname === "/api/artist/releases") {
      if (request.method === "POST") return submitArtistRelease(request, env);
      return listArtistReleases(request, env);
    }

    if (requestUrl.pathname === "/api/artist/release-files") {
      if (request.method === "POST") return uploadArtistReleaseFile(request, env);
      return listArtistReleaseFiles(request, env);
    }

    if (requestUrl.pathname === "/api/artist/profile") {
      if (request.method === "POST") return saveArtistProfile(request, env);
      return getArtistProfile(request, env);
    }

    if (requestUrl.pathname === "/api/auth/me") {
      return authMe(request, env);
    }

    if (requestUrl.pathname === "/api/auth/logout") {
      return logoutArtist(request, env);
    }

    if (requestUrl.pathname === "/api/auth/login") {
      return loginArtist(request, env);
    }

    if (requestUrl.pathname === "/api/auth/request-code") {
      return requestArtistLoginCode(request, env);
    }

    if (requestUrl.pathname === "/api/auth/verify-code") {
      return verifyArtistLoginCode(request, env);
    }

    if (requestUrl.pathname === "/api/auth/registration-status") {
      if (request.method !== "GET") return json({ success: false, error: "Method not allowed." }, 405);
      return json({ success: true, registration_open: env.REGISTRATION_ENABLED === "true" });
    }

    if (requestUrl.pathname === "/api/auth/register") {
      return registerArtist(request, env);
    }

    if (new URL(request.url).pathname === "/api/health") {
  try {
    const result = await env.DB.prepare(
      "SELECT COUNT(*) AS total FROM sqlite_master WHERE type = 'table'"
    ).first();

    return Response.json({
      success: true,
      database: "connected",
      tables: result.total
    });
  } catch (error) {
    return Response.json({
      success: false,
      database: "error"
    }, { status: 500 });
  }
}
    const url = new URL(request.url);
    const domain = url.origin;

    // Robots.txt
    if (url.pathname === "/robots.txt") {
      const robotsTxt = `User-agent: *
Allow: /
Disallow: /admin
Disallow: /portal
Sitemap: ${domain}/sitemap.xml
`;

      return new Response(robotsTxt, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    // XML Sitemap
    if (url.pathname === "/sitemap.xml") {
      const routes = [
        "/",
        "/about",
        "/artists",
        "/distribution",
        "/contact",
        "/privacy",
        "/submit",
      ];

      const lastMod = new Date().toISOString().split("T")[0];

      const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${routes.map(route => `  <url>
    <loc>${domain}${route}</loc>
    <lastmod>${lastMod}</lastmod>
    <changefreq>weekly</changefreq>
  </url>`).join("\n")}
</urlset>`;

      return new Response(sitemapXml, {
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    // Friendly routes
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    let assetPath = url.pathname;

    if (pathname === "/portal") {
      assetPath = "/portal.html";
    } else if (pathname === "/admin") {
      assetPath = "/admin.html";
    } else if (pathname === "/email-test") {
      assetPath = "/email-test.html";
    }

    // Static website assets
    if (env.ASSETS) {
      const assetUrl = new URL(request.url);
      assetUrl.pathname = assetPath;

      const assetRequest = new Request(assetUrl.toString(), request);
      const response = await env.ASSETS.fetch(assetRequest);
      const headers = new Headers(response.headers);

      if (pathname === "/portal" || pathname === "/admin") {
        headers.set("X-Robots-Tag", "noindex, nofollow");
      } else if (pathname === "/" || /\.(html?)$/i.test(assetPath)) {
        headers.set("X-Robots-Tag", "index, follow");
      }

      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }

    return new Response(
      "NXT Records site assets are not configured. Bind your static assets directory as ASSETS in Cloudflare Worker settings.",
      {
        status: 500,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
        },
      }
    );
  },
};
