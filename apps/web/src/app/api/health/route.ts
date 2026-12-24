import { NextResponse } from "next/server";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  try {
    const s = await getServices();
    await s.fdb.queryOne("SELECT 1 AS ok");
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
