import type { Config, Context } from "@netlify/functions";

/** Origine du service de statistiques, uniquement côté serveur. */
const UPSTREAM_ORIGIN = "https://umami.doknets.fr";

const SCRIPT_PATHS = new Set(["/m/s.js", "/m/s.js/"]);
const COLLECT_PATHS = new Set(["/m/api/send", "/m/api/send/"]);

function visitorIp(req: Request, context: Context): string | undefined {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (
    context.ip ||
    req.headers.get("x-nf-client-connection-ip") ||
    forwarded ||
    undefined
  );
}

function relayHeaders(req: Request, context: Context): Headers {
  const headers = new Headers();
  const userAgent = req.headers.get("user-agent");
  const acceptLanguage = req.headers.get("accept-language");
  const ip = visitorIp(req, context);

  if (userAgent) headers.set("user-agent", userAgent);
  if (acceptLanguage) headers.set("accept-language", acceptLanguage);
  if (ip) {
    headers.set("x-forwarded-for", ip);
    headers.set("x-real-ip", ip);
  }

  return headers;
}

/** Retire les identifiants du produit dans le script servi au navigateur. */
function neutralizePublicScript(source: string): string {
  return source.replace(/umami/gi, (match) => {
    if (match === "UMAMI") return "METRICS";
    if (match === "Umami") return "Metrics";
    if (match[0] === "U") return "Metrics";
    return "metrics";
  });
}

function restoreCollectHeader(name: string): string {
  return name.replace(/^x-metrics-/i, "x-umami-");
}

async function proxyScript(req: Request, context: Context): Promise<Response> {
  const headers = relayHeaders(req, context);
  headers.set("accept", "application/javascript, text/javascript, */*");

  try {
    const upstream = await fetch(`${UPSTREAM_ORIGIN}/script.js`, {
      method: "GET",
      headers,
    });

    if (!upstream.ok) {
      return new Response("Script indisponible", { status: 502 });
    }

    const body = neutralizePublicScript(await upstream.text());
    return new Response(req.method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "public, max-age=3600, must-revalidate",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response("Script indisponible", { status: 502 });
  }
}

async function proxyCollect(req: Request, context: Context): Promise<Response> {
  const headers = relayHeaders(req, context);
  const contentType = req.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);

  for (const name of [
    "x-metrics-website-id",
    "x-metrics-hostname",
    "x-metrics-cache",
    "x-umami-website-id",
    "x-umami-hostname",
    "x-umami-cache",
  ]) {
    const value = req.headers.get(name);
    if (value) headers.set(restoreCollectHeader(name), value);
  }

  try {
    const upstream = await fetch(`${UPSTREAM_ORIGIN}/api/send`, {
      method: "POST",
      headers,
      body: await req.arrayBuffer(),
    });

    const responseHeaders = new Headers({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    const upstreamType = upstream.headers.get("content-type");
    if (upstreamType) responseHeaders.set("content-type", upstreamType);

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return new Response("Collecte indisponible", { status: 502 });
  }
}

export default async (req: Request, context: Context) => {
  const pathname = new URL(req.url).pathname;

  if (SCRIPT_PATHS.has(pathname)) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Méthode non autorisée", { status: 405 });
    }
    return proxyScript(req, context);
  }

  if (COLLECT_PATHS.has(pathname)) {
    if (req.method !== "POST") {
      return new Response("Méthode non autorisée", { status: 405 });
    }
    return proxyCollect(req, context);
  }

  return new Response("Introuvable", { status: 404 });
};

export const config: Config = {
  path: ["/m/s.js", "/m/s.js/", "/m/api/send", "/m/api/send/"],
  method: ["GET", "POST"],
};
