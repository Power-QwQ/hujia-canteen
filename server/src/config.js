/**
 * 配置加载模块。
 *
 * 所有可变参数都集中在这里：端口、数据库路径、门店信息、预计送达时间和微信登录密钥。
 * 配置优先级从高到低为：调用方覆盖（测试用） > 系统环境变量 > server/.env > 默认值。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 当前文件所在目录：server/src。 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
/** server 目录。 */
export const SERVER_ROOT = path.resolve(HERE, '..');

/**
 * 读取 .env 文件并写入 process.env。
 * 只支持“KEY=VALUE”这种简单写法，不引入 dotenv 依赖。
 * 已存在的系统环境变量优先，不会被 .env 覆盖。
 *
 * @param {string} filePath .env 文件路径
 */
export function loadEnvFile(filePath = path.join(SERVER_ROOT, '.env')) {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separator = line.indexOf('=');
    if (separator <= 0) continue;

    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();

    // 去掉包裹值的单引号或双引号。
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/** 把环境变量里的端口转成合法整数，不合法时回退默认值。 */
function toPort(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : fallback;
}

/** 把环境变量里的正整数转成数字。 */
function toPositiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * 组装完整配置对象。
 *
 * @param {Record<string, any>} [overrides] 需要覆盖的字段，测试里用来传入内存数据库等。
 * @returns {object} 应用配置
 */
export function createConfig(overrides = {}) {
  const env = process.env;

  const base = {
    port: toPort(env.PORT, 3100),
    host: env.HOST || '0.0.0.0',
    publicBaseUrl: (env.PUBLIC_BASE_URL || 'http://192.168.0.14:3100').replace(/\/+$/, ''),
    dbPath: env.DB_PATH
      ? path.resolve(SERVER_ROOT, env.DB_PATH)
      : path.join(SERVER_ROOT, 'data', 'hujia.db'),

    campusName: env.CAMPUS_NAME || '胡家食堂·滨江产业园店',
    initialStaffPassword: env.INITIAL_STAFF_PASSWORD || 'HuJia@2026',
    // 是否为演示模式：开启后 /api/config 会下发种子员工账号提示给登录页。
    // 默认关闭；本地验收用的 server/.env 里显式设为 true。正式上线务必改回 false。
    demoHints: /^(1|true|yes|on)$/i.test(env.DEMO_HINTS || ''),

    // 微信登录配置。为空时，后端明确关闭微信登录，小程序改走本机体验账号。
    wechat: {
      appId: env.WECHAT_APPID || '',
      secret: env.WECHAT_SECRET || '',
    },

    // 其余可变参数目前只接受代码覆盖：主要是为了让自动化测试更快、更稳定。
    sessionCustomerDays: 30,
    sessionStaffHours: 12,
    maxBodyBytes: 128 * 1024,
    loginMaxFailures: 5,
    loginLockMinutes: 10,

    // 预计送达时间规则（演示参数）。门店忙时可调大，后厨/配送提速后可调小。
    etaPendingMinutes: 30,
    etaPreparingMinutes: 25,
    etaDeliveringMinutes: 15,

    // 演示园区与后厨坐标（GCJ-02，可直接用于微信 map 组件）。
    // 这些坐标仅用于展示，正式上线请在数据库 delivery_spots 表中换成真实取餐点，
    // 并同步修改这里的后厨位置。
    kitchen: {
      name: '胡家食堂中央厨房',
      address: '滨江产业园 B 区 1 层',
      lat: 30.2085,
      lng: 120.2118,
    },

    version: '1.0.0',
  };

  return {
    ...base,
    ...overrides,
    wechat: { ...base.wechat, ...(overrides.wechat || {}) },
    kitchen: { ...base.kitchen, ...(overrides.kitchen || {}) },
  };
}

/** 微信登录是否已经配置完整（AppID 和 Secret 都有值）。 */
export function isWechatLoginEnabled(config) {
  return Boolean(config.wechat.appId && config.wechat.secret);
}
