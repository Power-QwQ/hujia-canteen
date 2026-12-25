/**
 * 登录相关的业务封装：顾客静默登录、员工账号密码登录、退出员工账号。
 *
 * 页面不直接拼登录接口，而是调用这里的函数，保证“令牌怎么存、什么时候重试”
 * 只有一处逻辑，日后接入真正的微信一键登录时也只需要改这里。
 */

const config = require('../config/index');
const session = require('./session');
const { request } = require('./request');

/** 防止首页与其它页面同时触发两次顾客登录。 */
let loginPromise = null;

/**
 * 确保当前设备已经有一个有效的顾客账号。
 * 如果本地没有会话（首次打开、被清理或已过期），就用设备号静默登录/注册。
 *
 * @param {boolean} [force] 传 true 时忽略本地会话，强制重新登录
 * @returns {Promise<object>} 含 token、expiresAt、user 的顾客会话
 */
function ensureCustomerSession(force) {
  const existing = session.getCustomer();
  if (!force && existing) return Promise.resolve(existing);
  if (loginPromise) return loginPromise;

  loginPromise = request({
    path: '/api/auth/customer/login',
    method: 'POST',
    data: { deviceId: session.getDeviceId() },
    auth: false,
  })
    .then((data) => {
      loginPromise = null;
      session.setCustomer(data);
      return session.getCustomer();
    })
    .catch((error) => {
      loginPromise = null;
      throw error;
    });
  return loginPromise;
}

/**
 * 以顾客身份发起请求。令牌在服务端过期时自动重新登录一次并重试，
 * 页面无需自己处理“登录过期”这种细节。
 *
 * @param {string} path 接口路径
 * @param {object} [options] method、data 等，与 request 一致
 */
async function customerRequest(path, options) {
  const settings = Object.assign({}, options || {}, { path, auth: 'customer' });
  await ensureCustomerSession();
  try {
    return await request(settings);
  } catch (error) {
    if (error && error.status === 401) {
      await ensureCustomerSession(true);
      return request(settings);
    }
    throw error;
  }
}

/**
 * 员工用“工号 + 密码”登录。成功后员工会话立即保存，顾客会话保持不变。
 * 失败时把后端的提示原样抛出（例如工号或密码不正确、尝试过多请稍后再试）。
 */
async function loginStaff(employeeNo, password) {
  const data = await request({
    path: '/api/auth/staff/login',
    method: 'POST',
    data: { employeeNo: String(employeeNo || '').trim(), password: String(password || '') },
    auth: false,
  });
  session.setStaff(data);
  return data;
}

/**
 * 退出员工账号：先通知后端注销令牌，再清除本地员工会话。
 * 即使网络失败也一定清除本地登录态，避免员工在共用手机上无法退出。
 * 顾客会话完全不受影响，退出后仍然可以继续点餐。
 */
async function logoutStaff() {
  const token = session.getToken('staff');
  try {
    if (token) {
      await request({ path: '/api/auth/logout', method: 'POST', data: {}, auth: 'staff' });
    }
  } catch (error) {
    console.warn('[auth] 通知后端退出失败，仍清除本地员工登录态：', error && error.message);
  } finally {
    session.clear('staff');
  }
}

/** 读取当前员工信息；未登录返回 null。 */
function getStaffUser() {
  const staff = session.getStaff();
  return staff ? staff.user : null;
}

module.exports = {
  ensureCustomerSession,
  customerRequest,
  loginStaff,
  logoutStaff,
  getStaffUser,
  API_BASE_URL: config.API_BASE_URL,
};
