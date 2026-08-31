# HIOP Governed Agent Operations — Contest Final RC4

Mandatory contest stack:
- Gemini 3.5 Flash on Vertex AI
- Google Gen AI SDK (`@google/genai`)
- Cloud Run
- Pub/Sub

Winning path:
`APPROVAL → HELD → Grant Bounded Approval → synthetic effect observed → final receipt sealed`

Safety:
Synthetic contest data only. No HoodCar production systems, customer data, real signing keys, payments, or destructive effectors are connected.

RC4 deploys as `hiop-governed-agent-demo-rc4` so the accepted RC3 service remains untouched until RC4 passes live acceptance.

## Reproducible Testing Instructions

1. Open the hosted HIOP Governed Agent Operations application.
2. Run the **Allow** scenario and confirm the action is permitted and an evidence receipt is produced.
3. Run the **Approval** scenario and confirm the action is held for bounded human approval.
4. Grant the bounded approval and confirm the synthetic effect is observed and the final receipt is sealed.
5. Run the **Deny** scenario and confirm the unauthorized action is blocked.
6. Confirm the interface shows the Gemini/Vertex AI result, HIOP authority decision, execution state, evidence receipt, and Pub/Sub activity.

Bonus materials included:
- Public build article draft
- Social post draft with `#AllThingsAgenticHackathon`
- Four-minute judge video script
- Architecture diagram
- Devpost copy

Do not claim an additional-model bonus unless a second Google AI model is actually integrated and visibly exercised.
