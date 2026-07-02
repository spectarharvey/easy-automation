import { NextRequest, NextResponse } from "next/server";
import { getWaEngineUrl } from "@/lib/wa-engine";

export async function GET(req: NextRequest) {
  const tenantId = req.nextUrl.searchParams.get("tenantId");

  if (!tenantId) {
    return NextResponse.json({ status: "UNLINKED", qr: null });
  }

  try {
    // Single engine now: Baileys.
    const ENGINE_URL = await getWaEngineUrl(tenantId);
    const res = await fetch(`${ENGINE_URL}/api/whatsapp/status/${tenantId}`, {
      cache: "no-store",
    });

    if (!res.ok) {
      return NextResponse.json({ status: "UNLINKED", qr: null });
    }

    const data = await res.json();

    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    });
  } catch {
    return NextResponse.json({ status: "UNLINKED", qr: null });
  }
}
