import { Suspense } from "react";
import { connection } from "next/server";
import { AuthForm } from "@/components/auth-form";
import { config } from "@/lib/config";
import { googleEnabled } from "@/lib/auth";

export default async function Page() {
  await connection(); // INVITE_CODE is read per request, not baked in at build
  return <Suspense><AuthForm mode="signup" invite={!!config.INVITE_CODE} google={googleEnabled()} /></Suspense>;
}
