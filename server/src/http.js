/**
 * HTTP 基础工具：读取 JSON 请求体、发送统一格式的响应、解析路径参数。
 *
 * 所有接口都使用同一个响应约定：
 *   成功：{ ok: true, data: ... }
 *   失败：{ ok: false, error: { code, message, details? } }
 * 小程序端的 request 封装依赖这个约定统一处理 loading、错误提示和登录失效。
 */

import { AppError } from './errors.js';

/** 向客户端发送 JSON 响应。 */
export function sendJson(res, statusCode, payload) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.end(body);
}

/**
 * 读取并解析 JSON 请求体。空请求体视为 {}，方便“确认送达”这类无需参数的 POST。
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {number} maxBytes 最大允许的请求体字节数
 * @returns {Promise<Record<string, any>>}
 */
export async function readJsonBody(req, maxBytes) {
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', '请求内容过大');
    }
    chunks.push(chunk);
  }

  if (total === 0) return {};

  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AppError(400, 'INVALID_JSON', '请求内容不是合法的 JSON');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError(400, 'INVALID_BODY', '请求内容格式不正确');
  }
  return parsed;
}

/** 把路径参数解析为正整数，不合法时抛出 400。 */
export function parsePositiveInt(raw, label = '编号') {
  if (typeof raw !== 'string' || !/^\d{1,10}$/.test(raw)) {
    throw new AppError(400, 'INVALID_PARAMETER', `${label}格式不正确`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AppError(400, 'INVALID_PARAMETER', `${label}格式不正确`);
  }
  return value;
}

/** 把查询参数解析为限定范围的整数。 */
export function parseIntInRange(raw, fallback, min, max) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** 读取客户端 IP。只信任 TCP 连接的对端地址，不信任可伪造的 X-Forwarded-For。 */
export function getClientIp(req) {
  const raw = req.socket?.remoteAddress || 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}
