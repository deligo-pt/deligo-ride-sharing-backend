/**
 * For suites that test administrator MFA or step-up. A local `.env` may switch both off, so this sets
 * them explicitly. Import it before anything under src/.
 */
process.env.ADMIN_MFA_ENABLED = 'true';
process.env.ADMIN_STEP_UP_ENFORCED = 'true';
