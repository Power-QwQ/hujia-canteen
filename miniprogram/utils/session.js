/**
 * 登录状态与本机数据的本地存储。
 *
 * 设计要点：
 * 1. 顾客与员工两套会话分开保存。员工登录不会挤掉顾客点餐身份；
 * 2. 每次读取都会检查过期时间，过期视为未登录，页面会引导重新登录；
 * 3. 本文件不做任何网络请求，只负责安全地读写本地缓存。
 */

const config = require('../config/index');

/** 构造一个空的登录会话容器。 */
function emptySession() {
  return { customer: null, staff: null };
}

/** 把任意异常输入整理成标准会话结构，避免脏数据让页面崩溃。 */
function normalize(raw) {
  if (!raw || typeof raw !== 'object') return emptySession();
  return {
    customer: raw.customer && raw.customer.token ? raw.customer : null,
    staff: raw.staff && raw.staff.token ? raw.staff : null,
  };
}

/** 读取完整会话。读取失败或数据损坏时返回空会话。 */
function readSession() {
  try {
    return normalize(wx.getStorageSync(config.STORAGE_KEYS.SESSION));
  } catch (error) {
    console.warn('[session] 读取登录状态失败：', error && error.message);
    return emptySession();
  }
}

/** 写入完整会话（内部使用）。 */
function writeSession(data) {
  try {
    wx.setStorageSync(config.STORAGE_KEYS.SESSION, data);
  } catch (error) {
    console.warn('[session] 保存登录状态失败：', error && error.message);
  }
}

/** 判断一条会话是否仍然有效：必须有令牌，且未超过过期时间。 */
function isAlive(entry) {
  if (!entry || !entry.token) return false;
  if (!entry.expiresAt) return true;
  const expiresAt = Date.parse(entry.expiresAt);
  if (Number.isNaN(expiresAt)) return true;
  // 预留 15 秒余量，避免刚检查完就过期。
  return expiresAt > Date.now() + 15000;
}

/** 读取有效的顾客会话；过期返回 null。 */
function getCustomer() {
  const entry = readSession().customer;
  return isAlive(entry) ? entry : null;
}

/** 读取有效的员工会话；过期返回 null。 */
function getStaff() {
  const entry = readSession().staff;
  return isAlive(entry) ? entry : null;
}

/** 取得指定角色的令牌（customer 或 staff）。 */
function getToken(role) {
  const entry = role === 'staff' ? getStaff() : getCustomer();
  return entry ? entry.token : '';
}

/** 保存顾客登录结果（来自登录接口）。 */
function setCustomer(payload) {
  const data = readSession();
  data.customer = {
    token: payload.token,
    expiresAt: payload.expiresAt || '',
    user: payload.user || null,
  };
  writeSession(data);
  return data.customer;
}

/** 保存员工登录结果（来自登录接口）。 */
function setStaff(payload) {
  const data = readSession();
  data.staff = {
    token: payload.token,
    expiresAt: payload.expiresAt || '',
    user: payload.user || null,
  };
  writeSession(data);
  return data.staff;
}

/** 更新顾客本地资料（修改昵称后同步头像首字等展示信息）。 */
function updateCustomerUser(user) {
  const data = readSession();
  if (data.customer) {
    data.customer.user = user;
    writeSession(data);
  }
  return data.customer;
}

/** 清除指定角色的会话，另一个角色不受影响。 */
function clear(role) {
  const data = readSession();
  if (role === 'customer') data.customer = null;
  else if (role === 'staff') data.staff = null;
  else return emptySession();
  writeSession(data);
  return data;
}

/** 清空全部会话（保留设备号、购物车等本地数据）。 */
function clearAll() {
  writeSession(emptySession());
}

/** 生成随机字符串，用于设备号与订单请求号。 */
function randomString(length) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let index = 0; index < length; index += 1) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

/**
 * 取得本机匿名设备号；没有就生成一个并长期保存。
 * 顾客无需注册：同一台手机凭这个随机编号回到同一个账号。
 * 长度与字符范围符合后端校验（8-80 位字母、数字、下划线、连字符）。
 */
function getDeviceId() {
  try {
    let deviceId = wx.getStorageSync(config.STORAGE_KEYS.DEVICE_ID);
    if (typeof deviceId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(deviceId)) {
      return deviceId;
    }
    deviceId = 'hj-' + Date.now().toString(36) + '-' + randomString(14);
    wx.setStorageSync(config.STORAGE_KEYS.DEVICE_ID, deviceId);
    return deviceId;
  } catch (error) {
    // 存储不可用时退回临时设备号：本次会话仍可正常使用。
    console.warn('[session] 设备号读写失败，使用临时编号：', error && error.message);
    return 'hj-temp-' + Date.now().toString(36) + randomString(10);
  }
}

module.exports = {
  getCustomer,
  getStaff,
  getToken,
  setCustomer,
  setStaff,
  updateCustomerUser,
  clear,
  clearAll,
  getDeviceId,
  randomString,
};
