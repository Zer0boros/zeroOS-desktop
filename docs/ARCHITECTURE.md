# How zeroOS works

[zeroOS desktop](../README.md) · [Known issues](../KNOWN_ISSUES.md) · [Next release](ROADMAP.md)

The Mac controller starts and stops the local services. The browser and ZER0 communicate with the same Supervisor. Your Chat history can appear in both apps. Coding has its own history and project permissions.

```mermaid
flowchart LR
    Controller[zeroOS controller] --> S[Supervisor]
    Browser[Browser] --> S
    Z[ZER0 Coding] --> S
    S --> D[(Local workspace)]
    S --> P[Permissions]
    S --> M[Local model workers]
    P --> F[Approved project files]
```

## What changes when you change a model

The model library records your selections. Chat, Coding, Vision and Imagine have separate roles. Chat and Coding can use different defaults. Changing an engine leaves your project permissions and conversations in place.

The local MLX path handles text, with an optional oMLX route for Coding. Imagine uses mflux. The native installer also provides a separate multilingual E5 model for semantic search. Without its required files the search can fall back to keywords.

## Where to read the code

| Question | Starting point |
| --- | --- |
| How does zeroOS discover and approve models? | [Scanner](../server/modelLibraryScan.ts) and [model library](../server/modelLibrary.ts) |
| Which image weights can run? | [Profiles](../shared/media-model-profiles.json) and [worker](../server/mlxMediaModel.py) |
| Which older replies and sources count? | [Context](../server/context.ts) and [Recall](../server/conversationRecall.ts) |
| Does a Coding prompt need file access? | [Intent and task routing](../server/conversationCodingAdapter.ts) |
| How does installation choose its next step? | [Installer plan](../scripts/installer_plan.py) |

The separate experimental Agent Runtime remains dormant. See [security invariants](security/INVARIANTS.md) for permission boundaries.

## Repository layout

| Path | Purpose |
| --- | --- |
| `client/` | Client-side state, behavior and regression tests |
| `server/` | Supervisor/API services, authority boundaries and server tests |
| `src/` | React application UI |
| `shared/` | Shared contracts/types |
| `scripts/` | Launch, validation, backup, qualification and engineering tooling |
| `docs/` | User guides, security documentation and third-party notices |
| `public/` | Static UI assets |
