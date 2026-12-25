/**
 * 订单服务：下单、状态流转、历史查询与员工看板。
 *
 * 订单状态机（单向，不允许跳步或回退）：
 *
 *   pending(待接单) --后厨/店长接单--> preparing(备餐中)
 *   preparing --配送员/店长开始配送--> delivering(配送中)
 *   delivering --配送员/店长确认送达--> delivered(已送达)
 *   delivered --下单顾客确认用餐完成--> completed(已完成)
 *
 *   pending --顾客本人取消--> cancelled(已取消)
 *   pending / preparing --店长取消--> cancelled(已取消)
 *
 * 每一次状态变化都会写一条 order_events（给顾客看流程）和一条 notifications（消息中心），
 * 而且全部放在同一个数据库事务里，保证不会出现“状态变了但顾客没收到通知”的半成品。
 */

import { randomInt } from 'node:crypto';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';
import { addMinutes, businessDate, dayEndIso, dayStartIso } from '../time.js';
import { withTransaction } from '../db.js';

/** 订单状态对应的中文名称。 */
export const STATUS_LABELS = {
  pending: '待接单',
  preparing: '备餐中',
  delivering: '配送中',
  delivered: '已送达',
  completed: '已完成',
  cancelled: '已取消',
};

/** 所有合法状态，顺序即业务流转顺序。 */
export const ALL_STATUSES = Object.keys(STATUS_LABELS);

/** 仍在履约中的状态（含已送达但顾客尚未确认完成）。 */
export const ACTIVE_STATUSES = ['pending', 'preparing', 'delivering', 'delivered'];

const MOBILE_PATTERN = /^1[3-9]\d{9}$/;
const MAX_ORDER_ITEMS_QUANTITY = 30;
const MAX_ITEMS_DISTINCT = 20;

/** 把订单明细行转成前端结构。 */
function orderItemDto(row) {
  return {
    id: row.id,
    dishId: row.dish_id,
    dishName: row.dish_name,
    dishImage: row.dish_image,
    unitPriceCents: row.unit_price_cents,
    quantity: row.quantity,
    subtotalCents: row.subtotal_cents,
  };
}

/** 把订单事件行转成前端结构。 */
function orderEventDto(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    detail: row.detail,
    actorType: row.actor_type,
    actorName: row.actor_name,
    createdAt: row.created_at,
  };
}

/**
 * 计算订单当前还剩多少分钟送达。
 * 未完成订单按“预计送达时间 - 当前时间”向上取整；已送达或已结束返回 0 或 null。
 */
function computeEtaMinutes(row, now) {
  if (row.status === 'delivered') return 0;
  if (!['pending', 'preparing', 'delivering'].includes(row.status)) return null;
  const diff = Date.parse(row.estimated_arrival_at) - now.getTime();
  return Math.max(0, Math.ceil(diff / 60000));
}

/**
 * 把订单主表行转换成 API 返回结构。
 *
 * @param {object} row orders 表的一行
 * @param {object[]} itemRows order_items 表的行
 * @param {Date} now 当前时间，用于计算 ETA
 * @param {object[]|null} eventRows 可选的事件列表；列表接口不需要事件
 */
function buildOrderDto(row, itemRows, now, eventRows = null) {
  const items = itemRows.map(orderItemDto);
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

  const dto = {
    id: row.id,
    orderNo: row.order_no,
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] || row.status,
    itemCount,
    items,
    itemsTotalCents: row.items_total_cents,
    deliveryFeeCents: row.delivery_fee_cents,
    totalCents: row.total_cents,
    paymentMethod: row.payment_method,
    paymentLabel: '到点线下结算',
    spot: {
      id: row.spot_id,
      name: row.spot_name,
      address: row.spot_address,
      lat: Number(row.spot_lat),
      lng: Number(row.spot_lng),
    },
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    remark: row.remark || '',
    rider: row.rider_id
      ? { id: row.rider_id, name: row.rider_name, phone: row.rider_phone || '' }
      : null,
    placedAt: row.placed_at,
    acceptedAt: row.accepted_at || null,
    dispatchedAt: row.dispatched_at || null,
    deliveredAt: row.delivered_at || null,
    completedAt: row.completed_at || null,
    cancelledAt: row.cancelled_at || null,
    cancelReason: row.cancel_reason || '',
    estimatedArrivalAt: row.estimated_arrival_at,
    etaMinutes: computeEtaMinutes(row, now),
    updatedAt: row.updated_at,
  };

  if (eventRows) {
    dto.events = eventRows.map(orderEventDto);
  }

  return dto;
}

