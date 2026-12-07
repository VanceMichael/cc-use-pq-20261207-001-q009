import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Principal } from '../foundation/model.js';
import { directorOnly } from '../foundation/permissions.js';
import { day, fields, id, integer, object, requireRule, RuleError } from '../foundation/validation.js';
import type { CareService } from '../service.js';
import { waitDesk } from '../admissions/waitdesk.js';
import { roster } from '../admissions/bookings.js';
import { readNotices } from '../admissions/notices.js';
import { readFamily } from '../operations/registry.js';
import { calendar, districtReport, familyStatement, settlementReport } from '../operations/inquiries.js';
import { reconciliation } from '../operations/reconciliation.js';
import { siteTraffic, siteWorkload } from '../operations/workload.js';
import { dispatchBoard } from '../operations/dispatch.js';
import type { Accounts } from './auth.js';

const bodyLimit = 64 * 1024;

interface Dependencies {
  service: CareService;
  accounts: Accounts;
  clock: () => number;
  log: (message: string) => void;
}

function send(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {})
  });
  response.end(body);
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const mime = (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  requireRule(mime === 'application/json', 'unsupported_media', '请发送 JSON 请求', 415);
  const advertised = Number(request.headers['content-length'] ?? 0);
  if (advertised > bodyLimit) {
    request.resume();
    throw new RuleError('payload_too_large', '办理材料超过请求上限', 413);
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const data of request.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    length += chunk.length;
    if (length > bodyLimit) {
      request.resume();
      throw new RuleError('payload_too_large', '办理材料超过请求上限', 413);
    }
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)));
  } catch {
    throw new RuleError('invalid_json', '请求体不是有效的 UTF-8 JSON', 400);
  }
  return object(value);
}

function parameter(params: URLSearchParams, name: string): string | undefined {
  const values = params.getAll(name);
  requireRule(values.length <= 1, 'repeated_parameter', '查询参数重复 ' + name, 400);
  return values[0];
}

function options(params: URLSearchParams, names: string[]): void {
  for (const name of params.keys()) {
    requireRule(names.includes(name), 'unknown_parameter', '未知查询参数 ' + name, 400);
  }
}

function range(params: URLSearchParams): [string, string] {
  options(params, ['from', 'to']);
  const from = day(parameter(params, 'from'), '起始日');
  const to = day(parameter(params, 'to'), '结束日');
  return [from, to];
}

function queryInteger(params: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const value = parameter(params, name);
  if (value === undefined) {
    return fallback;
  }
  requireRule(/^\d+$/.test(value), 'invalid_number', '查询参数必须是非负整数 ' + name, 400);
  return integer(Number(value), name, min, max);
}

function audit(service: CareService, actor: Principal, params: URLSearchParams) {
  options(params, ['after', 'limit', 'scope', 'kind']);
  const after = queryInteger(params, 'after', 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = queryInteger(params, 'limit', 50, 1, 200);
  const scope = parameter(params, 'scope');
  const kind = parameter(params, 'kind');
  return service.audit(actor, after, limit, scope === undefined ? undefined : id(scope, '范围'),
    kind === undefined ? undefined : id(kind, '办理类型'));
}

function query(service: CareService, actor: Principal, url: URL): unknown {
  const pieces = url.pathname.split('/');
  const params = url.searchParams;
  if (url.pathname === '/v1/journal') {
    return audit(service, actor, params);
  }
  if (url.pathname === '/v1/reconciliation') {
    options(params, []);
    directorOnly(actor);
    return reconciliation(service.store.snapshot());
  }
  requireRule(pieces.length === 5 && pieces[1] === 'v1',
    'route_not_found', '没有该查询入口', 404);
  const [, , category, key, endpoint] = pieces;
  const objectId = id(key, '办理对象');
  const state = service.store.snapshot();
  switch (category + '/' + endpoint) {
    case 'families/profile':
      options(params, []);
      return readFamily(state, { actor }, objectId);
    case 'families/statement':
      options(params, []);
      return familyStatement(state, actor, objectId);
    case 'families/notices': {
      options(params, ['unread']);
      const unread = parameter(params, 'unread');
      requireRule(unread === undefined || unread === 'true' || unread === 'false',
        'invalid_parameter', '未读筛选接受 true 或 false', 400);
      return readNotices(state, { actor }, objectId, unread === 'true');
    }
    case 'districts/calendar':
      return calendar(state, actor, objectId, ...range(params));
    case 'districts/report':
      return districtReport(state, actor, objectId, ...range(params));
    case 'districts/dispatch':
      options(params, ['from', 'to', 'lookahead']);
      return dispatchBoard(state, actor, objectId, day(parameter(params, 'from'), '起始日'),
        day(parameter(params, 'to'), '结束日'), queryInteger(params, 'lookahead', 120, 0, 1440));
    case 'sites/workload':
      options(params, ['day']);
      return siteWorkload(state, actor, objectId, day(parameter(params, 'day'), '统计日'));
    case 'sites/traffic':
      options(params, ['day', 'hours']);
      return siteTraffic(state, actor, objectId, day(parameter(params, 'day'), '统计日'),
        queryInteger(params, 'hours', 1, 1, 24));
    case 'sessions/waitlist':
      options(params, []);
      return waitDesk(state, actor, objectId);
    case 'sessions/roster':
      options(params, []);
      return roster(state, { actor }, objectId);
    case 'sessions/settlement':
      options(params, []);
      return settlementReport(state, actor, objectId);
    default:
      throw new RuleError('route_not_found', '没有该查询入口', 404);
  }
}

async function dispatch(deps: Dependencies, request: IncomingMessage, response: ServerResponse) {
  const target = request.url ?? '';
  requireRule(target.startsWith('/') && !target.startsWith('//') && target.length <= 2048,
    'invalid_request_target', '请求地址无效', 400);
  const url = new URL(target, 'http://care.local');
  if (request.method === 'GET' && url.pathname === '/health') {
    options(url.searchParams, []);
    send(response, 200, { status: 'ok' });
    return;
  }

  const actor = deps.accounts.authenticate(request.headers.authorization);
  if (url.pathname === '/v1/commands') {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      throw new RuleError('method_not_allowed', '请使用 POST 提交办理', 405);
    }
    options(url.searchParams, []);
    const body = await readBody(request);
    fields(body, ['id', 'kind', 'data']);
    send(response, 200, deps.service.submit({ ...body, actor, minute: deps.clock() }));
    return;
  }

  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    throw new RuleError('method_not_allowed', '请使用 GET 查询', 405);
  }
  send(response, 200, query(deps.service, actor, url));
}

export function careServer(deps: Dependencies) {
  return createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
    void dispatch(deps, request, response).catch((error: unknown) => {
      if (response.destroyed) {
        return;
      }
      if (error instanceof RuleError && error.httpStatus < 500) {
        send(response, error.httpStatus, { error: error.code, message: error.message });
        return;
      }
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code === 'ERR_SQLITE_ERROR' && error instanceof Error && /locked|busy/.test(error.message)) {
        response.setHeader('Retry-After', '1');
        send(response, 503, { error: 'store_busy', message: '办理服务繁忙，请用原办理单号重试' });
        return;
      }
      deps.log(error instanceof Error ? error.name : 'UnknownError');
      send(response, 500, { error: 'internal_error', message: '办理或查询失败' });
    });
  });
}
