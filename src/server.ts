import "./lib/error-capture";

import fs from "node:fs";
import path from "node:path";
import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { startCryptoDepositPoller } from "./lib/web3/crypto-service.server";
import { ensureSeededAdminAccount } from "./lib/admin-seed.server";
import { startDatabaseBackupScheduler } from "./lib/db-backup.server";

// Ensure configured admin account exists cleanly & start background workers (skip during build)
const isBuildTime =
  process.env.npm_lifecycle_event === "build" ||
  process.argv.some((arg) => arg.includes("vite"));

if (!isBuildTime) {
  setTimeout(() => {
    void ensureSeededAdminAccount();
  }, 3000);
  startCryptoDepositPoller();
  startDatabaseBackupScheduler();
}

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => ((m as { default?: ServerEntry }).default ?? (m as unknown as ServerEntry)),
    );
  }
  return serverEntryPromise;
}

function brandedErrorResponse(): Response {
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isCatastrophicSsrErrorBody(body: string, responseStatus: number): boolean {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return false;
  }

  if (!payload || Array.isArray(payload) || typeof payload !== "object") {
    return false;
  }

  const fields = payload as Record<string, unknown>;
  const expectedKeys = new Set(["message", "status", "unhandled"]);
  if (!Object.keys(fields).every((key) => expectedKeys.has(key))) {
    return false;
  }

  return (
    fields.unhandled === true &&
    fields.message === "HTTPError" &&
    (fields.status === undefined || fields.status === responseStatus)
  );
}

async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isCatastrophicSsrErrorBody(body, response.status)) {
    return response;
  }

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return brandedErrorResponse();
}

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".json": "application/json",
};

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

async function proxyUpstream(request: Request, upstreamBase: string, stripPrefix: string): Promise<Response> {
  const url = new URL(request.url);
  const subPath = url.pathname.slice(stripPrefix.length) || "/";
  const targetUrl = `${upstreamBase.replace(/\/$/, "")}${subPath}${url.search}`;

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  });
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  const upstreamRes = await fetch(targetUrl, {
    method: request.method,
    headers,
    body,
    redirect: "manual",
  });

  const resHeaders = new Headers();
  upstreamRes.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower !== "content-encoding" && lower !== "transfer-encoding" && lower !== "content-length") {
      resHeaders.append(key, value);
    }
  });

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: resHeaders,
  });
}

async function handleSelfHostedStorage(request: Request, pathname: string): Promise<Response> {
  const uploadsDir = path.resolve(process.env.UPLOADS_DIR || path.join(process.cwd(), "uploads"));

  if (pathname === "/storage/v1/bucket" && request.method === "GET") {
    return new Response(
      JSON.stringify([
        { id: "branding", name: "branding", public: true },
        { id: "avatars", name: "avatars", public: true },
      ]),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }

  if (pathname.startsWith("/storage/v1/object/public/") && (request.method === "GET" || request.method === "HEAD")) {
    const relPath = pathname.replace("/storage/v1/object/public/", "");
    const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
    const filePath = path.join(uploadsDir, safeRel);
    if (filePath.startsWith(uploadsDir) && fs.existsSync(filePath)) {
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      const fileBuf = request.method === "HEAD" ? null : fs.readFileSync(filePath);
      return new Response(fileBuf, {
        status: 200,
        headers: {
          "content-type": contentType,
          "cache-control": "public, max-age=2592000",
        },
      });
    }
    return new Response(
      JSON.stringify({ statusCode: "404", error: "Not Found", message: "The resource was not found" }),
      { status: 404, headers: { "content-type": "application/json" } },
    );
  }

  if (pathname.startsWith("/storage/v1/object/") && (request.method === "POST" || request.method === "PUT")) {
    const cleanPath = pathname.replace("/storage/v1/object/", "");
    const safePath = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, "");
    const targetPath = path.join(uploadsDir, safePath);
    if (!targetPath.startsWith(uploadsDir)) {
      return new Response(JSON.stringify({ error: "Invalid path" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    let bodyBuffer = Buffer.from(await request.arrayBuffer());
    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      const boundary = contentType.split("boundary=")[1]?.split(";")[0]?.trim();
      if (boundary) {
        const boundaryBuf = Buffer.from("--" + boundary);
        const startIdx = bodyBuffer.indexOf(boundaryBuf);
        if (startIdx !== -1) {
          const headerEnd = bodyBuffer.indexOf("\r\n\r\n", startIdx);
          if (headerEnd !== -1) {
            const nextBoundary = bodyBuffer.indexOf(boundaryBuf, headerEnd + 4);
            if (nextBoundary !== -1) {
              bodyBuffer = bodyBuffer.subarray(headerEnd + 4, nextBoundary - 2);
            }
          }
        }
      }
    }

    fs.writeFileSync(targetPath, bodyBuffer);
    const parts = cleanPath.split("/");
    const bucket = parts[0];
    const filePart = parts.slice(1).join("/");
    return new Response(
      JSON.stringify({
        Key: `${bucket}/${filePart}`,
        Id: filePart,
        path: filePart,
        fullPath: `${bucket}/${filePart}`,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }

  return new Response(JSON.stringify({ error: "Not Found" }), {
    status: 404,
    headers: { "content-type": "application/json" },
  });
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const url = new URL(request.url);
      const pathname = url.pathname;

      // Built-in Supabase gateway routes for Railway self-hosted stack
      const gotrueUrl = process.env.GOTRUE_URL?.trim();
      if (gotrueUrl && pathname.startsWith("/auth/v1")) {
        return await proxyUpstream(request, gotrueUrl, "/auth/v1");
      }

      const postgrestUrl = process.env.POSTGREST_URL?.trim();
      if (postgrestUrl && pathname.startsWith("/rest/v1")) {
        return await proxyUpstream(request, postgrestUrl, "/rest/v1");
      }

      if (pathname.startsWith("/storage/v1")) {
        return await handleSelfHostedStorage(request, pathname);
      }

      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return brandedErrorResponse();
    }
  },
};
