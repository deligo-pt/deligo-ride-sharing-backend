// The real worker process (`src/worker.ts`) behind the local-only guard, for tests that need to
// prove what a second process does. Start it as a child; it inherits the test's environment.
import './local-only-env';
import './signals-by-message';
import '../../src/worker';
