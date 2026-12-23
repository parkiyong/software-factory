import { NextResponse } from "next/server";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const s = getServices();
  if (s.rpcSecret && request.headers.get("authorization") !== `Bearer ${s.rpcSecret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = (await request.json().catch(() => ({}))) as { seq?: number };
  s.hub.notify(typeof body.seq === "number" ? body.seq : undefined);
  return NextResponse.json({ ok: true });
}
