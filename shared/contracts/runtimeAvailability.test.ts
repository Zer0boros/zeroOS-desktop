import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRuntimeAvailability, parseRuntimeAvailabilityV2 } from './runtimeAvailability.js';

const unknown = {
  selection: 'unknown', compatibility: 'unknown', fit: 'unknown', admission: 'unknown',
  residency: 'unknown', readiness: 'unknown', model: null,
};
const unset = {...unknown, selection: 'unset', readiness: 'waiting'};
const loaded = {
  selection: 'assigned', compatibility: 'supported', fit: 'fits', admission: 'admitted',
  residency: 'loaded', readiness: 'ready', model: 'fixture/chat',
};
function observed() {
  return {
    schemaVersion: 2, service: {lifecycle: 'ready', admission: 'open'}, chat: {...loaded},
    reasoning: 'available', coding: {...unknown}, research: {...unset}, vision: {...unknown},
    image: {...unknown}, tester: 'idle', codingSharesChat: null,
  };
}

test('availability 2 keeps readiness, fit, residency and independent roles distinct', () => {
  const view = observed();
  assert.deepEqual(parseRuntimeAvailabilityV2(view), view);
  const fittingColdCoding = {...loaded, model: 'fixture/coding', admission: 'unknown', residency: 'cold', readiness: 'waiting'};
  assert.deepEqual(parseRuntimeAvailabilityV2({...view, coding: fittingColdCoding}).coding, fittingColdCoding);
  assert.throws(() => parseRuntimeAvailability(view), /availability unavailable/);
});

test('availability 2 refuses malformed or leaking root, service and role fields', () => {
  const view = observed();
  for (const patch of [
    {schemaVersion: '2'}, {schemaVersion: 1}, {lifecycle: 'ready'}, {service: {lifecycle: 'ready', admission: 'open', path: '/private/model'}},
    {service: {lifecycle: ['ready'], admission: 'open'}}, {service: {lifecycle: 'ready', admission: true}},
    {chat: {...loaded, workerEpoch: 'hidden'}}, {chat: {...loaded, model: 'https://fixture.invalid/model'}},
    {chat: {...loaded, model: '/private/model'}}, {chat: {...loaded, fit: ['fits']}},
    {research: {...unset, admission: false}}, {image: []}, {vision: null},
    {reasoning: ['available']}, {tester: 'loaded'}, {codingSharesChat: 'true'},
  ]) assert.throws(() => parseRuntimeAvailabilityV2({...view, ...patch}), /availability unavailable/);
  const {research: _omitted, ...absent} = view;
  void _omitted;
  assert.throws(() => parseRuntimeAvailabilityV2(absent), /availability unavailable/);
});

test('availability 2 refuses readiness, thinking or sharing without their observed prerequisites', () => {
  const view = observed();
  for (const patch of [
    {chat: {...loaded, selection: 'held'}}, {chat: {...loaded, residency: 'cold'}},
    {coding: {...loaded, admission: 'unknown'}}, {research: {...loaded, compatibility: 'unsupported'}},
    {chat: unset}, {codingSharesChat: true},
    {service: {...view.service, lifecycle: 'off'}}, {service: {...view.service, admission: 'closed'}},
  ]) assert.throws(() => parseRuntimeAvailabilityV2({...view, ...patch}), /availability unavailable/);
  const sharing = {...view, coding: {...loaded}, codingSharesChat: true};
  assert.deepEqual(parseRuntimeAvailabilityV2(sharing), sharing);
  const off = {...view, service: {lifecycle: 'off', admission: 'closed'}, chat: unknown, reasoning: 'unknown'};
  assert.deepEqual(parseRuntimeAvailabilityV2(off), off);
});
