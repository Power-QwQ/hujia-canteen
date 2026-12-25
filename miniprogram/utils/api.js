/**
 * 后端接口清单（按业务分组）。
 *
 * 页面只调用这里的函数，不直接写 URL。以后后端接口路径或字段调整时，
 * 只需要修改本文件，页面代码不用动。每个函数的返回值已经是响应里的 data。
 */

const { request } = require('./request');
const { customerRequest } = require('./auth');

/** 把查询参数对象拼成 ?a=1&b=2；值为空的键会跳过。 */
function buildQuery(params) {
  const source = params || {};
  const parts = [];
  Object.keys(source).forEach((key) => {
    const value = source[key];
    if (value !== undefined && value !== null && value !== '') {
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
    }
  });
  return parts.length ? '?' + parts.join('&') : '';
}

/** 员工身份请求的快捷方法。 */
function staffRequest(path, method, data) {
  return request({ path, method: method || 'GET', data: data || {}, auth: 'staff' });
}

module.exports = {
  // ===================== 公开接口（无需登录） =====================
  /** 门店配置、取餐点、预计送达规则、演示提示。 */
  getConfig() {
    return request({ path: '/api/config', auth: false });
  },
  /** 今日菜单与分类。 */
  getMenu() {
    return request({ path: '/api/menu', auth: false });
  },

  // ===================== 顾客接口 =====================
  /** 读取顾客资料。 */
  getCustomerMe() {
    return customerRequest('/api/customer/me', { method: 'GET' });
  },
  /** 修改顾客资料：name / phone / department 任选其一或多项。 */
  updateCustomerProfile(payload) {
    return customerRequest('/api/customer/me', { method: 'PUT', data: payload });
  },
  /** 顾客首页概况：未读消息数、进行中的订单。 */
  getCustomerOverview() {
    return customerRequest('/api/customer/overview', { method: 'GET' });
  },
  /** 提交订单。服务端会重新核价、校验售罄，并按 requestId 保证不会重复下单。 */
  createOrder(payload) {
    return customerRequest('/api/orders', { method: 'POST', data: payload });
  },
  /** 顾客订单列表。status 支持 all / active / completed / cancelled。 */
  getOrders(params) {
    return customerRequest('/api/orders' + buildQuery(params), { method: 'GET' });
  },
  /** 订单详情。 */
  getOrder(orderId) {
    return customerRequest('/api/orders/' + orderId, { method: 'GET' });
  },
  /** 顾客确认用餐完成（仅已送达订单可用）。 */
  completeOrder(orderId) {
    return customerRequest('/api/orders/' + orderId + '/complete', { method: 'POST', data: {} });
  },
  /** 顾客取消订单（仅待接单状态可自助取消）。 */
  cancelOrder(orderId) {
    return customerRequest('/api/orders/' + orderId + '/cancel', { method: 'POST', data: {} });
  },
  /** 消息中心：订单通知 + 食堂公告 + 未读数。 */
  getMessages() {
    return customerRequest('/api/messages', { method: 'GET' });
  },
  /** 标记通知已读。ids 不传表示全部已读。 */
  markMessagesRead(ids) {
    const payload = ids ? { ids } : {};
    return customerRequest('/api/messages/read', { method: 'POST', data: payload });
  },

  // ===================== 员工接口 =====================
  /** 当前员工资料与今日考勤。 */
  getStaffMe() {
    return staffRequest('/api/staff/me', 'GET');
  },
  /** 工作台概况：今日订单统计、待处理数量、今日考勤。 */
  getStaffOverview() {
    return staffRequest('/api/staff/overview', 'GET');
  },
  /** 员工订单列表。scope: active（所有未结束订单）/ today（今日全部）/ history（今日已结束）。 */
  getStaffOrders(params) {
    return staffRequest('/api/staff/orders' + buildQuery(params), 'GET');
  },
  /** 后厨或店长接单：pending → preparing。 */
  acceptOrder(orderId) {
    return staffRequest('/api/staff/orders/' + orderId + '/accept', 'POST', {});
  },
  /** 配送员或店长开始配送：preparing → delivering。 */
  dispatchOrder(orderId) {
    return staffRequest('/api/staff/orders/' + orderId + '/dispatch', 'POST', {});
  },
  /** 配送员本人或店长确认送达：delivering → delivered。 */
  arriveOrder(orderId) {
    return staffRequest('/api/staff/orders/' + orderId + '/arrive', 'POST', {});
  },
  /** 店长取消订单（待接单或备餐中），必须填写原因。 */
  cancelOrderByStaff(orderId, reason) {
    return staffRequest('/api/staff/orders/' + orderId + '/cancel', 'POST', { reason });
  },
  /** 考勤历史与汇总。 */
  getAttendance(params) {
    return staffRequest('/api/staff/attendance' + buildQuery(params), 'GET');
  },
  /** 上班打卡。 */
  clockIn() {
    return staffRequest('/api/staff/attendance/clock-in', 'POST', {});
  },
  /** 下班打卡。 */
  clockOut() {
    return staffRequest('/api/staff/attendance/clock-out', 'POST', {});
  },
  /** 员工修改密码；成功后该员工在其他设备上的登录会失效。 */
  changeStaffPassword(payload) {
    return staffRequest('/api/staff/password', 'PUT', payload);
  },
  /** 退出登录，让当前令牌立即失效。 */
  logout() {
    return request({ path: '/api/auth/logout', method: 'POST', data: {}, auth: 'staff' });
  },
};
