import { NextRequest, NextResponse } from "next/server";

/**
 * Enforces RTO_SYNC_PASSCODE across mutating routes whenever the env var is set.
 * Returns a 401 NextResponse on mismatch, or null if authorized / disabled.
 */
export function checkOptionalPasscode(req: NextRequest): NextResponse | null {
  const expected = process.env.RTO_SYNC_PASSCODE?.trim() || "";
  if (!expected) return null;
  const provided = req.headers.get("x-rto-passcode")?.trim() || "";
  if (provided !== expected) {
    return NextResponse.json(
      { ok: false, errorCode: "AUTH_CONFIG", error: "Invalid or missing sync passcode." },
      { status: 401, headers: buildCorsHeaders(req) }
    );
  }
  return null;
}

/**
 * Strict ALLOWED_ORIGINS CORS header builder (comma-separated origins in env).
 */
export function buildCorsHeaders(req: NextRequest): Record<string, string> {
  const allowedRaw = process.env.ALLOWED_ORIGINS?.trim() || "";
  const origin = req.headers.get("origin")?.trim() || "";
  if (!allowedRaw || !origin) return {};

  const allowed = allowedRaw
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  if (allowed.includes(origin.replace(/\/+$/, ""))) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,x-rto-passcode,If-None-Match",
      "Access-Control-Expose-Headers": "ETag,Content-Disposition",
      Vary: "Origin",
    };
  }
  return {};
}

export function withCors(res: NextResponse, req: NextRequest): NextResponse {
  const headers = buildCorsHeaders(req);
  for (const [k, v] of Object.entries(headers)) {
    res.headers.set(k, v);
  }
  return res;
}

export function handleCorsOptions(req: NextRequest): NextResponse {
  return new NextResponse(null, { status: 204, headers: buildCorsHeaders(req) });
}
