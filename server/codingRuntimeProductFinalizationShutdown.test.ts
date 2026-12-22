import { test } from 'node:test';
import { failedShutdown } from './codingRuntimeLifecycle.fixture.js';
test('real Supervisor refuses clean seal when migrated Coding finalization fails and recovery does not replay', t => failedShutdown(t, 'coding'));