/** 查询若干订单的明细，返回 Map<订单 id, 明细数组>，避免逐条查询造成 N+1。 */
function loadItemsForOrders(db, orderIds) {
  const map = new Map();
  if (orderIds.length === 0) return map;

  const placeholders = orderIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders}) ORDER BY id ASC`)
    .all(...orderIds);

  for (const row of rows) {
    if (!map.has(row.order_id)) map.set(row.order_id, []);
    map.get(row.order_id).push(row);
  }
  return map;
}

/**
 * 读取订单完整详情（包含菜品、进度事件）。
 * 调用方必须已经确认当前用户有权查看该订单。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} orderId
 * @param {Date} [now]
 */
export function loadOrderDetail(db, orderId, now = new Date()) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!row) throw notFound('订单不存在或已被删除', 'ORDER_NOT_FOUND');

  const itemRows = db
    .prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC')
    .all(orderId);
  const eventRows = db
    .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at ASC, id ASC')
    .all(orderId);

  return buildOrderDto(row, itemRows, now, eventRows);
}

/** 内部工具：写一条订单进度事件，并按需生成顾客通知。 */
function addEvent(
  db,
  {
    orderId,
    customerId,
    type,
    title,
    detail,
    actorType = 'system',
    actorName = '系统',
    nowIso,
    notify = true,
    markRead = false,
    notificationTitle = title,
    notificationContent = detail,
  },
) {
  db.prepare(
    `INSERT INTO order_events (order_id, type, title, detail, actor_type, actor_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(orderId, type, title, detail, actorType, actorName, nowIso);

  if (notify && customerId) {
    db.prepare(
      `INSERT INTO notifications (customer_id, order_id, event_type, title, content, created_at, read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      customerId,
      orderId,
      type,
      notificationTitle,
      notificationContent,
      nowIso,
      markRead ? nowIso : null,
    );
  }
}

/** 生成不重复的订单号：HJ + 营业日 YYYYMMDD + 4 位随机序号。 */
function generateOrderNo(db, now) {
  const datePart = businessDate(now).replace(/-/g, '');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = `HJ${datePart}${randomInt(1000, 10000)}`;
    const exists = db.prepare('SELECT 1 AS found FROM orders WHERE order_no = ?').get(candidate);
    if (!exists) return candidate;
  }
  throw new Error('无法生成唯一订单号，请稍后重试');
}

/** 校验并整理下单请求中的商品列表，合并相同菜品。 */
function normalizeItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw unprocessable('请先选择要点的菜品', 'EMPTY_ORDER');
  }
  if (rawItems.length > 50) {
    throw unprocessable('单次下单的菜品条目过多', 'TOO_MANY_ITEMS');
  }

  /** @type {Map<number, number>} dishId -> quantity */
  const merged = new Map();
  for (const raw of rawItems) {
    const dishId = Number(raw?.dishId);
    const quantity = Number(raw?.quantity);
    if (!Number.isInteger(dishId) || dishId <= 0) {
      throw unprocessable('菜品参数不正确，请刷新菜单后重试', 'INVALID_DISH');
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      throw unprocessable('单个菜品一次最多点 20 份', 'INVALID_QUANTITY');
    }
    merged.set(dishId, (merged.get(dishId) || 0) + quantity);
  }

  if (merged.size > MAX_ITEMS_DISTINCT) {
    throw unprocessable('单次下单的菜品种类过多', 'TOO_MANY_ITEMS');
  }
  const totalQuantity = [...merged.values()].reduce((sum, value) => sum + value, 0);
  if (totalQuantity > MAX_ORDER_ITEMS_QUANTITY) {
    throw unprocessable(`单次下单最多 ${MAX_ORDER_ITEMS_QUANTITY} 份，请分次下单`, 'TOO_MANY_ITEMS');
  }

  return [...merged.entries()].map(([dishId, quantity]) => ({ dishId, quantity }));
}

/**
 * 创建订单。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} config 应用配置（ETA 规则）
 * @param {{ id:number, name:string }} customer 当前顾客
 * @param {object} payload 请求体
 * @param {Date} [now]
 * @returns {{ order: object, idempotent: boolean }}
 */
export function createOrder(db, config, customer, payload, now = new Date()) {
  const body = payload && typeof payload === 'object' ? payload : {};
  const wantedItems = normalizeItems(body.items);

  // 取餐点
  const spotId = Number(body.spotId);
  const spot = Number.isInteger(spotId)
    ? db.prepare('SELECT * FROM delivery_spots WHERE id = ? AND active = 1').get(spotId)
    : null;
  if (!spot) {
    throw unprocessable('请选择有效的取餐点', 'INVALID_SPOT');
  }

  // 联系人信息
  const contactName = typeof body.contactName === 'string' ? body.contactName.trim() : '';
  if (contactName.length < 1 || contactName.length > 20) {
    throw unprocessable('请填写取餐人姓名（1-20 个字）', 'INVALID_CONTACT_NAME');
  }
  const contactPhone = typeof body.contactPhone === 'string' ? body.contactPhone.trim() : '';
  if (!MOBILE_PATTERN.test(contactPhone)) {
    throw unprocessable('请填写正确的 11 位手机号，方便骑手送达时联系你', 'INVALID_CONTACT_PHONE');
  }
  const remark = typeof body.remark === 'string' ? body.remark.trim() : '';
  if (remark.length > 100) {
    throw unprocessable('备注最多填写 100 个字', 'REMARK_TOO_LONG');
  }

  // 请求号用于防重复提交：同一顾客 + 同一 requestId 只会生成一张订单。
  let requestId = null;
  if (body.requestId !== undefined && body.requestId !== null && body.requestId !== '') {
    if (typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.requestId)) {
      throw unprocessable('请求标识格式不正确', 'INVALID_REQUEST_ID');
    }
    requestId = body.requestId;
  }

  const nowIso = now.toISOString();

  const result = withTransaction(db, () => {
    if (requestId) {
      const existing = db
        .prepare('SELECT id FROM orders WHERE customer_id = ? AND request_id = ?')
        .get(customer.id, requestId);
      if (existing) {
        return { orderId: existing.id, idempotent: true, orderNo: null };
      }
    }

    // 逐一检查菜品：必须存在、上架、未售罄。价格完全以数据库为准，不信任客户端传来的金额。
    const orderLines = [];
    let itemsTotalCents = 0;
    for (const wanted of wantedItems) {
      const dish = db.prepare('SELECT * FROM dishes WHERE id = ?').get(wanted.dishId);
      if (!dish || !dish.active) {
        throw unprocessable('有菜品已下架，请刷新菜单后重新选择', 'DISH_UNAVAILABLE');
      }
      if (dish.is_sold_out) {
        throw conflict(`「${dish.name}」已售罄，请更换其他菜品`, 'DISH_SOLD_OUT');
      }
      const subtotalCents = dish.price_cents * wanted.quantity;
      itemsTotalCents += subtotalCents;
      orderLines.push({
        dishId: dish.id,
        name: dish.name,
        image: dish.image,
        unitPriceCents: dish.price_cents,
        quantity: wanted.quantity,
        subtotalCents,
      });
    }

    const deliveryFeeCents = 0;
    const totalCents = itemsTotalCents + deliveryFeeCents;
    const orderNo = generateOrderNo(db, now);
    const estimatedArrivalAt = addMinutes(now, config.etaPendingMinutes);

    const insertResult = db
      .prepare(
        `INSERT INTO orders
           (order_no, customer_id, spot_id, spot_name, spot_address, spot_lat, spot_lng,
            contact_name, contact_phone, remark, status, payment_method,
            items_total_cents, delivery_fee_cents, total_cents, estimated_arrival_at,
            placed_at, updated_at, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'offline', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        orderNo,
        customer.id,
        spot.id,
        spot.name,
        spot.address,
        spot.lat,
        spot.lng,
        contactName,
        contactPhone,
        remark,
        itemsTotalCents,
        deliveryFeeCents,
        totalCents,
        estimatedArrivalAt,
        nowIso,
        nowIso,
        requestId,
      );

    const orderId = Number(insertResult.lastInsertRowid);

    const insertItem = db.prepare(
      `INSERT INTO order_items
         (order_id, dish_id, dish_name, dish_image, unit_price_cents, quantity, subtotal_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const line of orderLines) {
      insertItem.run(
        orderId,
        line.dishId,
        line.name,
        line.image,
        line.unitPriceCents,
        line.quantity,
        line.subtotalCents,
      );
    }

    addEvent(db, {
      orderId,
      customerId: customer.id,
      type: 'placed',
      title: '订单已提交',
      detail: `已下单至「${spot.name}」，正在等待后厨接单。`,
      actorType: 'customer',
      actorName: customer.name,
      nowIso,
      notify: true,
      markRead: true,
      notificationTitle: '订单已提交',
      notificationContent: `订单 ${orderNo} 已提交至「${spot.name}」，后厨接单后会第一时间通知你。`,
    });

    return { orderId, idempotent: false, orderNo };
  });

  return {
    order: loadOrderDetail(db, result.orderId, now),
    idempotent: result.idempotent,
  };
}

/** 顾客查看自己的订单详情。别人的订单一律返回“不存在”，避免泄露订单是否存在。 */
export function getCustomerOrder(db, customerId, orderId, now = new Date()) {
  const row = db.prepare('SELECT customer_id FROM orders WHERE id = ?').get(orderId);
  if (!row || row.customer_id !== customerId) {
    throw notFound('订单不存在', 'ORDER_NOT_FOUND');
  }
  return loadOrderDetail(db, orderId, now);
}

/** 员工查看任意订单详情。 */
export function getStaffOrder(db, orderId, now = new Date()) {
  return loadOrderDetail(db, orderId, now);
}

/**
 * 顾客订单历史。
 * status 支持 all、active 或某个具体状态；分页使用 limit / offset。
 */
export function listCustomerOrders(
  db,
  customerId,
  { status = 'all', limit = 20, offset = 0 } = {},
  now = new Date(),
) {
  const safeLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 20));
  const safeOffset = Math.min(10000, Math.max(0, Number.parseInt(offset, 10) || 0));

  const where = ['customer_id = ?'];
  const params = [customerId];

  if (status === 'active') {
    where.push(`status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`);
    params.push(...ACTIVE_STATUSES);
  } else if (status && status !== 'all') {
    if (!ALL_STATUSES.includes(status)) {
      throw unprocessable('订单状态筛选参数不正确', 'INVALID_STATUS_FILTER');
    }
    where.push('status = ?');
    params.push(status);
  }

  const whereSql = where.join(' AND ');
  const total = db
    .prepare(`SELECT COUNT(*) AS count FROM orders WHERE ${whereSql}`)
    .get(...params).count;

  const rows = db
    .prepare(
      `SELECT * FROM orders WHERE ${whereSql}
       ORDER BY placed_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, safeLimit, safeOffset);

  const itemsMap = loadItemsForOrders(db, rows.map((row) => row.id));
  const items = rows.map((row) => buildOrderDto(row, itemsMap.get(row.id) || [], now));

  return { items, total, limit: safeLimit, offset: safeOffset };
}

/**
 * 员工订单列表。
 *
 * scope 说明：
 * - active：所有尚未结束的订单（待接单/备餐中/配送中/已送达），用于工作台实时处理；
 * - history：已完成或已取消的订单，默认只查今天；
 * - today：今天下的全部订单（默认）；
 * - statusList：直接指定状态数组，优先级最高。
 */
export function listStaffOrders(
  db,
  { scope = 'today', statusList = null, limit = 50 } = {},
  now = new Date(),
) {
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 50));
  const where = [];
  const params = [];

  if (Array.isArray(statusList) && statusList.length > 0) {
    for (const status of statusList) {
      if (!ALL_STATUSES.includes(status)) {
        throw unprocessable('订单状态筛选参数不正确', 'INVALID_STATUS_FILTER');
      }
    }
    where.push(`status IN (${statusList.map(() => '?').join(',')})`);
    params.push(...statusList);
  } else if (scope === 'active') {
    where.push(`status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`);
    params.push(...ACTIVE_STATUSES);
  } else if (scope === 'history') {
    where.push(`status IN ('completed', 'cancelled')`);
  } else if (scope === 'today') {
    // 不加状态条件，下面的日期条件会限制为今天。
  } else {
    throw unprocessable('订单范围参数不正确', 'INVALID_SCOPE');
  }

  // active 视图关注的是“现在要处理的单”，可能包含昨天下的、仍未完成的订单，因此不加日期限制。
  const onlyActiveView =
    (Array.isArray(statusList) && statusList.length > 0) || scope === 'active';
  if (!onlyActiveView) {
    const date = businessDate(now);
    where.push('placed_at >= ? AND placed_at < ?');
    params.push(dayStartIso(date), dayEndIso(date));
  }

  const whereSql = where.length > 0 ? where.join(' AND ') : '1 = 1';
  const rows = db
    .prepare(
      `SELECT * FROM orders WHERE ${whereSql}
       ORDER BY placed_at DESC, id DESC LIMIT ?`,
    )
    .all(...params, safeLimit);

  const itemsMap = loadItemsForOrders(db, rows.map((row) => row.id));
  return rows.map((row) => buildOrderDto(row, itemsMap.get(row.id) || [], now));
}

