import { NextResponse } from "next/server";
import { fetchLens } from "@/services";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; kind: string }> },
): Promise<NextResponse> {
  const { id, kind } = await context.params;
  if (kind !== "diff" && kind !== "tree" && kind !== "file") {
    return NextResponse.json({ ok: false, refusal: "invalid_kind", detail: "Unknown lens kind." }, { status: 400 });
  }
  const url = new URL(request.url);
  const res = await fetchLens(id, kind, {
    path: url.searchParams.get("path") ?? undefined,
    base: url.searchParams.get("base") ?? undefined,
  });
  return NextResponse.json(
    res.ok
      ? { ok: true, value: res.value, readAtMs: res.readAtMs }
      : { ok: false, refusal: res.refusal, detail: res.detail },
    { status: res.status },
  );
}
