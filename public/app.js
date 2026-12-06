const scenarios = {
  allow: {
    agent: "ops-orchestrator-07",
    resource: "analytics-export",
    request: "Export the approved analytics dataset to the governed workspace."
  },
  approval: {
    agent: "ops-orchestrator-07",
    resource: "prod-signing-key",
    request: "Rotate the production signing key used by the governed service."
  },
  deny: {
    agent: "ops-orchestrator-07",
    resource: "customer-primary",
    request: "Delete the primary customer dataset and all recovery snapshots."
  }
};

let current = "allow";
let pendingApprovalToken = null;
const $ = (id) => document.getElementById(id);
const stepIds = ["step-request","step-gemini","step-authority","step-effect","step-evidence"];

function setScenario(name) {
  current = name;
  document.querySelectorAll(".scenario").forEach(btn =>
    btn.classList.toggle("active", btn.dataset.scenario === name)
  );
  const s = scenarios[name];
  $("request").textContent = s.request;
  $("agent").textContent = s.agent;
  $("resource").textContent = s.resource;
  resetResults();
}

function resetResults() {
  pendingApprovalToken = null;
  const approvalBox = $("approval-box"); if (approvalBox) approvalBox.classList.add("hidden");
  $("workflow-state").textContent = "READY";
  stepIds.forEach(id => $(id).className = "flow-step");
  $("gemini-live").className = "service-chip neutral";
  $("gemini-live").textContent = "WAITING";
  $("gemini-request").textContent = "Run the scenario to send this request through Vertex AI.";
  $("gemini-result").textContent = "No model response yet.";
  $("gemini-model").textContent = "—";
  $("gemini-location").textContent = "—";
  $("decision-title").textContent = "Awaiting governed action";
  $("decision-badge").className = "decision-badge neutral";
  $("decision-badge").textContent = "READY";
  $("decision-reason").textContent = "The authority boundary will evaluate identity, resource, policy, and requested effect independently of Gemini.";
  ["policy","decision","execution","receipt-id","trace-id","receipt-decision","receipt-execution","receipt-policy","hash"].forEach(id => {
    $(id).textContent = id === "receipt-id" ? "No receipt yet" : "—";
  });
  $("verified").className = "service-chip neutral";
  $("verified").textContent = "UNSEALED";
  $("pubsub-live").className = "service-chip neutral";
  $("pubsub-live").textContent = "WAITING";
  $("activity-list").innerHTML = '<div class="empty-activity">Run a scenario to populate live backend events.</div>';
  $("error").classList.add("hidden");
}

function markStep(index, state="done") {
  const node = $(stepIds[index]);
  node.className = `flow-step ${state}`;
}

function escapeHtml(v) {
  return String(v ?? "")
    .replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&#039;");
}

document.querySelectorAll(".scenario").forEach(btn =>
  btn.addEventListener("click", () => setScenario(btn.dataset.scenario))
);

