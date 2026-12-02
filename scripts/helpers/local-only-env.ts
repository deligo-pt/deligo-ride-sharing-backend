// Must be the first import of any script that writes data: it runs before src/ opens connections.
import 'dotenv/config';
import axios from 'axios';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const problems: string[] = [];
if (process.env.NODE_ENV !== 'development') problems.push('NODE_ENV must be "development"');

for (const name of ['DATABASE_URL', 'REDIS_URL']) {
  const value = process.env[name] ?? (name === 'REDIS_URL' ? 'redis://localhost:6379' : '');
  try {
    const url = new URL(value);
    const overrides = url.searchParams.getAll('host');
    if (!(overrides.length ? overrides : [url.hostname]).every((host) => LOCAL_HOSTS.has(host))) {
      problems.push(`${name} must point to localhost or 127.0.0.1`);
    }
  } catch {
    problems.push(`${name} is missing or not a valid URL`);
  }
}

if (problems.length > 0) {
  console.error(`⛔ Refusing to run: this script writes data.\n   ${problems.join('\n   ')}`);
  process.exit(1);
}

// Placeholder credentials: without them the SMS client only logs, and the check below that no
// provider call was made would pass even if the test-number guard were broken.
process.env.BULKGATE_APPLICATION_ID = 'local-test-placeholder';
process.env.BULKGATE_APPLICATION_TOKEN = 'local-test-placeholder';

// A developer's .env may hold real SMTP credentials. Blanking them (dotenv never overrides a
// variable that is already set) keeps every test off the real mail server: e-mail then takes the
// development fallback, which only logs. Tests that need a configured mailer set it themselves.
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';

// Keep the run offline and deterministic: routing falls back to straight-line distance,
// and any outgoing POST (the BulkGate SMS API) is counted and blocked.
export const network = { blockedPosts: 0 };

axios.get = async () => {
  throw new Error('routing providers are disabled in this test');
};

axios.post = async () => {
  network.blockedPosts += 1;
  throw new Error('outgoing POST requests are disabled in this test');
};
