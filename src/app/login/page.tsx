import { Suspense } from "react";
import { connection } from "next/server";
import { AuthForm } from "@/components/auth-form";
import { googleEnabled } from "@/lib/auth";

export default async function Page() {
  await connection(); // Google keys are read per request, not baked in at build
  return <Suspense><AuthForm mode="login" google={googleEnabled()} /></Suspense>;
}
