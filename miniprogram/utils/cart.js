/**
 * “餐盘”（购物车）本地存储与计算。
 *
 * 餐盘只保存在手机上，不占用后端资源；真正下单时由后端的今日菜单重新核对
 * 菜品是否上架、是否售罄、价格是否变化，并重新计算金额。
 * 因此这里存的是 { 菜品id: 数量 } 这样最简单的结构。
 */

const config = require('../config/index');

/** 读取餐盘，自动丢弃不合法的键值。 */
function read() {
  try {
    const raw = wx.getStorageSync(config.STORAGE_KEYS.CART);
    if (!raw || typeof raw !== 'object') return {};
    const result = {};
    Object.keys(raw).forEach((key) => {
      const dishId = Number(key);
      const quantity = Math.floor(Number(raw[key]));
      if (Number.isInteger(dishId) && dishId > 0 && Number.isInteger(quantity) && quantity > 0) {
        result[dishId] = Math.min(quantity, config.CART_MAX_PER_DISH);
      }
    });
    return result;
  } catch (error) {
    console.warn('[cart] 读取餐盘失败：', error && error.message);
    return {};
  }
}

/** 写回餐盘（内部使用）。 */
function write(cart) {
  try {
    wx.setStorageSync(config.STORAGE_KEYS.CART, cart);
  } catch (error) {
    console.warn('[cart] 保存餐盘失败：', error && error.message);
  }
}

/**
 * 增减某道菜的数量。
 * @returns {{cart: object, quantity: number, limited: boolean}}
 *          limited=true 表示已达单道菜上限，界面据此给出提示。
 */
function adjust(dishId, delta) {
  const cart = read();
  const current = cart[dishId] || 0;
  const next = current + delta;
  if (next > config.CART_MAX_PER_DISH) {
    return { cart, quantity: current, limited: true };
  }
  if (next <= 0) delete cart[dishId];
  else cart[dishId] = next;
  write(cart);
  return { cart, quantity: Math.max(next, 0), limited: false };
}

/** 清空餐盘。 */
function clear() {
  write({});
}

/** 从餐盘中移除若干菜品（下单成功后只清理本单已点的部分）。 */
function removeMany(dishIds) {
  const cart = read();
  (dishIds || []).forEach((dishId) => {
    delete cart[dishId];
  });
  write(cart);
  return cart;
}

/**
 * 用一份订单里的菜品替换餐盘，供“再来一单”使用。
 * 同一菜品出现多次时合并数量，并遵守单道菜上限。
 */
function replaceWith(items) {
  const cart = {};
  (items || []).forEach((item) => {
    const dishId = Number(item.dishId);
    const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
    if (!Number.isInteger(dishId) || dishId <= 0) return;
    cart[dishId] = Math.min(config.CART_MAX_PER_DISH, (cart[dishId] || 0) + quantity);
  });
  write(cart);
  return cart;
}

/**
 * 把餐盘与最新菜单合并成界面可直接使用的数据。
 * 已下架或已售罄的菜品不会进入结果，也不计入件数与合计。
 * 遍历菜单顺序输出，保证加菜顺序稳定、与菜单展示一致。
 *
 * @param {object} cart { 菜品id: 数量 }
 * @param {Array} dishes 今日菜单里的全部菜品
 * @returns {{entries: Array, count: number, totalCents: number}}
 */
function buildView(cart, dishes) {
  const entries = [];
  let count = 0;
  let totalCents = 0;
  (dishes || []).forEach((dish) => {
    const quantity = cart[dish.id] || 0;
    if (!dish || dish.isSoldOut || quantity <= 0) return;
    const subtotalCents = dish.priceCents * quantity;
    entries.push({ dish, dishId: dish.id, quantity, subtotalCents });
    count += quantity;
    totalCents += subtotalCents;
  });
  return { entries, count, totalCents };
}

module.exports = {
  read,
  adjust,
  clear,
  removeMany,
  replaceWith,
  buildView,
};
