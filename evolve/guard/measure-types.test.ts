// Task 0 of step 6: the shared measure shapes (measure-types.ts) and the first journey contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JOURNEYS_RESULT_MARK, MEASURE_BOUNDS, PERSONAS_RESULT_MARK, contractMarkers, parseContract, roundOrder } from './measure-types.ts';

const one = (j: Record<string, unknown>) => JSON.stringify({ version: 1, journeys: [{ name: 'overview', route: '/overview', ready: 'overview-ready', ...j }] });

test('parseContract refuses bad names, routes and sizes', () => {
  const ok = parseContract(one({}));
  assert.deepEqual(ok, { version: 1, journeys: [{ name: 'overview', route: '/overview', ready: 'overview-ready' }] });
  assert.throws(() => parseContract('not json'), /JSON/i);
  assert.throws(() => parseContract(JSON.stringify([])), /object/);
  assert.throws(() => parseContract(JSON.stringify({ version: 2, journeys: [] })), /version/);
  assert.throws(() => parseContract(JSON.stringify({ journeys: [] })), /version/);
  assert.throws(() => parseContract(JSON.stringify({ version: 1, journeys: 'x' })), /array/);
  assert.throws(() => parseContract(JSON.stringify({ version: 1, journeys: [] })), /1\.\.10/);
  const many = Array.from({ length: 11 }, (_, i) => ({ name: `j-${i}a`, route: '/x', ready: 'x-ready' }));
  assert.throws(() => parseContract(JSON.stringify({ version: 1, journeys: many })), /1\.\.10/);
  assert.equal(parseContract(JSON.stringify({ version: 1, journeys: many.slice(0, 10) })).journeys.length, 10);
  for (const name of ['', 'a', 'A-b', '1ab', 'a b', 'a_b', 'ab/c', 'x'.repeat(42), 7]) {
    assert.throws(() => parseContract(one({ name })), /name/, String(name));
  }
  assert.equal(parseContract(one({ name: 'x'.repeat(41) })).journeys.length, 1);
  assert.throws(() => parseContract(JSON.stringify({ version: 1, journeys: [
    { name: 'aa', route: '/a', ready: 'a-ready' }, { name: 'aa', route: '/b', ready: 'b-ready' }] })), /duplicate/);
  for (const route of ['overview', '', 'http://x/', 3, null]) assert.throws(() => parseContract(one({ route })), /route/, String(route));
  for (const ready of [undefined, '', 'Bad Marker', 5]) assert.throws(() => parseContract(one({ ready })), /ready/, String(ready));
  // a protected judge file must not navigate off-origin or smuggle whitespace/control characters into a URL
  for (const route of ['//evil.example/x', '/a//b', '/a b', '/a\tb', '/a\nb', '/a\u0000b', '/a\u007fb', '/a\u00a0b', ' /a', '/a ']) {
    assert.throws(() => parseContract(one({ route })), /route/, JSON.stringify(route));
  }
  assert.equal(parseContract(one({ route: '/operations?tab=agents&sub=directory' })).journeys[0].route, '/operations?tab=agents&sub=directory');
  assert.throws(() => parseContract(one({ extra: 1 })), /unknown key/);
  assert.throws(() => parseContract(JSON.stringify({ version: 1, journeys: [], extra: 1 })), /unknown key/);
  assert.throws(() => parseContract(JSON.stringify({ version: 1, journeys: [null] })), /object/);
  assert.throws(() => parseContract(one({ open: 'Bad Marker' })), /open/);
  assert.throws(() => parseContract(one({ then: 4 })), /then/);
  assert.throws(() => parseContract(one({ sent: '' })), /sent/);
  assert.throws(() => parseContract(one({ post: 'yes' })), /post/);
  assert.equal(parseContract(one({ post: true, sent: 'chat-sent', open: 'o-1', then: 't-1' })).journeys[0].post, true);
});

test('parseContract: inputs are 1..5 unique markers', () => {
  assert.deepEqual(parseContract(one({ inputs: ['in-name', 'in-pass', 'in-go'] })).journeys[0].inputs, ['in-name', 'in-pass', 'in-go']);
  assert.equal(parseContract(one({ inputs: ['aa', 'bb', 'cc', 'dd', 'ee'] })).journeys[0].inputs?.length, 5);
  assert.equal(parseContract(one({})).journeys[0].inputs, undefined);
  for (const inputs of [[], ['aa', 'bb', 'cc', 'dd', 'ee', 'ff'], 'in-name', { 0: 'aa' }, null, ['Bad Marker'], ['a'], [7], [null], ['aa', 'aa'], ['aa', ['bb']]]) {
    assert.throws(() => parseContract(one({ inputs })), /inputs/, JSON.stringify(inputs));
  }
});

test('contractMarkers is sorted and unique', () => {
  const c = parseContract(JSON.stringify({ version: 1, journeys: [
    { name: 'zed', route: '/z', ready: 'z-ready', open: 'shared', then: 'z-then' },
    { name: 'abe', route: '/a', ready: 'shared', post: true, sent: 'a-sent' }] }));
  assert.deepEqual(contractMarkers(c), ['a-sent', 'shared', 'z-ready', 'z-then']);
  const withInputs = parseContract(JSON.stringify({ version: 1, journeys: [{ name: 'si', route: '/o', ready: 'o-ready', inputs: ['si-name', 'si-pass', 'o-ready'] }] }));
  assert.deepEqual(contractMarkers(withInputs), ['o-ready', 'si-name', 'si-pass']);
});

test('roundOrder alternates (S6-R13)', () => {
  assert.deepEqual(roundOrder(3), [['base', 'cand'], ['cand', 'base'], ['base', 'cand']]);
  assert.deepEqual(roundOrder(), roundOrder(3));
  assert.deepEqual(roundOrder(1), [['base', 'cand']]);
  assert.deepEqual(roundOrder(4)[3], ['cand', 'base']);
  assert.deepEqual(roundOrder(0), []);
});

test('the installed contract parses', () => {
  const text = readFileSync(new URL('../outcomes/journey-contract.json', import.meta.url), 'utf8');
  const c = parseContract(text);
  assert.ok(c.journeys.length >= 1 && c.journeys.length <= 10);
  assert.equal(JOURNEYS_RESULT_MARK, 'AXION-JOURNEYS-RESULT ');
  assert.equal(PERSONAS_RESULT_MARK, 'AXION-PERSONAS-RESULT ');
  assert.equal(MEASURE_BOUNDS.endLineBytes, 131_072);
});
