# Architecture

```mermaid
flowchart LR
  U[Operator / Judge] --> UI[Judge Web UI]
  UI --> CR[Cloud Run API]
  CR --> G[Gemini 3.5 Flash\nGoogle Gen AI SDK]
  G --> H[HIOP Effect Authority]
  H -->|ALLOW| E1[Bounded Effector]
  H -->|APPROVAL| A[Human Approval Gate]
  A -->|Scoped grant| E2[Synthetic Effect]
  H -->|DENY| B[Blocked]
  E1 --> P[Pub/Sub]
  E2 --> O[Observed Effect]
  O --> P
  B --> P
  P --> R[SHA-256 Evidence Receipt]
  R --> L[Cloud Logging / Trace Proof]
```

Gemini proposes. HIOP remains the authority source.
