/**
 * 网络请求统一封装。
 *
 * 所有页面都通过这里访问后端，好处是：
 * - 自动拼接后端地址、带上对应角色的登录令牌；
 * - 统一解析后端 { ok, data } / { ok, error } 结构，抛出带 code、status 的错误；
 * - 令牌失效（401）时只清理对应角色的登录态，不会误伤另一套身份；
 * - 网络失败时给出看得懂的中文提示，而不是一串英文错误码。
 */

const config = require('../config/index');
const session = require('./session');

/** 业务错误对象：页面可通过 error.message 显示提示，通过 error.code 做分支处理。 */
class ApiError extends Error {
  constructor(message, code, status, details) {
    super(message);
    this.name = 'ApiError';
    this.code = code || 'UNKNOWN_ERROR';
    this.status = status || 0;
    this.details = details || null;
  }
}

/** 网络层失败时，把微信的英文 errMsg 转成用户能理解的提示。 */
function networkMessage(rawMessage) {
  const text = String(rawMessage || '');
  if (text.indexOf('timeout') >= 0) return '网络有点慢，请稍后重试';
  return '连接不上食堂服务，请检查手机与电脑是否在同一无线网络，并确认后端已启动';
}

/**
 * 发起一次接口请求。
 *
 * @param {object} options
 * @param {string} options.path 以 /api 开头的接口路径
 * @param {string} [options.method] 请求方法，默认 GET
 * @param {object} [options.data] 请求体或查询参数
 * @param {false|'customer'|'staff'} [options.auth] 使用哪套令牌，false 表示公开接口
 * @returns {Promise<any>} 成功时直接返回响应里的 data
 */
function request(options) {
  const settings = options || {};
  const method = (settings.method || 'GET').toUpperCase();
  const authRole = settings.auth || false;

  return new Promise((resolve, reject) => {
    const header = { 'Content-Type': 'application/json' };
    if (authRole) {
      const token = session.getToken(authRole);
      if (token) header.Authorization = 'Bearer ' + token;
    }

    wx.request({
      url: config.API_BASE_URL + settings.path,
      method,
      data: settings.data === undefined ? {} : settings.data,
      header,
      timeout: settings.timeout || config.REQUEST_TIMEOUT,
      success(response) {
        const status = response.statusCode;
        // 后端始终返回 application/json；少数环境会以字符串形式交给小程序，这里做兼容。
        let body = response.data;
        if (typeof body === 'string') {
          try {
            body = JSON.parse(body);
          } catch (error) {
            body = null;
          }
        }

        if (status >= 200 && status < 300 && body && body.ok === true) {
          resolve(body.data);
          return;
        }

        const errorInfo = body && body.error ? body.error : {};
        const message =
          errorInfo.message ||
          (status === 0 ? '无法连接服务' : '服务暂时不可用（' + status + '）');
        const apiError = new ApiError(message, errorInfo.code, status, errorInfo.details);

        // 登录过期或令牌被注销：只清除对应角色，让页面引导重新登录。
        if (status === 401 && authRole) {
          session.clear(authRole);
        }
        reject(apiError);
      },
      fail(rawError) {
        const rawMessage = rawError && rawError.errMsg ? rawError.errMsg : '';
        reject(new ApiError(networkMessage(rawMessage), 'NETWORK_ERROR', 0, null));
      },
    });
  });
}

module.exports = { request, ApiError };
