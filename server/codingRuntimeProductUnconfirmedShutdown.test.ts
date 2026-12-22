import { test } from 'node:test';
import { failedShutdown } from './codingRuntimeLifecycle.fixture.js';
test('real Supervisor refuses clean seal for an unconfirmed migrated provider and recovery does not replay', t => failedShutdown(t, 'provider'));
