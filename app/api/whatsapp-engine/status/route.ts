import { NextRequest, NextResponse } from "next/server";

const ENGINE_URL = process.env.BAILEYS_ENGINE_URL || "http://127.0.0.1:3001";

export async function GET(req: NextRequest) {
  const tenantId = req.nextUrl.searchParams.get("tenantId");

  if (!tenantId) {
    return NextResponse.json({ status: "UNLINKED", qr: null });
  }

  try {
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
