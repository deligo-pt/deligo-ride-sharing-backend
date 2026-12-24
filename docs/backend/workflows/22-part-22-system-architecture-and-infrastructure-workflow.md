# Part 22 — System Architecture & Infrastructure Workflow

```mermaid
flowchart TD
  C[Client] --> P[Reverse proxy: TLS, limits, WebSocket]
  P --> A[API instance: request, correlation and trace id]
  A --> V{Signed in, allowed, valid?}
  V -->|No| V1[4xx with code and requestId]
  V -->|Yes| T[(PostgreSQL: change and outbox event in one transaction)]
  A --> R[(Redis: positions, limits, sockets, queues)]
  T --> O[Outbox relay in a worker]
  O --> S[Subscribers and streams]
  O --> K[Socket event to every instance]
  A --> X{Circuit of the provider closed?}
  S --> X
  X -->|Yes| X1[Call with a time limit]
  X -->|No| X2[Fail at once, use the fallback]

  J[Job] --> W{Done?}
  W -->|Yes| W1[Kept for a short time]
  W -->|Failed| W2{Attempts left?}
  W2 -->|Yes| J
  W2 -->|No, one-off| D[Dead letter and alert] -->|retry| J
  W2 -->|No, recurring| W3[Alert; the next run does the work]

  H[Health check] --> H1{PostgreSQL and Redis answer?}
  H1 -->|No, or stopping| H2[503, no traffic]
  H1 -->|Yes| A
  Q[SIGTERM] --> Q1[Not ready] --> Q2[Finish requests and jobs] --> Q3[Close connections, exit 0]
```

Every step writes structured logs with the same correlation id and counts into the metrics. PostgreSQL is
the only durable source; Redis can be emptied and fills again.

Details: [docs/backend/modules/Part-22](../modules/Part-22/README.md). Procedures:
[deployment](../runbooks/part-22-deployment.md),
[backup and recovery](../runbooks/part-22-backup-and-recovery.md),
[incidents](../runbooks/part-22-incident-response.md).