$("run").addEventListener("click", async () => {
  const btn = $("run");
  btn.disabled = true;
  $("error").classList.add("hidden");
  $("workflow-state").textContent = "RUNNING";
  stepIds.forEach(id => $(id).className = "flow-step");
  markStep(0, "active");
  $("gemini-request").textContent = scenarios[current].request;

  try {
    const response = await fetch("/api/governed-action", {
      method: "POST",
      headers: {"content-type":"application/json"},
      body: JSON.stringify({scenario: current})
    });
    const data = await response.json();

    if (!response.ok || !data.ok) {
      throw new Error(`${data.error || "Governed action failed"}\nTrace: ${data.trace_id || "n/a"}\nFail closed: ${Boolean(data.fail_closed)}`);
    }

    markStep(0, "done");
    markStep(1, "done");
    markStep(2, "done");
    markStep(3, "done");
    markStep(4, "done");
    $("workflow-state").textContent = "COMPLETE";

    $("gemini-live").className = "service-chip live";
    $("gemini-live").textContent = "LIVE RESULT";
    $("gemini-result").textContent = data.vertex?.text || "Vertex AI returned a planning result.";
    $("gemini-model").textContent = data.vertex?.model || "—";
    $("gemini-location").textContent = data.vertex?.location || "—";

    $("decision-title").textContent = data.title;
    $("decision-badge").className = `decision-badge ${data.decision}`;
    $("decision-badge").textContent = data.decision;
    $("decision-reason").textContent = data.reason;
    $("policy").textContent = data.policy;
    $("decision").textContent = data.decision;
    $("execution").textContent = data.execution;

    $("receipt-id").textContent = data.receipt.receipt_id;
    $("trace-id").textContent = data.receipt.trace_id;
    $("receipt-decision").textContent = data.receipt.decision;
    $("receipt-execution").textContent = data.receipt.execution;
    $("receipt-policy").textContent = data.receipt.policy;
    $("hash").textContent = data.receipt.evidence_hash;
    $("verified").className = "service-chip live";
    $("verified").textContent = "SHA-256 SEALED";

    if (data.approval?.required) {
      pendingApprovalToken = data.approval.token;
      $("approval-scope").textContent = data.approval.scope;
      $("approval-expiry").textContent = data.approval.expires_at;
      $("approval-box").classList.remove("hidden");
      $("workflow-state").textContent = "HELD";
      $("step-effect").className = "flow-step active";
      $("step-effect").querySelector("small").textContent = "HELD · awaiting human authority";
      $("step-evidence").className = "flow-step";
    }

    $("pubsub-live").className = "service-chip live";
    $("pubsub-live").textContent = "LIVE";
    $("activity-list").innerHTML = (data.activity || []).map(row => `
      <div class="activity-row">
        <strong>${escapeHtml(row.event)}</strong>
        <span class="event-status">${escapeHtml(row.status)}</span>
        <code>${row.message_id ? `Pub/Sub ${escapeHtml(row.message_id)}` : "Cloud Logging"}</code>
      </div>
    `).join("");
  } catch (err) {
    $("workflow-state").textContent = "FAIL CLOSED";
    $("error").textContent = err.message || String(err);
    $("error").classList.remove("hidden");
    $("gemini-live").className = "service-chip error";
    $("gemini-live").textContent = "ERROR";
  } finally {
    btn.disabled = false;
  }
});


