import { NextRequest, NextResponse } from "next/server";
import { requireWriteAccess } from "@/lib/auth-guard";

// Uploads a media file to Meta's resumable upload API and returns the handle.
// Done as a route handler (not a Server Action) because large/binary uploads
// through Server Actions hit body-size limits and the "failed to forward action
// response" proxy issue, which surfaced to the client as an undefined result.
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    await requireWriteAccess();

    const formData = await req.formData();
    const token = formData.get("token") as string | null;
    const file = formData.get("file") as File | null;

    if (!token || !file) {
      return NextResponse.json({ success: false, error: "Missing token or file." }, { status: 400 });
    }

    // 1. Resolve the App ID from the token
    const appRes = await fetch(`https://graph.facebook.com/v18.0/app?access_token=${token}`);
    const appData = await appRes.json();
    if (appData.error) {
      return NextResponse.json({ success: false, error: "Failed to get App ID: " + appData.error.message }, { status: 400 });
    }
    const appId = appData.id;

    // 2. Create a resumable upload session
    const sessionRes = await fetch(
      `https://graph.facebook.com/v18.0/${appId}/uploads?file_length=${file.size}&file_type=${encodeURIComponent(file.type)}&access_token=${token}`,
      { method: "POST" }
    );
    const sessionData = await sessionRes.json();
    if (sessionData.error) {
      return NextResponse.json({ success: false, error: "Failed to create upload session: " + sessionData.error.message }, { status: 400 });
    }
    const sessionId = sessionData.id;

    // 3. Upload the bytes
    const arrayBuffer = await file.arrayBuffer();
    const uploadRes = await fetch(`https://graph.facebook.com/v18.0/${sessionId}`, {
      method: "POST",
      headers: {
        Authorization: `OAuth ${token}`,
        file_offset: "0",
      },
      body: Buffer.from(arrayBuffer),
    });
    const uploadData = await uploadRes.json();
    if (uploadData.error) {
      return NextResponse.json({ success: false, error: "File upload failed: " + uploadData.error.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, handle: uploadData.h });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message || "Upload error" }, { status: 500 });
  }
}
