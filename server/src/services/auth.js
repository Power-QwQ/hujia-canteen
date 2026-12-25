/**
 * 账号与登录服务。
 *
 * 顾客和员工是两套完全独立的身份：
 * - 顾客：默认用设备号做“本机体验登录”；配置了微信 AppID/Secret 后可用 wx.login 的 code 换 openid。
 * - 员工：必须用“工号 + 密码”登录，登录后会拿到员工身份令牌，不能用于顾客接口，反之亦然。
 *
 * 令牌以 Bearer Token 形式放在 Authorization 请求头里，不依赖 Cookie。
 */

import { AppError, badRequest, conflict, forbidden, unauthorized, unprocessable } from '../errors.js';
import { isWechatLoginEnabled } from '../config.js';
import {
  generateToken,
  hashPassword,
  hashToken,
  passwordProblem,
  shortFingerprint,
  verifyPassword,
} from '../security.js';
import { toIso } from '../time.js';
import { withTransaction } from '../db.js';

/** 员工角色到中文名称的映射，接口和界面共用。 */
export const STAFF_ROLE_LABELS = {
  manager: '店长',
  kitchen: '后厨',
  courier: '配送员',
};

const MOBILE_PATTERN = /^1[3-9]\d{9}$/;

/** 把员工数据库行转成可安全返回给客户端的对象（绝不包含密码摘要）。 */
export function employeeDto(row) {
  return {
    id: row.id,
    employeeNo: row.employee_no,
    name: row.name,
    role: row.role,
    roleLabel: STAFF_ROLE_LABELS[row.role] || row.role,
    title: row.title || '',
    phone: row.phone || '',
  };
}

/** 把顾客数据库行转成可安全返回给客户端的对象。 */
export function customerDto(row) {
  const chars = Array.from(row.name || '');
  return {
    id: row.id,
    name: row.name,
    phone: row.phone || '',
    department: row.department || '',
    avatarText: chars[0] || '客',
    loginMode: row.openid ? 'wechat' : 'device',
  };
}

/**
 * 从请求头里解析 Bearer 令牌。
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {string|null}
 */
function readBearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+([A-Za-z0-9._-]+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

/**
 * 创建账号服务。每个应用实例拥有自己的失败计数表，互不干扰。
 *
 * @param {{ db: import('node:sqlite').DatabaseSync, config: object }} deps
 */
export function createAuthService({ db, config }) {
  // 登录失败次数记录：key = 工号|IP，value = { count, lockedUntil }。
  // 这是单进程内存计数，重启会清空；多实例部署时可换成 Redis。
  const loginFailures = new Map();
  // 用于“账号不存在”时做一次等价耗时的校验，降低通过响应时间枚举工号的概率。
  const dummyHash = hashPassword('Dummy#Passw0rd2026');

  /**
   * 创建会话并返回原始令牌。数据库只保存令牌摘要。
   *
   * @param {'customer'|'employee'} subjectType 身份类型
   * @param {number} subjectId 身份主键
   * @param {Date} now 当前时间
   */
  function createSession(subjectType, subjectId, now = new Date()) {
    const days = config.sessionCustomerDays;
    const ms =
      subjectType === 'customer'
        ? days * 24 * 60 * 60 * 1000
        : config.sessionStaffHours * 60 * 60 * 1000;
    const token = generateToken();
    const nowIso = toIso(now);
    const expiresAt = new Date(now.getTime() + ms).toISOString();

    db.prepare(
      `INSERT INTO sessions (token_hash, subject_type, subject_id, created_at, expires_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(hashToken(token), subjectType, subjectId, nowIso, expiresAt, nowIso);

    return { token, expiresAt };
  }

  /**
   * 根据 Authorization 头识别当前登录者。
   * 返回 null 表示未登录或令牌失效；调用方再按路由要求决定是否抛 401。
   *
   * @param {import('node:http').IncomingMessage} req
   */
  function authenticate(req) {
    const token = readBearerToken(req);
    if (!token) return null;

    const tokenHash = hashToken(token);
    const session = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash);
    if (!session) return null;

    const now = new Date();
    if (Date.parse(session.expires_at) <= now.getTime()) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }

    if (session.subject_type === 'customer') {
      const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(session.subject_id);
      if (!row) return null;
      db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(
        toIso(now),
        tokenHash,
      );
      return { type: 'customer', id: row.id, customer: customerDto(row), tokenHash };
    }

    if (session.subject_type === 'employee') {
      const row = db
        .prepare('SELECT * FROM employees WHERE id = ? AND active = 1')
        .get(session.subject_id);
      if (!row) return null;
      db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(
        toIso(now),
        tokenHash,
      );
      return { type: 'employee', id: row.id, employee: employeeDto(row), tokenHash };
    }

    return null;
  }

  /**
   * 顾客本机体验登录：同一个 deviceId 始终对应同一个顾客账号。
   * 没有 AppID 时前端使用它，方便直接体验完整点餐流程。
   */
  function loginCustomerByDevice(deviceId) {
    if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(deviceId)) {
      throw badRequest('设备标识格式不正确，请重新打开小程序', 'INVALID_DEVICE_ID');
    }

    const now = new Date();
    const nowIso = toIso(now);
    let row = db.prepare('SELECT * FROM customers WHERE device_id = ?').get(deviceId);

    if (!row) {
      const name = `食客${shortFingerprint(deviceId)}`;
      const result = db
        .prepare(
          `INSERT INTO customers (device_id, openid, name, phone, department, created_at, updated_at)
           VALUES (?, NULL, ?, '', '', ?, ?)`,
        )
        .run(deviceId, name, nowIso, nowIso);
      row = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(result.lastInsertRowid));
    }

    const session = createSession('customer', row.id, now);
    return { token: session.token, expiresAt: session.expiresAt, user: customerDto(row) };
  }

  /**
   * 顾客微信登录：用小程序 wx.login 得到的 code 换 openid。
   * 只有后端配置了 WECHAT_APPID 和 WECHAT_SECRET 才可用。
   */
  async function loginCustomerByWechat(code, deviceId = '') {
    if (!isWechatLoginEnabled(config)) {
      throw new AppError(
        503,
        'WECHAT_LOGIN_NOT_CONFIGURED',
        '微信登录尚未配置，请直接使用本机体验账号',
      );
    }
    if (typeof code !== 'string' || code.length < 1 || code.length > 128) {
      throw badRequest('微信登录凭证无效', 'INVALID_WECHAT_CODE');
    }

    const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
    url.searchParams.set('appid', config.wechat.appId);
    url.searchParams.set('secret', config.wechat.secret);
    url.searchParams.set('js_code', code);
    url.searchParams.set('grant_type', 'authorization_code');

    let payload;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      payload = await response.json();
    } catch {
      throw new AppError(502, 'WECHAT_UNAVAILABLE', '微信登录服务暂时不可用，请稍后重试或使用本机体验账号');
    }

    if (!payload || payload.errcode || typeof payload.openid !== 'string' || !payload.openid) {
      throw new AppError(401, 'WECHAT_LOGIN_FAILED', '微信登录失败，请重新打开小程序后再试');
    }

    const now = new Date();
    const nowIso = toIso(now);
    let row = db.prepare('SELECT * FROM customers WHERE openid = ?').get(payload.openid);

    if (!row) {
      const name = `微信食客${shortFingerprint(payload.openid)}`;

      // 如果本机之前用过体验账号，并且该 deviceId 还没有绑定账号，就把微信身份绑定到它，
      // 这样同一台手机升级到微信登录后还能看到以前的历史订单。
      const bindableDeviceId =
        typeof deviceId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(deviceId) ? deviceId : null;
      const localRow = bindableDeviceId
        ? db.prepare('SELECT * FROM customers WHERE device_id = ?').get(bindableDeviceId)
        : null;
      const canBind = localRow && !localRow.openid;

      if (canBind) {
        db.prepare('UPDATE customers SET openid = ?, updated_at = ? WHERE id = ?').run(
          payload.openid,
          nowIso,
          localRow.id,
        );
        row = db.prepare('SELECT * FROM customers WHERE id = ?').get(localRow.id);
      } else {
        const result = db
          .prepare(
            `INSERT INTO customers (device_id, openid, name, phone, department, created_at, updated_at)
             VALUES (NULL, ?, ?, '', '', ?, ?)`,
          )
          .run(payload.openid, name, nowIso, nowIso);
        row = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(result.lastInsertRowid));
      }
    }

    const session = createSession('customer', row.id, now);
    return { token: session.token, expiresAt: session.expiresAt, user: customerDto(row) };
  }

  /**
   * 员工工号密码登录。同一工号 + IP 连续输错 5 次会被临时锁定 10 分钟。
   *
   * @param {{ employeeNo?: string, password?: string }} body
   * @param {string} ip 来源 IP，用于分 IP 限流
   */
  function loginStaff(body, ip = 'unknown') {
    const employeeNo = typeof body.employeeNo === 'string' ? body.employeeNo.trim().toUpperCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    // 格式错误只给模糊提示，不透露工号是否存在。
    if (!/^[A-Z0-9]{3,20}$/.test(employeeNo) || !password) {
      throw badRequest('请输入工号和密码', 'INVALID_CREDENTIALS_FORMAT');
    }

    const key = `${employeeNo}|${ip}`;
    const now = Date.now();
    const record = loginFailures.get(key);
    const maxFailures = config.loginMaxFailures;
    const lockMs = config.loginLockMinutes * 60 * 1000;

    if (record?.lockedUntil && record.lockedUntil > now) {
      const retryAfterSeconds = Math.ceil((record.lockedUntil - now) / 1000);
      throw new AppError(
        429,
        'TOO_MANY_ATTEMPTS',
        `密码连续输错次数过多，请 ${Math.ceil(retryAfterSeconds / 60)} 分钟后再试`,
        { retryAfterSeconds },
      );
    }
    // 锁定时间已过，重新开始计数。
    if (record?.lockedUntil && record.lockedUntil <= now) {
      loginFailures.delete(key);
    }

    const employee = db.prepare('SELECT * FROM employees WHERE employee_no = ?').get(employeeNo);
    const passwordOk = employee
      ? verifyPassword(password, employee.password_hash)
      : verifyPassword(password, dummyHash) && false;

    if (!employee || !employee.active || !passwordOk) {
      const current = loginFailures.get(key) || { count: 0, lockedUntil: 0 };
      current.count += 1;
      if (current.count >= maxFailures) {
        current.lockedUntil = now + lockMs;
      }
      loginFailures.set(key, current);
      throw unauthorized(
        '工号或密码不正确，请核对后重试',
        'INVALID_EMPLOYEE_CREDENTIALS',
      );
    }

    loginFailures.delete(key);
    const session = createSession('employee', employee.id, new Date(now));
    return {
      token: session.token,
      expiresAt: session.expiresAt,
      role: 'employee',
      user: employeeDto(employee),
    };
  }

  /** 退出登录：删除当前令牌对应的会话。 */
  function logout(tokenHash) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return { loggedOut: true };
  }

  /**
   * 修改员工密码。修改成功后，该员工在其他设备上的会话全部失效。
   *
   * @param {{ type:string, id:number, tokenHash:string }} auth 当前登录者
   * @param {{ oldPassword?: string, newPassword?: string }} body
   */
  function changeStaffPassword(auth, body) {
    if (auth.type !== 'employee') throw forbidden();
    const oldPassword = typeof body.oldPassword === 'string' ? body.oldPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    const employee = db.prepare('SELECT * FROM employees WHERE id = ?').get(auth.id);
    if (!employee) throw unauthorized();

    if (!verifyPassword(oldPassword, employee.password_hash)) {
      throw unprocessable('当前密码不正确', 'WRONG_OLD_PASSWORD');
    }

    const problem = passwordProblem(newPassword);
    if (problem) throw unprocessable(problem, 'WEAK_PASSWORD');
    if (oldPassword === newPassword) {
      throw unprocessable('新密码不能与当前密码相同', 'SAME_PASSWORD');
    }

    const newHash = hashPassword(newPassword);
    withTransaction(db, () => {
      db.prepare('UPDATE employees SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        newHash,
        toIso(),
        employee.id,
      );
      // 保留当前设备的登录状态，其他设备需要重新登录。
      db.prepare('DELETE FROM sessions WHERE subject_type = ? AND subject_id = ? AND token_hash != ?').run(
        'employee',
        employee.id,
        auth.tokenHash,
      );
    });

    return { changed: true };
  }

  /**
   * 更新顾客资料。只允许修改昵称、手机号、部门/工位，不允许改 id 等敏感字段。
   *
   * @param {{ type:string, id:number }} auth
   * @param {{ name?: string, phone?: string, department?: string }} body
   */
  function updateCustomerProfile(auth, body) {
    if (auth.type !== 'customer') throw forbidden();
    const current = db.prepare('SELECT * FROM customers WHERE id = ?').get(auth.id);
    if (!current) throw unauthorized();

    const next = {
      name: current.name,
      phone: current.phone,
      department: current.department,
    };

    if (body.name !== undefined) {
      if (typeof body.name !== 'string') throw unprocessable('昵称格式不正确', 'INVALID_NAME');
      const name = body.name.trim();
      if (name.length < 1 || name.length > 20) {
        throw unprocessable('昵称长度需要在 1 到 20 个字之间', 'INVALID_NAME');
      }
      next.name = name;
    }

    if (body.phone !== undefined) {
      if (typeof body.phone !== 'string') throw unprocessable('手机号格式不正确', 'INVALID_PHONE');
      const phone = body.phone.trim();
      if (phone && !MOBILE_PATTERN.test(phone)) {
        throw unprocessable('请填写正确的 11 位手机号，或留空', 'INVALID_PHONE');
      }
      next.phone = phone;
    }

    if (body.department !== undefined) {
      if (typeof body.department !== 'string') {
        throw unprocessable('部门/工位格式不正确', 'INVALID_DEPARTMENT');
      }
      const department = body.department.trim();
      if (department.length > 30) {
        throw unprocessable('部门/工位最多填写 30 个字', 'INVALID_DEPARTMENT');
      }
      next.department = department;
    }

    db.prepare(
      'UPDATE customers SET name = ?, phone = ?, department = ?, updated_at = ? WHERE id = ?',
    ).run(next.name, next.phone, next.department, toIso(), current.id);

    const updated = db.prepare('SELECT * FROM customers WHERE id = ?').get(current.id);
    return customerDto(updated);
  }

  /** 读取最新顾客资料。 */
  function getCustomer(auth) {
    const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(auth.id);
    if (!row) throw unauthorized();
    return customerDto(row);
  }

  /** 读取最新员工资料（不含密码摘要）。 */
  function getEmployee(auth) {
    const row = db.prepare('SELECT * FROM employees WHERE id = ? AND active = 1').get(auth.id);
    if (!row) throw unauthorized();
    return employeeDto(row);
  }

  return {
    authenticate,
    loginCustomerByDevice,
    loginCustomerByWechat,
    loginStaff,
    logout,
    changeStaffPassword,
    updateCustomerProfile,
    getCustomer,
    getEmployee,
  };
}
