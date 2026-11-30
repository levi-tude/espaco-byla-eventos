import { NextResponse } from "next/server";

import { handleResendWebhook } from "@/lib/email/resend-webhook";

export async function POST(request: Request) {
  const result = await handleResendWebhook(request);
  return NextResponse.json(result.body, { status: result.status });
}
