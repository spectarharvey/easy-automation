import { generateClientLogins } from "@/app/actions/generate-logins";
import { NextResponse } from "next/server";

export async function GET() {
  try {
    const result = await generateClientLogins();
    return NextResponse.json(result);
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}