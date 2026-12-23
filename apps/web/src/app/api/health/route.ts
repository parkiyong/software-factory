import { NextResponse } from "next/server";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  try {
    const s = getServices();
    s.fdb.sqlite.prepare("SELECT 1").get();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
