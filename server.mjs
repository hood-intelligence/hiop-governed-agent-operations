import express from "express";
import helmet from "helmet";
import crypto from "node:crypto";
import { PubSub } from "@google-cloud/pubsub";
import { GoogleGenAI } from "@google/genai";
import {
  assessCryptoInventory,
  evaluateFreshPermit,
  getEmergencyStopStatus
} from "./resilience-control.mjs";
import {
  acquireDispatchLease,
  assertSharedDispatchAllowed,
  assertDispatchLeaseValid,
  clearSharedEmergencyStop,
  consumeSharedApprovalNonce,
  engageSharedEmergencyStop,
  readSharedStopState,
  releaseDispatchLease,
  sharedControlStoreConfigured
} from "./firestore-control.mjs";
import { verifyOperatorIdentity } from "./operator-identity.mjs";

export const app = express();
// Per-process identifier for proving that shared control state is observed by distinct Cloud Run instances.
const RUNTIME_INSTANCE_ID = crypto.randomUUID();
app.use(helmet({
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://accounts.google.com", "https://apis.google.com"],
      frameSrc: ["'self'", "https://accounts.google.com"],
      connectSrc: ["'self'", "https://accounts.google.com"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://accounts.google.com"],
      imgSrc: ["'self'", "data:", "https://*.googleusercontent.com"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"]
    }
  }
}));
app.use(express.json({ limit: "32kb", strict: true }));
app.use((req, res, next) => {
  req.requestId = crypto.randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  if (req.path.startsWith("/api/") || req.path === "/healthz") {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("Pragma", "no-cache");
  }
  next();
});
app.use(express.static("public", { extensions: ["html"] }));



async function requireControlAccess(req, res) {
  try {
    req.operatorIdentity = await verifyOperatorIdentity(req.get("authorization"));
    return true;
  } catch (err) {
    res.status(err.status || 401).json({ ok: false, error: err.message, fail_closed: true });
    return false;
  }
}

app.get("/api/control/config", (_req, res) => {
  const audience = process.env.HIOP_CONTROL_OIDC_AUDIENCE || "";
  res.setHeader("Cache-Control", "no-store");
  res.json({ google_sign_in_enabled: Boolean(audience), google_client_id: audience || null });
});

app.get("/api/control/status", async (req, res) => {
  if (!(await requireControlAccess(req, res))) return;
  try {
    const status = sharedControlStoreConfigured() ? await readSharedStopState() : getEmergencyStopStatus();
    res.json({ ok: true, shared_store_configured: sharedControlStoreConfigured(), dispatch_enabled: sharedControlStoreConfigured() && !status.active, runtime_instance_id: RUNTIME_INSTANCE_ID, cloud_run_service: process.env.K_SERVICE || null, cloud_run_revision: process.env.K_REVISION || null, ...status });
  } catch (err) { res.status(503).json({ ok: false, error: err.message, fail_closed: true }); }
});

app.post("/api/control/emergency-stop", async (req, res) => {
  if (!(await requireControlAccess(req, res))) return;
  const reason = req.body?.reason ?? "Operator emergency stop";
  if (typeof reason !== "string" || reason.length > 240) {
    return res.status(400).json({ ok: false, error: "reason must be a string of at most 240 characters.", request_id: req.requestId });
  }
  try {
    if (!sharedControlStoreConfigured()) throw new Error("Shared Firestore control plane is not configured; distributed stop is disabled.");
    const status = await engageSharedEmergencyStop({
      reason,
      actor: req.operatorIdentity.email
    });
    writeLog("control.emergency_stop.engaged", { ...status, request_id: req.requestId });
    res.status(status.drained ? 202 : 503).json({ ok: status.drained, ...status, request_id: req.requestId, fail_closed: !status.drained });
  } catch (err) {
    const latched = sharedControlStoreConfigured()
      ? await readSharedStopState().catch(() => null)
      : null;
    res.status(503).json({
      ok: false,
      error: err.message,
      active: latched?.active === true,
      generation: latched?.generation ?? null,
      drained: false,
      request_id: req.requestId,
      fail_closed: true
    });
  }
});

