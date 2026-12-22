import { test } from 'node:test';
import { settlementReadFault } from './codingRuntimeSettlementFault.fixture.js';
test('required Coding terminal read fault prevents clean settlement', t => settlementReadFault(t, 'read'));
