import { OAuth2Client } from "google-auth-library";

const client = new OAuth2Client();

export async function verifyOperatorIdentity(authorization) {
  const token = typeof authorization === "string" && authorization.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : "";
  if (!token) {
    const error = new Error("Google operator ID token required.");
    error.status = 401;
    throw error;
  }

  // CI-only test authentication; never enabled in production.
  if (process.env.NODE_ENV === "test") {
    const testSecret = process.env.HIOP_CONTROL_SECRET || "";
    if (testSecret && token === testSecret) {
      return { email: "ci-operator@hoodintelligence.test", subject: "ci-test-subject", issuer: "ci-test", verified: true };
    }
  }

  const audience = process.env.HIOP_CONTROL_OIDC_AUDIENCE;
  const allowed = new Set(
    String(process.env.HIOP_CONTROL_ALLOWED_EMAILS || "")
      .split(",").map((value) => value.trim().toLowerCase()).filter(Boolean)
  );
  if (!audience || !allowed.size) {
    const error = new Error("Operator identity verification is not configured; control actions are disabled.");
    error.status = 503;
    throw error;
  }

  try {
    const ticket = await client.verifyIdToken({ idToken: token, audience });
    const payload = ticket.getPayload();
    const email = String(payload?.email || "").toLowerCase();
    if (
      payload?.email_verified !== true ||
      !payload?.sub ||
      !allowed.has(email)
    ) {
      const error = new Error("Google identity is not verified or is not on the operator allowlist.");
      error.status = 403;
      throw error;
    }
    return {
      email,
      subject: String(payload.sub),
      issuer: String(payload.iss || ""),
      audience: String(payload.aud || ""),
      verified: true
    };
  } catch (cause) {
    if (cause?.status) throw cause;
    const error = new Error("Google operator ID token verification failed.");
    error.status = 401;
    throw error;
  }
}
