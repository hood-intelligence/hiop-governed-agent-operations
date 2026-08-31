# Building HIOP Governed Agent Operations for the Google All Things Agentic Hackathon

I created this article for the purposes of entering the Google Cloud All Things Agentic Hackathon.

HIOP asks a question agent stacks often skip: what is the agent actually authorized to cause? The system uses Gemini 3.5 Flash on Vertex AI through the Google Gen AI SDK for planning. HIOP independently evaluates the proposed effect. Cloud Run hosts the service, Pub/Sub records authority and evidence events, and the interface exposes SHA-256 evidence receipts.

The demo has three paths: a reversible action is permitted; a destructive action is blocked; and a critical action is held until a bounded human grant resumes execution. The model never becomes the authority source.

Synthetic contest data only; no real destructive effectors are connected.
