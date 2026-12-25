/**
 * 统一的业务错误类型。
 *
 * 业务代码只需要 throw new AppError(状态码, 错误码, 给用户看的中文提示)，
 * 最外层 HTTP 层会自动把它转成 { ok: false, error: { code, message } }。
 * 这样路由代码不用重复写 try/catch，也不会把数据库细节泄露给客户端。
 */

export class AppError extends Error {
  /**
   * @param {number} status HTTP 状态码，例如 400、401、403、404、409、422、429、503
   * @param {string} code 机器可读的错误码，例如 ORDER_STATUS_CONFLICT
   * @param {string} message 可直接展示给用户的中文说明
   * @param {any} [details] 可选附加信息，例如剩余锁定秒数
   */
  constructor(status, code, message, details = null) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** 400：参数格式不正确。 */
export function badRequest(message, code = 'BAD_REQUEST') {
  return new AppError(400, code, message);
}

/** 401：未登录或登录已过期。 */
export function unauthorized(message = '请先登录后再操作', code = 'UNAUTHORIZED') {
  return new AppError(401, code, message);
}

/** 403：已登录但没有权限。 */
export function forbidden(message = '没有权限执行此操作', code = 'FORBIDDEN') {
  return new AppError(403, code, message);
}

/** 404：资源不存在。 */
export function notFound(message = '没有找到对应内容', code = 'NOT_FOUND') {
  return new AppError(404, code, message);
}

/** 409：当前状态不允许这个操作，例如重复打卡、重复接单。 */
export function conflict(message, code = 'CONFLICT') {
  return new AppError(409, code, message);
}

/** 422：参数能读懂，但不符合业务规则，例如手机号格式错误。 */
export function unprocessable(message, code = 'VALIDATION_FAILED') {
  return new AppError(422, code, message);
}
