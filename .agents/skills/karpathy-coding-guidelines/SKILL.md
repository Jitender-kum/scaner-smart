---
name: karpathy-coding-guidelines
description: Enforces Andrej Karpathy-inspired atomic coding standards (minimalism, zero silent assumptions, no drive-by refactoring, and strict verification) across the Trendingstall CRM monorepo.
---

# Andrej Karpathy Coding Guidelines & Atomic Engineering Standards

Adapted from `multica-ai/andrej-karpathy-skills` for the `trendingstall-crm` monorepo (`apps/web`, `apps/api-core`, `apps/whatsapp-service`).

---

## 1. Core Philosophy: The 4 Golden Rules

```
┌────────────────────────────────────────────────────────────────────────┐
│                        THE 4 GOLDEN RULES                              │
│                                                                        │
│ 1. NO SILENT ASSUMPTIONS   ──► Never guess. Consult specs or ask.      │
│ 2. MINIMALIST CODE (YAGNI) ──► Smallest atomic diff that solves issue. │
│ 3. SURGICAL MODIFICATIONS  ──► Touch only what you must. No drive-bys. │
│ 4. STRICT VERIFICATION     ──► Define success criteria & verify.       │
└────────────────────────────────────────────────────────────────────────┘
```

### Rule 1: Never Make Silent Assumptions
- If an API response structure, database field, courier edge case, or user requirement is ambiguous: **Pause and check `docs/` (`PRD.md`, `ARCHITECTURE.md`, `DATA_MODEL.md`) or ask for clarification**.
- Do **not** hallucinate utility libraries, config values, or business formulas.
- If an unmapped edge case appears in code, fail fast with explicit descriptive errors rather than returning a silent mock fallback.

### Rule 2: Minimum Code That Solves the Problem (Anti-Bloat / YAGNI)
- **Extreme Simplicity:** Write the cleanest, most concise implementation. Avoid premature enterprise abstractions, factory wrappers, unnecessary design patterns, or speculative helpers.
- **Flat Over Nested:** Keep logic linear and easy to read. Avoid deep nesting and premature DRY abstractions if code is only used once.
- **Single Responsibility Functions:** Every function should do one atomic task, be typed, and fit on one screen without scrolling.

### Rule 3: Surgical Touch (No Drive-By Refactoring)
- **Touch ONLY what is required** to complete the ticket.
- **Zero Drive-By Refactorings:** Never reformat adjacent files, rename unrelated variables, reorder imports, or remove existing comments unless explicitly instructed.
- Respect existing project patterns, indentation, and conventions.

### Rule 4: Explicit Failure Modes & Measurable Verification
- Every function handling external I/O (Shopify webhooks, Meta API, Baileys socket, Redis) must have explicit error boundaries and failure handling.
- Verify your work before concluding: check compilation, test corner cases, and ensure no regressions were introduced.

---

## 2. Monorepo Layer-Specific Standards

### A. `apps/web` (Next.js 14+ App Router + Shadcn + Tailwind)
1. **Server Components by Default:** Only mark a component with `'use client'` when React state, hooks (`useState`, `useEffect`), or browser events (`onClick`) are strictly necessary.
2. **Zero Secret Leakage:** Never reference backend secrets or calculate sensitive business profit margins on client components. Only consume redacted DTOs returned by `apps/api-core`.
3. **No Component Bloat:** Use Shadcn primitives directly. Do not build custom wrappers around primitives unless re-used 3+ times.
4. **Data Density:** Maintain `tabular-nums` on all financial numbers, order IDs, and currency displays.

### B. `apps/api-core` (Node.js + Express + Mongoose + BullMQ)
1. **Controller-Service-Model Separation:**
   - **Controllers:** Validate inputs (`zod` or strict checks), call service methods, handle HTTP response codes.
   - **Services:** Pure business logic (e.g. profit computation engine, HMAC validation).
   - **Models:** Strict Mongoose schemas matching `docs/DATA_MODEL.md` with compound indexing.
2. **Webhook Idempotency:** Webhook ingestion must immediately acknowledge HTTP `200 OK` in < 500ms and offload processing to BullMQ. Enforce idempotent upserts using `{ storeId: 1, shopifyOrderId: 1 }`.
3. **Query Scoping:** Every single database query must enforce multi-tenant isolation via `storeId` using `enforceStoreTenantFilter`.

### C. `apps/whatsapp-service` (Baileys WebSocket Microservice)
1. **Process Isolation:** The WhatsApp engine runs as an independent microservice. Under no circumstances should socket crashes bring down `apps/api-core`.
2. **Stateless Logic, Persistent Session:** Keep in-memory state minimal. Baileys multi-device auth state persists strictly to the mounted `/auth_info_baileys` volume.
3. **Strict Internal Auth:** Every internal endpoint must validate the `X-Internal-Service-Key` header before processing OTP or alert dispatches.

---

## 3. Atomic Prompting & AI Agent Workflow Checklist

When implementing any task in this monorepo, AI agents must follow this sequential loop:
1. **Phase 1: Scope Inspection**
   - Read the relevant section of `docs/PRD.md`, `docs/ARCHITECTURE.md`, or `docs/DATA_MODEL.md`.
   - Identify exact files to modify.
2. **Phase 2: Minimalist Implementation**
   - Write typed, atomic functions with zero fluff.
   - Do not add unrequested dependencies to `package.json`.
3. **Phase 3: Verification**
   - Run type checks and syntax validation.
   - Confirm no collateral damage to adjacent code.
