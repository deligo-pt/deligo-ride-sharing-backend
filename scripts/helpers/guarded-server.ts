// The real API process (`src/server.ts`) behind the local-only guard. Start it as a child; it
// inherits the environment of the test.
import './local-only-env';
import './signals-by-message';
import '../../src/server';
