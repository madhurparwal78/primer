import { describe, it, expect, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { googleEnabled } from "@/lib/auth";

// Keys before the first getAuth(): the auth instance is built once per process.
process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "test-secret"; // gitleaks:allow (fake test value)
const { POST } = await import("@/app/api/auth/[...all]/route");

afterAll(async () => { await pool.end(); });

describe("Continue with Google", () => {
  it("is offered only when both keys are set", () => {
    expect(googleEnabled()).toBe(true);
  });

  it("starts the Google OAuth flow with this app's callback", async () => {
    const res = await POST(new Request("http://localhost:3000/api/auth/sign-in/social", {
      method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ provider: "google", callbackURL: "/" }),
    }));
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { url: string }).url);
    expect(url.hostname).toBe("accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe("test-client.apps.googleusercontent.com");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/auth/callback/google");
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(url.searchParams.get("scope")).toMatch(/email/);
  });
});