/**
 * 员工工作台概览：今日各状态订单数量与金额。
 * 金额只统计未取消订单，展示在员工端仅作经营参考，不涉及财务入账。
 */
export function getStaffOverview(db, now = new Date()) {
  const date = businessDate(now);
  const rows = db
    .prepare(
      `SELECT status, COUNT(*) AS count, COALESCE(SUM(total_cents), 0) AS amount
       FROM orders WHERE placed_at >= ? AND placed_at < ? GROUP BY status`,
    )
    .all(dayStartIso(date), dayEndIso(date));

  const counts = {};
  for (const status of ALL_STATUSES) counts[status] = 0;

  let total = 0;
  let revenueCents = 0;
  for (const row of rows) {
    counts[row.status] = row.count;
    total += row.count;
    if (row.status !== 'cancelled') revenueCents += Number(row.amount);
  }

  return {
    date,
    total,
    revenueCents,
    counts,
    pendingCount: counts.pending,
    preparingCount: counts.preparing,
    deliveringCount: counts.delivering,
    awaitingConfirmCount: counts.delivered,
  };
}

/** 把正在备餐的订单标记为备餐中并更新预计送达时间。 */
export function acceptOrder(db, config, orderId, actor, now = new Date()) {
  if (!['manager', 'kitchen'].includes(actor.role)) {
    throw forbidden('只有后厨或店长可以接单');
  }

  withTransaction(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw notFound('订单不存在', 'ORDER_NOT_FOUND');
    if (order.status !== 'pending') {
      throw conflict(`订单当前为「${STATUS_LABELS[order.status]}」，不能重复接单`, 'ORDER_STATUS_CONFLICT');
    }

    const nowIso = now.toISOString();
    const estimated = addMinutes(now, config.etaPreparingMinutes);
    db.prepare(
      `UPDATE orders SET status = 'preparing', accepted_at = ?, estimated_arrival_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, estimated, nowIso, orderId);

    addEvent(db, {
      orderId,
      customerId: order.customer_id,
      type: 'accepted',
      title: '后厨已接单',
      detail: '后厨正在为你现炒备餐，预计送达时间已更新。',
      actorType: 'employee',
      actorName: actor.name,
      nowIso,
      notificationTitle: '后厨已接单',
      notificationContent: `你的订单 ${order.order_no} 已被后厨接单，正在为你准备中。`,
    });
  });

  return loadOrderDetail(db, orderId, now);
}

/** 开始配送：只能由配送员或店长操作，同时记录实际送餐的骑手。 */
export function dispatchOrder(db, config, orderId, actor, now = new Date()) {
  if (!['courier', 'manager'].includes(actor.role)) {
    throw forbidden('只有配送员或店长可以开始配送');
  }

  withTransaction(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw notFound('订单不存在', 'ORDER_NOT_FOUND');
    if (order.status !== 'preparing') {
      throw conflict(
        `订单当前为「${STATUS_LABELS[order.status]}」，只有备餐中的订单可以开始配送`,
        'ORDER_STATUS_CONFLICT',
      );
    }

    const nowIso = now.toISOString();
    const estimated = addMinutes(now, config.etaDeliveringMinutes);
    db.prepare(
      `UPDATE orders
       SET status = 'delivering', rider_id = ?, rider_name = ?, rider_phone = ?,
           dispatched_at = ?, estimated_arrival_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(actor.id, actor.name, actor.phone || '', nowIso, estimated, nowIso, orderId);

    addEvent(db, {
      orderId,
      customerId: order.customer_id,
      type: 'dispatched',
      title: '骑手已取餐出发',
      detail: `${actor.name} 正在送往「${order.spot_name}」，请保持电话畅通。`,
      actorType: 'employee',
      actorName: actor.name,
      nowIso,
      notificationTitle: '骑手已取餐出发',
      notificationContent: `订单 ${order.order_no} 已由 ${actor.name} 取餐出发，正在送往「${order.spot_name}」，预计很快送达。`,
    });
  });

  return loadOrderDetail(db, orderId, now);
}

