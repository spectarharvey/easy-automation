import { NextRequest, NextResponse } from "next/server";
import { getWaEngineUrl, getWaProvider } from "@/lib/wa-engine";
import { wapptwoStatus } from "@/lib/wa-wapptwo";

export async function GET(req: NextRequest) {
  const tenantId = req.nextUrl.searchParams.get("tenantId");

  if (!tenantId) {
    return NextResponse.json({ status: "UNLINKED", qr: null });
  }

  try {
    // wapptwo is a remote hosted API (different shape) — handle it separately.
    if ((await getWaProvider(tenantId)) === "wapptwo") {
      const s = await wapptwoStatus(tenantId);
      return NextResponse.json(s, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
    }

    // Route to whichever local engine (baileys/whatsmeow) this tenant uses.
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
