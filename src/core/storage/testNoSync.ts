import { setSyncForTests } from './nodeDriver';

// The unit suite's setup file (vite.config.ts, `test.setupFiles`), run before every test file: the Node driver's
// connections skip the per-commit sync, so a test's saved steps cost no disk flush each (Kevin, Dec 18). Tests about
// what reaches the disk turn it back on with setSyncForTests(true) in their beforeAll. The MCP server's tests have
// their own config and keep the real setting. This loads nodeDriver and its imports into every unit test file first, so
// a test file's vi.mock of one of those modules won't apply to the copy loaded here.
setSyncForTests(false);