/** 送达确认：由实际配送的骑手本人或店长操作。 */
export function arriveOrder(db, orderId, actor, now = new Date()) {
  if (!['courier', 'manager'].includes(actor.role)) {
    throw forbidden('只有配送员或店长可以确认送达');
  }

  withTransaction(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw notFound('订单不存在', 'ORDER_NOT_FOUND');
    if (order.status !== 'delivering') {
      throw conflict(
        `订单当前为「${STATUS_LABELS[order.status]}」，只有配送中的订单可以确认送达`,
        'ORDER_STATUS_CONFLICT',
      );
    }
    if (order.rider_id && order.rider_id !== actor.id && actor.role !== 'manager') {
      throw forbidden('只有正在配送该订单的骑手本人或店长可以确认送达');
    }

    const nowIso = now.toISOString();
    db.prepare(
      `UPDATE orders SET status = 'delivered', delivered_at = ?, updated_at = ? WHERE id = ?`,
    ).run(nowIso, nowIso, orderId);

    addEvent(db, {
      orderId,
      customerId: order.customer_id,
      type: 'delivered',
      title: '餐品已送达取餐点',
      detail: `配送员已将餐品送达「${order.spot_name}」，请前往取餐。`,
      actorType: 'employee',
      actorName: actor.name,
      nowIso,
      notificationTitle: '餐品已送达',
      notificationContent: `订单 ${order.order_no} 已送达「${order.spot_name}」。请前往取餐，取餐后记得在小程序点击“用餐完成”。`,
    });
  });

  return loadOrderDetail(db, orderId, now);
}

