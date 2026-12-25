/**
 * 密码与会话令牌的安全工具。
 *
 * 设计要点：
 * 1. 数据库只保存密码的 scrypt 摘要，不保存明文；每个密码使用独立随机盐。
 * 2. 登录成功后发给客户端的是随机令牌；数据库只保存令牌的 SHA-256 摘要。
 *    即使数据库泄露，攻击者也无法直接拿摘要当令牌登录。
 * 3. 所有比较都使用 timingSafeEqual，避免根据响应时间猜出密码或令牌。
 */

import {
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

/** scrypt 参数。N 越大越慢越安全；16384 在本机约几十毫秒，适合登录接口。 */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;

/**
 * 把明文密码转成可存库的字符串，格式：scrypt$盐的十六进制$摘要的十六进制。
 *
 * @param {string} password 明文密码
 * @returns {string} 存库用的密码摘要
 */
export function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

/**
 * 校验明文密码是否与数据库里的摘要匹配。
 * 无论摘要格式是否损坏，都返回 false 而不是抛出异常。
 */
export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;

  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;

  try {
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    if (salt.length === 0 || expected.length === 0) return false;

    const actual = scryptSync(password, salt, expected.length, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: 64 * 1024 * 1024,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** 生成 256 位随机的会话令牌，返回 64 位十六进制字符串。 */
export function generateToken() {
  return randomBytes(32).toString('hex');
}

/** 计算令牌的 SHA-256 摘要，数据库中只保存这个摘要。 */
export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

/**
 * 密码强度规则：8-64 位，至少同时包含字母和数字。
 * 返回 null 表示通过；否则返回给用户看的原因。
 */
export function passwordProblem(password) {
  if (typeof password !== 'string') return '密码格式不正确';
  if (password.length < 8 || password.length > 64) return '密码长度需要在 8 到 64 位之间';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return '密码需要同时包含字母和数字';
  }
  return null;
}

/**
 * 计算字符串的短哈希，用于从 deviceId 生成稳定、不暴露原值的食客编号。
 * 只取 4 位十六进制，足够在演示中区分设备。
 */
export function shortFingerprint(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 4).toUpperCase();
}
