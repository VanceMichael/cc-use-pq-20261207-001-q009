export class RuleError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus = 409
  ) {
    super(message);
  }
}

export function requireRule(
  condition: unknown,
  code: string,
  message: string,
  status = 409
): asserts condition {
  if (!condition) {
    throw new RuleError(code, message, status);
  }
}

export function object(input: unknown): Record<string, unknown> {
  requireRule(input && typeof input === 'object' && !Array.isArray(input),
    'invalid_payload', '请求必须是对象', 400);
  return input as Record<string, unknown>;
}

export function fields(input: Record<string, unknown>, allowed: readonly string[]): void {
  const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
  requireRule(unknown.length === 0, 'unknown_field', '未知字段 ' + unknown.join('、'), 400);
}

export function id(input: unknown, label: string): string {
  requireRule(typeof input === 'string' && /^[a-z][a-z0-9_-]{0,49}$/.test(input),
    'invalid_id', label + '必须以小写字母开头并使用小写字母、数字、连字符或下划线', 400);
  requireRule(!Object.hasOwn(Object.prototype, input),
    'reserved_id', label + '使用了保留名称', 400);
  return input;
}

export function string(input: unknown, label: string, max = 120): string {
  requireRule(typeof input === 'string' && input.trim().length > 0 && input.length <= max,
    'invalid_text', label + '超出文本范围', 400);
  requireRule(!/[\u0000-\u001f\u007f]/.test(input), 'invalid_text', label + '包含控制字符', 400);
  return input.trim();
}

export function integer(input: unknown, label: string, min = 0, max = 1_000_000_000): number {
  requireRule(typeof input === 'number' && Number.isSafeInteger(input) && input >= min && input <= max,
    'invalid_number', label + '必须是范围内的整数', 400);
  return input;
}

export function boolean(input: unknown, label: string): boolean {
  requireRule(typeof input === 'boolean', 'invalid_boolean', label + '必须为布尔值', 400);
  return input;
}

export function choice<const T extends readonly string[]>(input: unknown, label: string, values: T): T[number] {
  requireRule(typeof input === 'string' && values.includes(input), 'invalid_value',
    label + '必须是 ' + values.join('、') + ' 之一', 400);
  return input;
}

export function day(input: unknown, label: string): string {
  requireRule(typeof input === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(input),
    'invalid_day', label + '必须是 YYYY-MM-DD', 400);
  const date = new Date(input + 'T00:00:00.000+08:00');
  requireRule(Number.isFinite(date.valueOf()) &&
    new Date(date.valueOf() + 8 * 3_600_000).toISOString().slice(0, 10) === input,
  'invalid_day', label + '不存在', 400);
  return input;
}

export function dayStart(value: string): number {
  return new Date(value + 'T00:00:00.000+08:00').valueOf() / 60_000;
}

export function existing<T>(table: Record<string, T>, key: string, label: string): T {
  requireRule(Object.hasOwn(table, key), 'not_found', label + '不存在', 404);
  return table[key];
}

export function fresh<T>(table: Record<string, T>, key: string, label: string): void {
  requireRule(!Object.hasOwn(table, key), 'already_exists', label + '已存在');
}

export function version(input: unknown, current: number): void {
  const expected = integer(input, '版本', 1);
  requireRule(expected === current, 'stale_revision', '材料已更新，请重新加载当前版本');
}

export function intersects(begin: number, end: number, otherBegin: number, otherEnd: number): boolean {
  return begin < otherEnd && otherBegin < end;
}

function canonical(input: unknown): unknown {
  if (Array.isArray(input)) {
    return input.map(canonical);
  }
  if (input && typeof input === 'object') {
    return Object.fromEntries(
      Object.entries(input).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, value]) => [key, canonical(value)])
    );
  }
  return input;
}

export function stableJson(input: unknown): string {
  return JSON.stringify(canonical(input));
}
