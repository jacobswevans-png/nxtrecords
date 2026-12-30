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
      iterations: 310000,
    },
    key,
    256
  );

  return toBase64Url(new Uint8Array(bits));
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

  // No session is created here. Accounts stay pending until email verification
  // and the login/session endpoints are implemented.
  return json({
    success: true,
    message: "Account created. Email verification is not yet enabled, so you cannot sign in yet.",
    account: { id: userId, email, role: "artist", status: "pending" },
  }, 201);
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
