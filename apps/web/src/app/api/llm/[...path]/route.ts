import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

function verifyTurnToken(secret: string, token: string): boolean {
  if (!secret || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const s = await getServices();
  const token =
    request.headers.get("x-factory-turn-token") ??
    (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");

  if (!verifyTurnToken(s.rpcSecret, token)) {
    return NextResponse.json({ error: "invalid_turn_token" }, { status: 401 });
  }

  const { path: segments } = await context.params;
  const upstreamBase = (process.env.FACTORY_LLM_UPSTREAM_URL ?? "https://api.anthropic.com").replace(/\/$/, "");
  const upstreamKey = process.env.ANTHROPIC_API_KEY ?? process.env.OPENAI_API_KEY ?? "";
  if (!upstreamKey) {
    return NextResponse.json({ error: "upstream_key_missing" }, { status: 503 });
  }

  const target = `${upstreamBase}/${segments.join("/")}`;
  const body = await request.text();
  const upstream = await fetch(target, {
    method: "POST",
    headers: {
      "content-type": request.headers.get("content-type") ?? "application/json",
      authorization: `Bearer ${upstreamKey}`,
      "x-api-key": upstreamKey,
    },
    body,
  });

  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
    },
  });
}
