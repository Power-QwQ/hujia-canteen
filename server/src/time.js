/**
 * 时间与“营业日”工具。
 *
 * 数据库里的时间统一保存为 UTC 的 ISO 字符串（例如 2026-12-25T01:30:00.000Z），
 * 方便排序与跨时区部署。但食堂的“今天”按北京时间（UTC+8）计算，
 * 所以这里提供 businessDate、dayStartIso 等函数，避免服务器位于其他时区时算错日界线。
 */

/** 北京时间固定比 UTC 快 8 小时，中国不实行夏令时。 */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 把数字补成两位，例如 5 -> "05"。 */
function pad2(value) {
  return String(value).padStart(2, '0');
}

/**
 * 把某个时刻转成“北京时间”的年月日数字。
 *
 * @param {Date|string|number} input 日期对象、时间戳或可解析的时间字符串
 */
function shanghaiParts(input = new Date()) {
  const date = input instanceof Date ? input : new Date(input);
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/**
 * 获取某个时刻对应的营业日，格式 YYYY-MM-DD。
 * 例如北京时间 2026-12-25 00:30，对应 UTC 2026-12-24 16:30，仍返回 "2026-12-25"。
 *
 * @param {Date|string|number} [input] 默认当前时间
 */
export function businessDate(input = new Date()) {
  const { year, month, day } = shanghaiParts(input);
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** 判断字符串是否为真实存在的 YYYY-MM-DD 日期。 */
export function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

/**
 * 给营业日加减若干天，返回新的 YYYY-MM-DD。
 * 使用 UTC 正午做计算，避免夏令时或时区造成偏差。
 */
export function addDays(dateString, days) {
  const [year, month, day] = dateString.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  return `${utc.getUTCFullYear()}-${pad2(utc.getUTCMonth() + 1)}-${pad2(utc.getUTCDate())}`;
}

/**
 * 某个营业日在北京时间 00:00:00 对应的 UTC ISO 字符串。
 * 用于查询“今天下的订单”或“今天的打卡记录”。
 */
export function dayStartIso(dateString) {
  return new Date(`${dateString}T00:00:00+08:00`).toISOString();
}

/** 某个营业日的次日 00:00:00（北京时间）对应的 UTC ISO 字符串，常作为查询上界（不含）。 */
export function dayEndIso(dateString) {
  return dayStartIso(addDays(dateString, 1));
}

/** 当前时刻的 ISO 字符串，允许注入 Date 方便测试。 */
export function toIso(input = new Date()) {
  return (input instanceof Date ? input : new Date(input)).toISOString();
}

/** 在某个时刻上加若干分钟，返回 ISO 字符串。 */
export function addMinutes(input, minutes) {
  const date = input instanceof Date ? input : new Date(input);
  return new Date(date.getTime() + minutes * 60 * 1000).toISOString();
}

/**
 * 计算两个时刻之间相差多少分钟（向下取整，最小为 0）。
 * 用于统计打卡时长、ETA 等。
 */
export function minutesBetween(startIso, endIso) {
  const diff = new Date(endIso).getTime() - new Date(startIso).getTime();
  return Math.max(0, Math.floor(diff / 60000));
}

/**
 * 把分钟数变成“x小时y分钟”的中文文本，供消息文案或后端日志使用。
 * 小程序端也有一份同样逻辑的格式化函数。
 */
export function formatDuration(totalMinutes) {
  const minutes = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} 分钟`;
  if (rest === 0) return `${hours} 小时`;
  return `${hours} 小时 ${rest} 分钟`;
}
