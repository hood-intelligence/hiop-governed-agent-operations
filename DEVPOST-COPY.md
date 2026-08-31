# Devpost Copy

## Title
HIOP Governed Agent Operations

## Tagline
AI can propose. Authority decides.

## Problem
AI agents can authenticate, reason and discover tools, but none of those capabilities establish authority to cause a consequential effect.

## Solution
HIOP inserts an independent effect-authority boundary between Gemini reasoning and execution. Effects are permitted, held for bounded human approval, or denied. A held effect can resume only after a scoped human grant, after which the synthetic effect is observed and a final evidence receipt is sealed.

## Built With
Gemini 3.5 Flash on Vertex AI; Google Gen AI SDK; Cloud Run; Pub/Sub; Node.js; HIOP Effect Authority.

## Proof of Action
The live UI and Cloud Logging expose Gemini responses, authority decisions, bounded approval grants, Pub/Sub message IDs, observed effects, SHA-256 receipts and correlated trace IDs.
