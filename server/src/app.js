/**
 * 应用装配：创建数据库连接、注册全部路由、处理统一的鉴权、错误与日志。
 *
 * 这里没有使用 Express/Koa 等框架，目的是让后端保持“零第三方依赖”：
 * 只要 Node.js 22.5+ 就能运行，部署到普通电脑或云服务器都不需要 npm install。
 * 路由表集中在 buildRoutes()，以后新增接口只需在表里加一行。
 */

import http from 'node:http';
import { createConfig } from './config.js';
import { AppError, badRequest, forbidden, notFound, unauthorized } from './errors.js';
import { getClientIp, parseIntInRange, parsePositiveInt, readJsonBody, sendJson } from './http.js';
import { openDatabase, purgeExpiredSessions } from './db.js';
import { createAuthService } from './services/auth.js';
import { getPublicConfig, getTodayMenu, todayRange } from './services/catalog.js';
import {
  acceptOrder,
  arriveOrder,
  cancelOrderByCustomer,
  cancelOrderByStaff,
  completeOrderByCustomer,
  createOrder,
  dispatchOrder,
  getCustomerOrder,
  getStaffOrder,
  getStaffOverview,
  listCustomerOrders,
  listStaffOrders,
} from './services/orders.js';
import {
  clockIn,
  clockOut,
  getAttendanceHistory,
  getTodayAttendance,
} from './services/attendance.js';
import {
  getUnreadCount,
  listMessages,
  markNotificationsRead,
} from './services/messages.js';
import { toIso } from './time.js';

/** 把形如 /api/orders/:id/complete 的路径模板编译成正则与参数名列表。 */
function compilePattern(pattern) {
  const keys = [];
  const source = pattern.replace(/:([A-Za-z][A-Za-z0-9]*)/g, (_, key) => {
    keys.push(key);
    return '([^/]+)';
  });
  return { regex: new RegExp(`^${source}$`), keys };
}

/**
 * 构建路由表。每一条路由包含：
 * - method：HTTP 方法
 * - path：路径模板，:id 表示路径参数
 * - auth：null 表示公开；'customer' 仅顾客；'employee' 仅员工；'any' 任一已登录身份
 * - status：成功时返回的状态码，默认 200
 * - handler：接收上下文 ctx，返回要放进 data 字段的数据
 */
