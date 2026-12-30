export default {
  async fetch(request, env, ctx) {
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