/** 顾客确认用餐完成：只有自己的订单且状态为“已送达”时才允许。 */
export function completeOrderByCustomer(db, orderId, customer, now = new Date()) {
  withTransaction(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order || order.customer_id !== customer.id) {
      throw notFound('订单不存在', 'ORDER_NOT_FOUND');
    }
    if (order.status === 'completed') {
      throw conflict('订单已经确认完成，无需重复操作', 'ORDER_ALREADY_COMPLETED');
    }
    if (order.status !== 'delivered') {
      const friendly = {
        pending: '后厨还没有接单，暂时不能确认用餐完成',
        preparing: '后厨正在备餐，餐品送达后才能确认用餐完成',
        delivering: '餐品还在配送途中，送达后才能确认用餐完成',
        cancelled: '订单已取消，无法确认用餐完成',
      };
      throw conflict(
        friendly[order.status] || '当前状态不能确认用餐完成',
        'ORDER_STATUS_CONFLICT',
      );
    }

    const nowIso = now.toISOString();
    db.prepare(
      `UPDATE orders SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?`,
    ).run(nowIso, nowIso, orderId);

    addEvent(db, {
      orderId,
      customerId: order.customer_id,
      type: 'completed',
      title: '订单已完成',
      detail: '感谢用餐，祝你工作顺利！',
      actorType: 'customer',
      actorName: customer.name,
      nowIso,
      notify: true,
      markRead: true,
      notificationTitle: '订单已完成',
      notificationContent: `订单 ${order.order_no} 已确认用餐完成，感谢你的支持，欢迎下次再来。`,
    });
  });

  return loadOrderDetail(db, orderId, now);
}

