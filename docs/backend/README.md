# Backend Documentation

| Folder | Contents |
|---|---|
| [`modules/`](modules/) | Per-Part reference (schema, configuration, endpoints, workflows, errors, testing) for Parts 6–10 and 13–19 |
| [`workflows/`](workflows/00-master-backend-workflow.md) | Workflow per Part, with the master workflow as the entry point |
| [`tvde/`](tvde/) | TVDE specifications: roadmap, checklist, decision log, event catalogue and Parts 1–34 |
| [`runbooks/`](runbooks/) | [Driver registration deployment](runbooks/driver-registration-deployment.md) and [referral program rollout](runbooks/referral-program-rollout.md) |
| [`postman/`](postman/README.md) | Manual testing guide and local Newman report output. The collection itself is in [`postman/`](../../postman/) at the repository root |
| [`archive/`](archive/) | Historical audits, reports and replaced guides. Do not build from these |

`scripts/test-ride-alignment.ts` reads the event catalogue (`tvde/00C`) and `tvde/Part 26`, so update
the script if you rename or move them.

Frontend and mobile developers: see [`../frontend/`](../frontend/README.md).