function buildRoutes(ctxServices) {
  const { config, db, authService } = ctxServices;

  return [
    // ---------- 公共接口 ----------
    {
      method: 'GET',
      path: '/api/health',
      auth: null,
      handler: () => ({
        status: 'ok',
        time: toIso(),
        version: config.version,
        database: 'sqlite',
      }),
    },
    {
      method: 'GET',
      path: '/api/config',
      auth: null,
      handler: () => getPublicConfig(db, config),
    },
    {
      method: 'GET',
      path: '/api/menu',
      auth: null,
      handler: () => getTodayMenu(db),
    },

    // ---------- 登录与会话 ----------
    {
      method: 'POST',
      path: '/api/auth/customer/login',
      auth: null,
      handler: (ctx) => authService.loginCustomerByDevice(ctx.body.deviceId),
    },
    {
      method: 'POST',
      path: '/api/auth/customer/wechat',
      auth: null,
      handler: (ctx) => authService.loginCustomerByWechat(ctx.body.code, ctx.body.deviceId || ''),
    },
    {
      method: 'POST',
      path: '/api/auth/staff/login',
      auth: null,
      handler: (ctx) => authService.loginStaff(ctx.body, ctx.ip),
    },
    {
      method: 'POST',
      path: '/api/auth/logout',
      auth: 'any',
      handler: (ctx) => authService.logout(ctx.auth.tokenHash),
    },
    {
      method: 'GET',
      path: '/api/auth/session',
      auth: 'any',
      handler: (ctx) => ({
        role: ctx.auth.type,
        user:
          ctx.auth.type === 'customer'
            ? authService.getCustomer(ctx.auth)
            : authService.getEmployee(ctx.auth),
      }),
    },

    // ---------- 顾客：个人资料 ----------
    {
      method: 'GET',
      path: '/api/customer/me',
      auth: 'customer',
      handler: (ctx) => authService.getCustomer(ctx.auth),
    },
    {
      method: 'PUT',
      path: '/api/customer/me',
      auth: 'customer',
      handler: (ctx) => authService.updateCustomerProfile(ctx.auth, ctx.body),
    },
    {
      method: 'GET',
      path: '/api/customer/overview',
      auth: 'customer',
      handler: (ctx) => {
        const now = new Date();
        const active = listCustomerOrders(db, ctx.auth.id, { status: 'active', limit: 5 }, now);
        return {
          unreadCount: getUnreadCount(db, ctx.auth.id),
          activeOrders: active.items,
          activeTotal: active.total,
        };
      },
    },

    // ---------- 顾客：订单 ----------
    {
      method: 'POST',
      path: '/api/orders',
      auth: 'customer',
      status: 201,
      handler: (ctx) => createOrder(db, config, ctx.auth.customer, ctx.body),
    },
    {
      method: 'GET',
      path: '/api/orders',
      auth: 'customer',
      handler: (ctx) =>
        listCustomerOrders(
          db,
          ctx.auth.id,
          {
            status: ctx.query.get('status') || 'all',
            limit: parseIntInRange(ctx.query.get('limit'), 20, 1, 50),
            offset: parseIntInRange(ctx.query.get('offset'), 0, 0, 10000),
          },
          new Date(),
        ),
    },
    {
      method: 'GET',
      path: '/api/orders/:id',
      auth: 'customer',
      handler: (ctx) =>
        getCustomerOrder(db, ctx.auth.id, parsePositiveInt(ctx.params.id, '订单编号')),
    },
    {
      method: 'POST',
      path: '/api/orders/:id/complete',
      auth: 'customer',
      handler: (ctx) =>
        completeOrderByCustomer(
          db,
          parsePositiveInt(ctx.params.id, '订单编号'),
          ctx.auth.customer,
        ),
    },
    {
      method: 'POST',
      path: '/api/orders/:id/cancel',
      auth: 'customer',
      handler: (ctx) =>
        cancelOrderByCustomer(
          db,
          parsePositiveInt(ctx.params.id, '订单编号'),
          ctx.auth.customer,
        ),
    },

    // ---------- 顾客：消息 ----------
    {
      method: 'GET',
      path: '/api/messages',
      auth: 'customer',
      handler: (ctx) =>
        listMessages(db, ctx.auth.id, {
          limit: parseIntInRange(ctx.query.get('limit'), 60, 1, 100),
        }),
    },
    {
      method: 'POST',
      path: '/api/messages/read',
      auth: 'customer',
      handler: (ctx) => markNotificationsRead(db, ctx.auth.id, ctx.body.ids),
    },

    // ---------- 员工：工作台 ----------
    {
      method: 'GET',
      path: '/api/staff/me',
      auth: 'employee',
      handler: (ctx) => ({
        user: authService.getEmployee(ctx.auth),
        todayAttendance: getTodayAttendance(db, ctx.auth.id),
      }),
    },
    {
      method: 'GET',
      path: '/api/staff/overview',
      auth: 'employee',
      handler: (ctx) => {
        const now = new Date();
        return {
          ...getStaffOverview(db, now),
          todayAttendance: getTodayAttendance(db, ctx.auth.id, now),
          etaRules: {
            preparingMinutes: config.etaPreparingMinutes,
            deliveringMinutes: config.etaDeliveringMinutes,
          },
          now: toIso(now),
        };
      },
    },
    {
      method: 'GET',
      path: '/api/staff/orders',
      auth: 'employee',
      handler: (ctx) => {
        const statusParam = ctx.query.get('status');
        const statusList = statusParam
          ? statusParam.split(',').map((item) => item.trim()).filter(Boolean)
          : null;

        return {
          scope: ctx.query.get('scope') || 'today',
          orders: listStaffOrders(
            db,
            {
              scope: ctx.query.get('scope') || 'today',
              statusList,
              limit: parseIntInRange(ctx.query.get('limit'), 50, 1, 100),
            },
            new Date(),
          ),
        };
      },
    },
    {
      method: 'GET',
      path: '/api/staff/orders/:id',
      auth: 'employee',
      handler: (ctx) => getStaffOrder(db, parsePositiveInt(ctx.params.id, '订单编号')),
    },
    {
      method: 'POST',
      path: '/api/staff/orders/:id/accept',
      auth: 'employee',
      handler: (ctx) =>
        acceptOrder(
          db,
          config,
          parsePositiveInt(ctx.params.id, '订单编号'),
          ctx.auth.employee,
        ),
    },
    {
      method: 'POST',
      path: '/api/staff/orders/:id/dispatch',
      auth: 'employee',
      handler: (ctx) =>
        dispatchOrder(
          db,
          config,
          parsePositiveInt(ctx.params.id, '订单编号'),
          ctx.auth.employee,
        ),
    },
    {
      method: 'POST',
      path: '/api/staff/orders/:id/arrive',
      auth: 'employee',
      handler: (ctx) =>
        arriveOrder(db, parsePositiveInt(ctx.params.id, '订单编号'), ctx.auth.employee),
    },
    {
      method: 'POST',
      path: '/api/staff/orders/:id/cancel',
      auth: 'employee',
      handler: (ctx) =>
        cancelOrderByStaff(
          db,
          parsePositiveInt(ctx.params.id, '订单编号'),
          ctx.auth.employee,
          ctx.body.reason,
        ),
    },

    // ---------- 员工：考勤与账号 ----------
    {
      method: 'GET',
      path: '/api/staff/attendance',
      auth: 'employee',
      handler: (ctx) =>
        getAttendanceHistory(db, ctx.auth.id, {
          limit: parseIntInRange(ctx.query.get('limit'), 30, 1, 90),
        }),
    },
    {
      method: 'POST',
      path: '/api/staff/attendance/clock-in',
      auth: 'employee',
      handler: (ctx) => clockIn(db, ctx.auth.id),
    },
    {
      method: 'POST',
      path: '/api/staff/attendance/clock-out',
      auth: 'employee',
      handler: (ctx) => clockOut(db, ctx.auth.id),
    },
    {
      method: 'PUT',
      path: '/api/staff/password',
      auth: 'employee',
      handler: (ctx) => authService.changeStaffPassword(ctx.auth, ctx.body),
    },
  ];
}