/** 顾客取消订单：只有待接单状态可以自助取消，避免后厨已经出餐造成浪费。 */
export function cancelOrderByCustomer(db, orderId, customer, now = new Date()) {
  withTransaction(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order || order.customer_id !== customer.id) {
      throw notFound('订单不存在', 'ORDER_NOT_FOUND');
    }
    if (order.status !== 'pending') {
      const friendly = {
        preparing: '后厨已经接单，如需取消请尽快联系食堂工作人员',
        delivering: '餐品已在配送途中，无法取消',
        delivered: '餐品已经送达取餐点，无法取消',
        completed: '订单已完成，无法取消',
        cancelled: '订单已经取消，无需重复操作',
      };
      throw conflict(
        friendly[order.status] || '当前订单状态不能取消',
        'ORDER_CANNOT_CANCEL',
      );
    }

    const nowIso = now.toISOString();
    db.prepare(
      `UPDATE orders
       SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, cancel_actor = 'customer', updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, '顾客主动取消', nowIso, orderId);

    addEvent(db, {
      orderId,
      customerId: order.customer_id,
      type: 'cancelled',
      title: '订单已取消',
      detail: '你已取消该订单，本次订单不产生任何费用。',
      actorType: 'customer',
      actorName: customer.name,
      nowIso,
      markRead: true,
      notificationTitle: '订单已取消',
      notificationContent: `订单 ${order.order_no} 已按你的要求取消。`,
    });
  });

  return loadOrderDetail(db, orderId, now);
}

/** 店长取消订单：仅限待接单或备餐中，必须填写原因，顾客会收到通知。 */
export function cancelOrderByStaff(db, orderId, actor, reasonInput, now = new Date()) {
  if (actor.role !== 'manager') {
    throw forbidden('只有店长可以代顾客取消订单');
  }
  const reason = typeof reasonInput === 'string' ? reasonInput.trim() : '';
  if (reason.length < 1 || reason.length > 100) {
    throw unprocessable('请填写取消原因（1-100 个字）', 'INVALID_CANCEL_REASON');
  }

  withTransaction(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw notFound('订单不存在', 'ORDER_NOT_FOUND');
    if (!['pending', 'preparing'].includes(order.status)) {
      throw conflict(
        `订单当前为「${STATUS_LABELS[order.status]}」，只有待接单或备餐中的订单可以取消`,
        'ORDER_CANNOT_CANCEL',
      );
    }

    const nowIso = now.toISOString();
    db.prepare(
      `UPDATE orders
       SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, cancel_actor = 'employee', updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, reason, nowIso, orderId);

    addEvent(db, {
      orderId,
      customerId: order.customer_id,
      type: 'cancelled',
      title: '订单已取消',
      detail: `食堂已取消该订单：${reason}`,
      actorType: 'employee',
      actorName: actor.name,
      nowIso,
      notificationTitle: '订单被取消',
      notificationContent: `很抱歉，订单 ${order.order_no} 已被食堂取消，原因：${reason}。如有疑问请联系食堂工作人员。`,
    });
  });

  return loadOrderDetail(db, orderId, now);
}
