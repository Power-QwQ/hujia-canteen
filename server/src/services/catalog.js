/**
 * 菜单、取餐点与门店配置服务。
 *
 * 这一层只负责读取和整理数据，不处理 HTTP 请求，也不检查登录状态。
 * 以后接入后台管理系统（增删菜品、沽清、改价）时，可以在这里增加对应函数。
 */

import { isWechatLoginEnabled } from '../config.js';
import { businessDate, dayEndIso, dayStartIso, addMinutes } from '../time.js';
import { SEED_EMPLOYEES } from '../seed.js';

/** 菜品分类的展示顺序与中文说明。 */
export const MENU_CATEGORIES = [
  { key: 'set', label: '今日套餐', subtitle: '含米饭 + 今日例汤' },
  { key: 'dish', label: '单点热菜', subtitle: '现炒现做，可单独加菜' },
  { key: 'staple', label: '主食与汤饮', subtitle: '米饭不够？来份加餐' },
];

/** 把数据库里的菜品行转换成前端使用的结构。 */
export function dishDto(row) {
  let tags = [];
  try {
    const parsed = JSON.parse(row.tags || '[]');
    if (Array.isArray(parsed)) tags = parsed.filter((item) => typeof item === 'string');
  } catch {
    tags = [];
  }

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceCents: row.price_cents,
    originalPriceCents: row.original_price_cents ?? null,
    category: row.category,
    image: row.image,
    tags,
    isSignature: Boolean(row.is_signature),
    isSoldOut: Boolean(row.is_sold_out),
  };
}

/** 把取餐点行转换成前端使用的结构。 */
export function spotDto(row) {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    lat: Number(row.lat),
    lng: Number(row.lng),
    isKitchen: false,
  };
}

/**
 * 读取今日菜单。所有启用中的菜品按分类分组返回，并附带菜品列表方便购物车按 id 查找。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Date} [now]
 */
export function getTodayMenu(db, now = new Date()) {
  const rows = db
    .prepare('SELECT * FROM dishes WHERE active = 1 ORDER BY sort_order ASC, id ASC')
    .all();
  const dishes = rows.map(dishDto);
  const date = businessDate(now);

  const categories = MENU_CATEGORIES.map((category) => ({
    ...category,
    dishes: dishes.filter((dish) => dish.category === category.key),
  })).filter((category) => category.dishes.length > 0);

  return {
    date,
    slogan: '现炒现做，热乎饭送到岗',
    serviceHours: '每日 10:30 - 13:30 接单',
    dishes,
    categories,
  };
}

/**
 * 读取园区配置：门店名、后厨位置、取餐点列表、功能开关。
 * 这是公开接口，不包含任何密钥。
 */
export function getPublicConfig(db, config, now = new Date()) {
  const spots = db
    .prepare('SELECT * FROM delivery_spots WHERE active = 1 ORDER BY sort_order ASC, id ASC')
    .all()
    .map(spotDto);

  return {
    campusName: config.campusName,
    kitchen: {
      name: config.kitchen.name,
      address: config.kitchen.address,
      lat: Number(config.kitchen.lat),
      lng: Number(config.kitchen.lng),
      isKitchen: true,
    },
    spots,
    serviceHours: '每日 10:30 - 13:30 接单',
    payment: {
      method: 'offline',
      label: '到点线下结算',
      note: '小程序不收取在线支付，取餐时请按订单金额线下结算。',
    },
    features: {
      wechatLogin: isWechatLoginEnabled(config),
    },
    // 演示模式提示（默认关闭）。只有在 server/.env 中显式设置 DEMO_HINTS=true 时，
    // 才会把种子员工账号和初始密码返回给登录页，方便验收时直接试用员工端。
    // 正式上线前请关闭 DEMO_HINTS 并修改所有员工的初始密码。
    demo: config.demoHints
      ? {
          staff: SEED_EMPLOYEES.map((employee) => ({
            employeeNo: employee.employeeNo,
            name: employee.name,
            role: employee.role,
            roleLabel: employee.title,
            password: config.initialStaffPassword,
          })),
        }
      : null,
    etaRules: {
      pendingMinutes: config.etaPendingMinutes,
      preparingMinutes: config.etaPreparingMinutes,
      deliveringMinutes: config.etaDeliveringMinutes,
    },
    today: businessDate(now),
    version: config.version,
  };
}

/** 查询某个营业日的订单数量区间，供统计和测试使用。 */
export function todayRange(now = new Date()) {
  const date = businessDate(now);
  return { date, startIso: dayStartIso(date), endIso: dayEndIso(date) };
}

/** 根据时间规则计算订单预计送达时间。 */
export function estimateArrival(baseTime, minutes) {
  return addMinutes(baseTime, minutes);
}