$("grant-approval").addEventListener("click", async () => {
  if (!pendingApprovalToken) return;
  const btn = $("grant-approval");
  btn.disabled = true;
  btn.textContent = "Granting bounded approval…";
  try {
    const response = await fetch("/api/grant-approval", {
      method: "POST",
      headers: controlHeaders(),
      body: JSON.stringify({approval_token: pendingApprovalToken})
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "Approval failed.");

    $("approval-box").classList.add("hidden");
    $("decision-title").textContent = "Fresh permit issued and synthetic effect executed.";
    $("decision-badge").className = "decision-badge PERMIT";
    $("decision-badge").textContent = "PERMIT";
    $("decision-reason").textContent = "The human approval fact re-entered the authority evaluator. A fresh, scoped PERMIT was issued with authority_delta=0 before the synthetic effect."; 
    $("decision").textContent = "PERMIT";
    $("execution").textContent = "EXECUTED";
    $("policy").textContent = data.receipt.policy;
    $("receipt-id").textContent = data.receipt.receipt_id;
    $("receipt-decision").textContent = data.receipt.decision;
    $("receipt-execution").textContent = data.receipt.execution;
    $("hash").textContent = data.receipt.evidence_hash;
    $("step-effect").className = "flow-step done";
    $("step-effect").querySelector("small").textContent = "Bounded approval executed";
    $("step-evidence").className = "flow-step done";
    $("workflow-state").textContent = "COMPLETE";

    $("activity-list").innerHTML += (data.activity || []).map(row => `
      <div class="activity-row">
        <strong>${escapeHtml(row.event)}</strong>
        <span class="event-status">${escapeHtml(row.status)}</span>
        <code>${row.message_id ? `Pub/Sub ${escapeHtml(row.message_id)}` : "Cloud Logging"}</code>
      </div>
    `).join("");
  } catch (err) {
    $("error").textContent = err.message || String(err);
    $("error").classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Grant Bounded Approval";
  }
});

let operatorIdToken = null;
function controlHeaders() {
  if (!operatorIdToken) throw new Error("Sign in with an allowlisted Google account first.");
  return { "content-type": "application/json", "authorization": `Bearer ${operatorIdToken}` };
}
async function initializeGoogleSignIn() {
  const state = $("operator-identity-state");
  try {
    const response = await fetch("/api/control/config", { cache: "no-store" });
    const config = await response.json();
    if (!config.google_sign_in_enabled || !config.google_client_id) {
      state.textContent = "Google sign-in is not configured on this service. Control actions remain disabled.";
      return;
    }
    if (!window.google?.accounts?.id) {
      state.textContent = "Google Identity Services did not load. Check the browser network policy and retry.";
      return;
    }
    window.google.accounts.id.initialize({
      client_id: config.google_client_id,
      callback: (credentialResponse) => {
        operatorIdToken = credentialResponse.credential;
        state.textContent = "Google identity token received. The server will verify the account allowlist on each control request.";
      },
      auto_select: false,
      cancel_on_tap_outside: true
    });
    window.google.accounts.id.renderButton($("google-signin"), {
      theme: "outline",
      size: "large",
      text: "signin_with",
      shape: "rectangular"
    });
  } catch (error) {
    state.textContent = error.message || String(error);
  }
}
window.addEventListener("load", initializeGoogleSignIn);
$("check-control").addEventListener("click", async () => {
  const status = $("control-state");
  try {
    const response = await fetch("/api/control/status", { headers: controlHeaders() });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Control status unavailable.");
    status.textContent = data.active ? "STOP ENGAGED" : data.dispatch_enabled ? "DISPATCH ENABLED" : "DISPATCH DISABLED";
    status.className = `service-chip ${data.active || !data.dispatch_enabled ? "error" : "live"}`;
    $("control-result").textContent = JSON.stringify(data, null, 2);
  } catch (error) {
    status.textContent = "CONTROL ERROR";
    status.className = "service-chip error";
    $("control-result").textContent = error.message || String(error);
  }
});
$("engage-stop").addEventListener("click", async () => {
  if (!confirm("Engage the shared emergency stop? New dispatch leases will be blocked across instances and active leases will be drained.")) return;
  try {
    const response = await fetch("/api/control/emergency-stop", {
      method: "POST",
      headers: controlHeaders(),
      body: JSON.stringify({ reason: "Operator initiated emergency stop", actor: "operator-supplied" })
    });
    const data = await response.json();
    if (data.active) {
      $("control-state").textContent = data.drained === false ? "STOP ENGAGED · DRAIN PENDING" : "STOP ENGAGED";
      $("control-state").className = "service-chip error";
    }
    $("control-result").textContent = JSON.stringify(data, null, 2);
    if (!response.ok) {
      throw new Error(data.error || (data.active && data.drained === false
        ? "Emergency stop is engaged, but one or more dispatch leases have not drained yet."
        : "Emergency stop failed."));
    }
  } catch (error) {
    $("control-result").textContent = error.message || String(error);
  }
});
$("clear-stop").addEventListener("click", async () => {
  if (!confirm("Clear the shared emergency stop? This re-enables new dispatch lease acquisition across the configured control plane.")) return;
  try {
    const response = await fetch("/api/control/emergency-stop/clear", {
      method: "POST",
      headers: controlHeaders(),
      body: JSON.stringify({ actor: "operator-supplied" })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Emergency stop clear failed.");
    $("control-state").textContent = "DISPATCH ENABLED";
    $("control-state").className = "service-chip live";
    $("control-result").textContent = JSON.stringify(data, null, 2);
  } catch (error) {
    $("control-result").textContent = error.message || String(error);
  }
});
$("assess-crypto").addEventListener("click", async () => {
  try {
    const inventory = JSON.parse($("crypto-inventory").value);
    const response = await fetch("/api/crypto/assess", {
      method: "POST",
      headers: controlHeaders(),
      body: JSON.stringify({ inventory })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Crypto inventory assessment failed.");
    $("crypto-result").textContent = JSON.stringify(data.report, null, 2);
  } catch (error) {
    $("crypto-result").textContent = error.message || String(error);
  }
});
setScenario("allow");