/**
 * 创建应用实例（尚未开始监听端口）。测试可以直接调用它并使用临时端口或内存数据库。
 *
 * @param {{ config?: object, dbPath?: string }} [options]
 * @returns {{ server: import('node:http').Server, config: object, db: import('node:sqlite').DatabaseSync, close: () => Promise<void> }}
 */
export function createApp(options = {}) {
  const base = createConfig();
  const config = {
    ...base,
    ...(options.config || {}),
  };
  if (options.dbPath) config.dbPath = options.dbPath;

  const db = openDatabase(config);
  purgeExpiredSessions(db);

  const authService = createAuthService({ db, config });
  const routes = buildRoutes({ config, db, authService }).map((route) => ({
    ...route,
    compiled: compilePattern(route.path),
  }));

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    // 统一响应头：允许跨域（方便未来做 H5 后台），禁止缓存接口数据，禁止浏览器猜测类型。
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const method = (req.method || 'GET').toUpperCase();
    let pathname = '/';

    try {
      const url = new URL(req.url || '/', 'http://localhost');
      pathname = url.pathname.replace(/\/+$/, '') || '/';

      // 浏览器/开发工具发起的跨域预检请求直接放行，不进入业务逻辑。
      if (method === 'OPTIONS') {
        res.statusCode = 204;
        res.end();
        return;
      }

      let matched = null;
      let pathMatched = false;
      let params = {};

      for (const route of routes) {
        const match = route.compiled.regex.exec(pathname);
        if (!match) continue;
        pathMatched = true;
        if (route.method !== method) continue;

        params = {};
        route.compiled.keys.forEach((key, index) => {
          try {
            params[key] = decodeURIComponent(match[index + 1]);
          } catch {
            throw badRequest('路径参数格式不正确', 'INVALID_PATH_PARAMETER');
          }
        });
        matched = route;
        break;
      }

      if (!matched) {
        if (pathMatched) {
          throw new AppError(405, 'METHOD_NOT_ALLOWED', '该接口不支持当前的请求方法');
        }
        throw notFound('接口不存在，请确认后端版本是否与小程序匹配', 'ROUTE_NOT_FOUND');
      }

      // 鉴权：先识别身份，再按路由要求限制为顾客或员工。
      let auth = null;
      if (matched.auth) {
        auth = authService.authenticate(req);
        if (!auth) {
          throw unauthorized('登录已过期或尚未登录，请重新登录', 'UNAUTHORIZED');
        }
        if (matched.auth === 'customer' && auth.type !== 'customer') {
          throw forbidden('该功能仅限顾客账号使用，当前登录的是员工账号', 'CUSTOMER_ONLY');
        }
        if (matched.auth === 'employee' && auth.type !== 'employee') {
          throw forbidden('该功能仅限员工账号使用，请先到“员工专用”用工号登录', 'EMPLOYEE_ONLY');
        }
      }

      // 只有可能带请求体的方法才读取 body；GET 请求忽略 body。
      const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
        ? await readJsonBody(req, config.maxBodyBytes)
        : {};

      const data = await matched.handler({
        req,
        res,
        url,
        query: url.searchParams,
        params,
        body,
        auth,
        ip: getClientIp(req),
      });

      sendJson(res, matched.status || 200, { ok: true, data });
    } catch (error) {
      if (error instanceof AppError) {
        sendJson(res, error.status, {
          ok: false,
          error: {
            code: error.code,
            message: error.message,
            ...(error.details ? { details: error.details } : {}),
          },
        });
      } else {
        // 未预料到的异常：打印完整堆栈到服务端日志，但只给客户端一句通用提示。
        console.error(`[${method} ${pathname}] 未处理异常：`, error);
        sendJson(res, 500, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: '服务器暂时开小差了，请稍后重试',
          },
        });
      }
    } finally {
      if (config.nodeEnv !== 'test' && config.logRequests !== false) {
        const status = res.statusCode;
        console.log(`${method} ${pathname} -> ${status} (${Date.now() - startedAt}ms)`);
      }
    }
  });

  /** 关闭 HTTP 服务与数据库连接，供测试或优雅退出使用。 */
  async function close() {
    await new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
      // 断开可能存在的 keep-alive 空闲连接，避免 close 一直等待。
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    try {
      db.close();
    } catch {
      // 已关闭时忽略。
    }
  }

  return { server, config, db, close };
}
