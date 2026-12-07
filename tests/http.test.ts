import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Accounts } from '../src/transport/auth.js';
import { careServer } from '../src/transport/http.js';
import { base, date, desk, director, guardian, setup } from './support.js';

function listen(server: ReturnType<typeof createServer>): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address() as AddressInfo));
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

test('HTTP 入口提供权限、重试和媒体限制，调用者无法伪造时间或监护身份', async (t) => {
  const h = setup();
  h.family('alpha');
  h.family('bravo');
  h.slot('ice', { capacity: 1, protectedSeats: 0 });
  const token = 'a'.repeat(32);
  const deskToken = 'b'.repeat(32);
  const adminToken = 'c'.repeat(32);
  let minute = base + 110;
  const errors: string[] = [];
  const server = careServer({
    service: h.service,
    accounts: new Accounts([
      { token, principal: guardian('alpha') },
      { token: deskToken, principal: desk },
      { token: adminToken, principal: director }
    ]),
    clock: () => minute,
    log: (message) => errors.push(message)
  });
  t.after(async () => {
    await close(server);
    h.store.close();
  });
  const { port } = await listen(server);
  const url = 'http://127.0.0.1:' + port;
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const make = (path: string, init?: RequestInit) => fetch(url + path, init);

  const health = await make('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const failed = await make('/v1/families/alpha/profile');
  assert.equal(failed.status, 401);
  assert.equal(failed.headers.get('www-authenticate'), 'Bearer');
  const hidden = await make('/v1/families/bravo/statement', { headers });
  assert.equal(hidden.status, 403);
  assert.equal(hidden.headers.get('cache-control'), 'no-store');
  const payload = { id: 'http-request', kind: 'request-booking',
    data: { bookingId: 'http-booking', sessionId: 'ice', childId: 'child-alpha' } };
  const submit = (body: unknown, type = 'application/json') => make('/v1/commands', {
    headers: { ...headers, 'Content-Type': type },
    method: 'POST', body: JSON.stringify(body)
  });
  const fakeActor = await submit({ ...payload, actor: director, minute: base });
  assert.equal(fakeActor.status, 400);
  assert.equal((await fakeActor.json()).error, 'unknown_field');
  assert.equal((await submit(payload, 'text/plain')).status, 415);
  const malformed = await make('/v1/commands', { headers, method: 'POST', body: '{"broken":' });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, 'invalid_json');
  const oversize = await submit({ ...payload, misc: 'x'.repeat(65_536) });
  assert.equal(oversize.status, 413);
  const streamedOversize = await new Promise<number>((resolve, reject) => {
    const connection = request(url + '/v1/commands', { method: 'POST', headers }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode ?? 0));
    });
    connection.on('error', reject);
    connection.write('x'.repeat(40_000));
    connection.end('x'.repeat(40_000));
  });
  assert.equal(streamedOversize, 413);
  assert.equal(Object.keys(h.store.snapshot().bookings).length, 0);

  const accepted = await submit(payload);
  assert.equal(accepted.status, 200);
  const receipt = await accepted.json();
  assert.equal(receipt.actor, 'guard-alpha');
  assert.equal(receipt.result.status, 'reserved');
  minute += 1;
  const replay = await submit(payload);
  assert.deepEqual(await replay.json(), receipt);
  const audit = await make('/v1/journal?kind=request-booking&limit=1',
    { headers: { Authorization: 'Bearer ' + adminToken } });
  assert.deepEqual(await audit.json(), { entries: [receipt], next: null });
  const wrongMethod = await make('/v1/commands', { headers });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  const duplicate = await make('/v1/districts/north/calendar?from=' + date + '&from=' + date + '&to=' + date, { headers });
  assert.equal(duplicate.status, 400);
  const board = await make('/v1/districts/north/dispatch?from=' + date + '&to=' + date,
    { headers: { Authorization: 'Bearer ' + deskToken } });
  assert.equal(board.status, 200);
  assert.equal((await board.json()).district, 'north');
  const reconcile = await make('/v1/reconciliation',
    { headers: { Authorization: 'Bearer ' + adminToken } });
  assert.equal((await reconcile.json()).consistent, true);
  assert.deepEqual(errors, []);
});

test('账号配置拒绝短令牌、重复令牌与错误角色范围', () => {
  assert.throws(() => new Accounts([{ token: 'abc', principal: director }]), { code: 'account_token' });
  const token = 'q'.repeat(32);
  assert.throws(() => new Accounts([{ token, principal: director }, { token, principal: desk }]),
    { code: 'duplicate_token' });
  assert.throws(() => new Accounts([{ token, principal: { ...director, scope: 'north' } }]),
    { code: 'invalid_scope' });
  const accounts = new Accounts([{ token, principal: desk }]);
  assert.deepEqual(accounts.authenticate('bearer ' + token), desk);
  assert.throws(() => accounts.authenticate('Bearer ' + 'x'.repeat(32)), { code: 'invalid_credential' });
});
