/**
 * For suites that test something other than step-up and call step-up gated admin routes without a
 * proof. Import it before anything under src/. Step-up itself is covered by `test-batch1-p0` and
 * `test-auth-pipeline`.
 */
process.env.ADMIN_STEP_UP_ENFORCED = 'false';