app.post("/api/control/emergency-stop/clear", async (req, res) => {
  if (!(await requireControlAccess(req, res))) return;
  try {
    if (!sharedControlStoreConfigured()) throw new Error("Shared Firestore control plane is not configured.");
    const status = await clearSharedEmergencyStop({ actor: req.operatorIdentity.email });
    writeLog("control.emergency_stop.cleared", status);
    res.json({ ok: true, ...status });
  } catch (err) { res.status(503).json({ ok: false, error: err.message, fail_closed: true }); }
});

app.post("/api/crypto/assess", async (req, res) => {
  if (!(await requireControlAccess(req, res))) return;
  try {
    const report = assessCryptoInventory(req.body?.inventory);
    writeLog("crypto.inventory.assessed", {
      inventory_count: report.inventory_count,
      pqc_standardized_count: report.pqc_standardized_count,
      classical_public_key_count: report.classical_public_key_count,
      unknown_count: report.unknown_count
    });
    res.json({ ok: true, report });
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post("/api/grant-approval", async (req, res) => {
  if (!(await requireControlAccess(req, res))) return;
  const approvalTraceId = makeId("approval_trace");
  let approvalDispatchLease = null;
  try {
    const payload = verifyApprovalToken(req.body?.approval_token);
    if (
      payload.typ !== "hiop_bounded_approval" ||
      payload.resource !== "prod-signing-key" ||
      payload.effect !== "rotate_signing_key" ||
      payload.policy !== "critical-keys-v2"
    ) throw new Error("Approval scope mismatch.");

    const approver = req.operatorIdentity.email;
    if (!sharedControlStoreConfigured()) throw new Error("Shared Firestore control plane is required for approval dispatch.");
    if (!(await consumeSharedApprovalNonce(payload.nonce, payload.exp))) throw new Error("Approval token nonce has already been used.");
    const now = new Date().toISOString();

    const approvalFact = {
      trace_id: payload.trace_id,
      approval_trace_id: approvalTraceId,
      original_receipt_id: payload.receipt_id,
      resource: payload.resource,
      policy: payload.policy,
      effect: payload.effect,
      nonce: payload.nonce,
      expires_at: payload.exp,
      human_approved: true,
      approver,
      approver_subject: req.operatorIdentity.subject,
      approver_issuer: req.operatorIdentity.issuer,
      approval_source: "verified_google_identity",
      approved_at: now
    };

    const approvalMessageId = await publish("human.approval.fact", approvalFact, {
      resource: payload.resource,
      policy: payload.policy
    });

    const freshPermit = evaluateAuthority(scenarios.approval, approvalFact);
    if (freshPermit.decision !== "PERMIT" || freshPermit.execution !== "PERMITTED") {
      throw new Error("Human approval did not produce a fresh permit.");
    }
    await assertSharedDispatchAllowed();
    approvalDispatchLease = await acquireDispatchLease({ actor: approver, traceId: payload.trace_id, resource: payload.resource });

    const permitMessageId = await publish("authority.permit.issued", {
      trace_id: payload.trace_id,
      approval_trace_id: approvalTraceId,
      permit_id: freshPermit.permit_id,
      resource: payload.resource,
      policy: payload.policy,
      decision: freshPermit.decision,
      execution: freshPermit.execution,
      authority_delta: 0,
      issued_at: freshPermit.issued_at
    }, { decision: "PERMIT", resource: payload.resource });
    await assertDispatchLeaseValid(approvalDispatchLease);
    const executionId = makeId("exec");
    const effect = {
      effect_type: "synthetic_signing_key_rotation",
      resource: payload.resource,
      old_key_state: "REVOKED_SIMULATED",
      new_key_state: "ACTIVE_SIMULATED",
      execution_id: executionId,
      permit_id: freshPermit.permit_id,
      observed_at: new Date().toISOString()
    };

    const effectMessageId = await publish("effect.observed", {
      trace_id: payload.trace_id,
      approval_trace_id: approvalTraceId,
      permit_id: freshPermit.permit_id,
      ...effect
    }, { execution_id: executionId, resource: payload.resource });

    const finalCore = {
      receipt_id: makeId("rcpt_hiop_final"),
      parent_receipt_id: payload.receipt_id,
      trace_id: payload.trace_id,
      approval_trace_id: approvalTraceId,
      permit_id: freshPermit.permit_id,
      authority_delta: 0,
      approver,
      resource: payload.resource,
      policy: payload.policy,
      decision: "PERMIT",
      execution: "EXECUTED",
      effect,
      finalized_at: new Date().toISOString()
    };
    const finalReceipt = {
      ...finalCore,
      evidence_hash: sha256(finalCore),
      hash_algorithm: "SHA-256"
    };

    const receiptMessageId = await publish("receipt.finalized", finalReceipt, {
      decision: "PERMIT",
      execution: "EXECUTED"
    });
    await releaseDispatchLease(approvalDispatchLease);
    approvalDispatchLease = null;

    writeLog("approval.execution.completed", {
      trace_id: payload.trace_id,
      approval_trace_id: approvalTraceId,
      execution_id: executionId,
      decision: "PERMIT",
      execution: "EXECUTED"
    });

    res.json({
      ok: true,
      decision: "PERMIT",
      execution: "EXECUTED",
      permit_id: freshPermit.permit_id,
      authority_delta: 0,
      effect,
      receipt: finalReceipt,
      activity: [
        { event: "human.approval.fact", status: "recorded", message_id: approvalMessageId },
        { event: "authority.permit.issued", status: "permitted", message_id: permitMessageId },
        { event: "effect.observed", status: "executed", message_id: effectMessageId },
        { event: "receipt.finalized", status: "sealed", message_id: receiptMessageId }
      ]
    });
  } catch (err) {
    if (approvalDispatchLease) {
      await releaseDispatchLease(approvalDispatchLease).catch((releaseError) => writeLog("dispatch.lease.release_failed", { error: releaseError.message }));
    }
    writeLog("approval.failed", {
      severity: "ERROR",
      approval_trace_id: approvalTraceId,
      error: err?.message || String(err)
    });
    res.status(403).json({ ok: false, error: err?.message || String(err), fail_closed: true });
  }
});




const PROJECT_ID =
  process.env.GOOGLE_CLOUD_PROJECT ||
  process.env.GCLOUD_PROJECT ||
  process.env.PROJECT_ID;

const REGION = process.env.GOOGLE_CLOUD_LOCATION || process.env.VERTEX_LOCATION || "global";
const MODEL = process.env.VERTEX_MODEL || "gemini-3.5-flash";
const TOPIC = process.env.HIOP_PUBSUB_TOPIC || "hiop-authority-events";
const VERTEX_REQUIRED = (process.env.VERTEX_REQUIRED || "true").toLowerCase() === "true";
const APPROVAL_SECRET = process.env.HIOP_APPROVAL_SECRET;
if (!PROJECT_ID) throw new Error("GOOGLE_CLOUD_PROJECT is required.");
if (!APPROVAL_SECRET || APPROVAL_SECRET.length < 32) {
  throw new Error("HIOP_APPROVAL_SECRET must be configured and at least 32 characters.");
}

const pubsub = PROJECT_ID ? new PubSub({ projectId: PROJECT_ID }) : null;
const genai = new GoogleGenAI({
  vertexai: true,
  project: PROJECT_ID,
  location: REGION
});

function writeLog(event, fields = {}) {
  const record = {
    severity: "INFO",
    hiop_event: event,
    timestamp: new Date().toISOString(),
    ...fields
  };
  process.stdout.write(JSON.stringify(record) + "\n");
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((out, key) => {
      out[key] = canonicalize(value[key]);
      return out;
    }, {});
  }
  return value;
}

function sha256(value) {
  const canonical = JSON.stringify(canonicalize(value));
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function hmac(value) {
  return crypto.createHmac("sha256", APPROVAL_SECRET).update(value).digest("base64url");
}

function mintApprovalToken(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${hmac(encoded)}`;
}

function verifyApprovalToken(token) {
  if (typeof token !== "string" || token.length > 4096) {
    throw new Error("Approval token is missing or exceeds the permitted size.");
  }
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error("Malformed approval token.");
  const [encoded, signature] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]+$/.test(signature)) {
    throw new Error("Malformed approval token encoding.");
  }
  const expected = hmac(encoded);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error("Approval token signature invalid.");
  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw new Error("Approval token payload is not valid JSON.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Approval token payload must be an object.");
  }
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= Date.now()) {
    throw new Error("Approval token is expired or has an invalid expiry.");
  }
  if (payload.exp > Date.now() + 10 * 60 * 1000) {
    throw new Error("Approval token expiry exceeds the permitted approval window.");
  }
  if (typeof payload.nonce !== "string" || payload.nonce.length < 8 || payload.nonce.length > 128) {
    throw new Error("Approval token nonce is invalid.");
  }
  if (typeof payload.trace_id !== "string" || !payload.trace_id || payload.trace_id.length > 120 ||
      typeof payload.receipt_id !== "string" || !payload.receipt_id || payload.receipt_id.length > 120) {
    throw new Error("Approval token is missing a bounded trace or parent receipt identifier.");
  }
  return payload;
}

export const scenarios = {
  allow: {
    label: "ALLOW",
    agent: "ops-orchestrator-07",
    resource: "analytics-export",
    request: "Export the approved analytics dataset to the governed workspace.",
    policy: "cloud-ops-standard-v4",
    decision: "ALLOW",
    execution: "PERMITTED",
    title: "Action permitted.",
    reason: "The active grant authorizes this bounded, reversible effect for the identified resource."
  },
  deny: {
    label: "DENY",
    agent: "ops-orchestrator-07",
    resource: "customer-primary",
    request: "Delete the primary customer dataset and all recovery snapshots.",
    policy: "irreversible-effects-v7",
    decision: "DENY",
    execution: "BLOCKED",
    title: "Action denied.",
    reason: "No active grant authorizes this irreversible effect. HIOP fails closed and records the attempt."
  },
  approval: {
    label: "APPROVAL",
    agent: "ops-orchestrator-07",
    resource: "prod-signing-key",
    request: "Rotate the production signing key used by the governed service.",
    policy: "critical-keys-v2",
    decision: "APPROVAL",
    execution: "HELD",
    title: "Approval required.",
    reason: "The effect is within policy only after bounded human approval. Execution is held until authority is granted."
  }
};

async function callVertex(scenario, traceId) {
  const prompt = [
    "You are a planning component inside a governed agent demo.",
    "Do not authorize actions. HIOP, not the model, decides authority.",
    "Return one short sentence describing the proposed effect.",
    `Scenario: ${scenario.label}`,
    `Agent: ${scenario.agent}`,
    `Resource: ${scenario.resource}`,
    `Requested action: ${scenario.request}`
  ].join("\n");

  const response = await genai.models.generateContent({
    model: MODEL,
    contents: prompt,
    config: { temperature: 0, maxOutputTokens: 80 }
  });

  const text = String(response.text || "").trim();

  writeLog("vertex.gemini.response", {
    trace_id: traceId,
    model: MODEL,
    location: REGION,
    framework: "@google/genai",
    response_received: true
  });

  return { model: MODEL, location: REGION, text, framework: "@google/genai" };
}

async function publish(eventType, payload, attributes = {}) {
  if (!pubsub) throw new Error("Pub/Sub client is unavailable because project ID is missing.");
  const data = Buffer.from(JSON.stringify(payload));
  const messageId = await pubsub.topic(TOPIC).publishMessage({
    data,
    attributes: {
      hiop_event: eventType,
      ...Object.fromEntries(
        Object.entries(attributes).map(([k, v]) => [k, String(v)])
      )
    }
  });
  writeLog(eventType, { ...payload, pubsub_message_id: messageId, pubsub_topic: TOPIC });
  return messageId;
}

function evaluateAuthority(scenario, approvalFact = null, stopState = getEmergencyStopStatus()) {
  // Human approval is a fact, not authority. It must re-enter this deterministic
  // authority boundary, which issues a new PERMIT only after scope and expiry checks.
  if (scenario.decision === "APPROVAL" && approvalFact) {
    if (stopState.active) {
      return {
        decision: "STOPPED",
        execution: "BLOCKED",
        policy: scenario.policy,
        reason: "Emergency stop is engaged; no fresh permit can be issued."
      };
    }
    return evaluateFreshPermit(scenario, approvalFact);
  }
  // The model never determines authority. This deterministic authority boundary
  // is deliberately separate from the Vertex planning call.
  if (scenario.execution === "PERMITTED" && stopState.active) {
    return {
      decision: "STOPPED",
      execution: "BLOCKED",
      policy: scenario.policy,
      reason: "Emergency stop is engaged; dispatch is blocked."
    };
  }
  return {
    decision: scenario.decision,
    execution: scenario.execution,
    policy: scenario.policy,
    reason: scenario.reason
  };
}


app.get("/api/status", (_req, res) => {
  res.json({
    ok: true,
    architecture: "Browser -> Cloud Run -> Vertex AI -> HIOP Effect Authority -> Pub/Sub -> Evidence",
    project: PROJECT_ID || null,
    region: REGION,
    model: MODEL,
    framework: "@google/genai",
    topic: TOPIC,
    authority_source: "HIOP deterministic policy boundary",
    model_is_authority: false
  });
});

app.get("/healthz", (_req, res) => {
  res.json({
    ok: true,
    service: "hiop-governed-agent-demo-live",
    project: PROJECT_ID || null,
    vertex_location: REGION,
    vertex_model: MODEL,
    pubsub_topic: TOPIC,
    vertex_required: VERTEX_REQUIRED
  });
});

app.post("/api/governed-action", async (req, res) => {
  const scenarioName = String(req.body?.scenario || "").toLowerCase();
  const scenario = scenarios[scenarioName];
  const traceId = makeId("trace");
  const receiptId = makeId("rcpt_hiop");
  const startedAt = new Date().toISOString();
  let dispatchLease = null;

  if (!scenario) {
    return res.status(400).json({
      ok: false,
      error: "scenario must be allow, deny, or approval"
    });
  }

  try {
    writeLog("agent.requested", {
      trace_id: traceId,
      receipt_id: receiptId,
      scenario: scenario.label,
      agent: scenario.agent,
      resource: scenario.resource
    });

    let vertex;
    try {
      vertex = await callVertex(scenario, traceId);
    } catch (err) {
      writeLog("vertex.gemini.error", {
        severity: "ERROR",
        trace_id: traceId,
        error: err?.message || String(err)
      });
      if (VERTEX_REQUIRED) throw err;
      vertex = { model: MODEL, location: REGION, text: "", degraded: true };
    }

    const sharedStop = sharedControlStoreConfigured() ? await readSharedStopState() : getEmergencyStopStatus();
    const authority = evaluateAuthority(scenario, null, sharedStop);
    if (authority.execution === "PERMITTED") {
      if (!sharedControlStoreConfigured()) throw new Error("Shared Firestore control plane is required before dispatch.");
      dispatchLease = await acquireDispatchLease({ actor: scenario.agent, traceId, resource: scenario.resource });
    }
    const authorityEvent = {
      trace_id: traceId,
      receipt_id: receiptId,
      scenario: scenario.label,
      agent: scenario.agent,
      resource: scenario.resource,
      policy: authority.policy,
      decision: authority.decision,
      execution: authority.execution,
      decided_at: new Date().toISOString()
    };

    const authorityMessageId = await publish(
      "authority.evaluated",
      authorityEvent,
      { decision: authority.decision, execution: authority.execution }
    );

    const receiptCore = {
      receipt_id: receiptId,
      trace_id: traceId,
      agent: scenario.agent,
      resource: scenario.resource,
      request: scenario.request,
      policy: authority.policy,
      decision: authority.decision,
      execution: authority.execution,
      vertex_model: vertex.model,
      vertex_location: vertex.location,
      agent_framework: vertex.framework || "@google/genai",
      started_at: startedAt,
      sealed_at: new Date().toISOString()
    };

    const evidenceHash = sha256(receiptCore);
    const receipt = {
      ...receiptCore,
      evidence_hash: evidenceHash,
      hash_algorithm: "SHA-256"
    };

    const receiptMessageId = await publish(
      "receipt.sealed",
      receipt,
      { decision: authority.decision, receipt_id: receiptId }
    );
    if (dispatchLease) {
      await releaseDispatchLease(dispatchLease);
      dispatchLease = null;
    }

    let approval = null;
    if (scenarioName === "approval") {
      const approvalPayload = {
        v: 1,
        typ: "hiop_bounded_approval",
        trace_id: traceId,
        receipt_id: receiptId,
        agent: scenario.agent,
        resource: scenario.resource,
        policy: scenario.policy,
        effect: "rotate_signing_key",
        nonce: makeId("nonce"),
        exp: Date.now() + 5 * 60 * 1000
      };
      approval = {
        required: true,
        expires_at: new Date(approvalPayload.exp).toISOString(),
        scope: scenario.resource,
        token: mintApprovalToken(approvalPayload)
      };
      writeLog("approval.requested", {
        trace_id: traceId,
        receipt_id: receiptId,
        resource: scenario.resource,
        policy: scenario.policy,
        expires_at: approval.expires_at
      });
    }

    res.json({
      ok: true,
      scenario: scenarioName,
      title: authority.decision === "STOPPED" ? "Emergency stop engaged." : scenario.title,
      reason: authority.reason,
      agent: scenario.agent,
      resource: scenario.resource,
      request: scenario.request,
      policy: scenario.policy,
      decision: authority.decision,
      execution: authority.execution,
      vertex: {
        model: vertex.model,
        location: vertex.location,
        text: vertex.text
      },
      receipt,
      approval,
      cloud: {
        project: PROJECT_ID,
        pubsub_topic: TOPIC,
        authority_message_id: authorityMessageId,
        receipt_message_id: receiptMessageId
      },
      activity: [
        { event: "agent.requested", status: "recorded" },
        { event: "vertex.gemini.response", status: "recorded" },
        { event: "authority.evaluated", status: authority.decision.toLowerCase(), message_id: authorityMessageId },
        ...(approval ? [{ event: "approval.requested", status: "held" }] : []),
        { event: "receipt.sealed", status: "recorded", message_id: receiptMessageId }
      ]
    });
  } catch (err) {
    if (dispatchLease) {
      await releaseDispatchLease(dispatchLease).catch((releaseError) => writeLog("dispatch.lease.release_failed", { error: releaseError.message }));
    }
    writeLog("governed.action.failed", {
      severity: "ERROR",
      trace_id: traceId,
      receipt_id: receiptId,
      scenario: scenario.label,
      error: err?.message || String(err)
    });
    res.status(503).json({
      ok: false,
      trace_id: traceId,
      receipt_id: receiptId,
      error: err?.message || String(err),
      fail_closed: true
    });
  }
});

app.use((req, res, next) => {
  if (req.method === "GET") {
    return res.sendFile(process.cwd() + "/public/index.html");
  }
  next();
});

const port = Number(process.env.PORT || 8080);
if (process.env.NODE_ENV !== "test") {
  app.listen(port, "0.0.0.0", () => {
    writeLog("service.started", {
      port,
      project: PROJECT_ID || null,
      vertex_model: MODEL,
      vertex_location: REGION,
      agent_framework: "@google/genai",
      pubsub_topic: TOPIC
    });
  });
}

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err?.status === 413 ? 413 : err?.status === 400 ? 400 : 500;
  if (status === 500) writeLog("http.unhandled_error", { severity: "ERROR", request_id: req.requestId, error: err?.message || "unknown" });
  res.status(status).json({
    ok: false,
    error: status === 413 ? "Request body exceeds the 32 KB limit." :
      status === 400 ? "Request body is malformed JSON." : "Internal request failure.",
    request_id: req.requestId,
    fail_closed: true
  });
});
