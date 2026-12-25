/**
 * 顾客消息中心：订单动态通知 + 食堂公告。
 *
 * 订单通知存在 notifications 表（由订单状态变化自动产生），
 * 公告存在 announcements 表（由运营人员或种子数据维护）。
 * 员工端不读取这里的数据，员工的工作提醒来自工作台的待处理订单列表。
 */

import { unprocessable } from '../errors.js';

/** 把通知行转成前端结构。 */
function notificationDto(row) {
  return {
    id: row.id,
    type: 'order',
    eventType: row.event_type,
    title: row.title,
    content: row.content,
    orderId: row.order_id ?? null,
    createdAt: row.created_at,
    read: Boolean(row.read_at),
  };
}

/** 把公告行转成前端结构。 */
function announcementDto(row) {
  return {
    id: row.id,
    type: 'announcement',
    title: row.title,
    content: row.content,
    isPinned: Boolean(row.is_pinned),
    createdAt: row.created_at,
  };
}

/** 统计某个顾客的未读通知数量。 */
export function getUnreadCount(db, customerId) {
  return db
    .prepare('SELECT COUNT(*) AS count FROM notifications WHERE customer_id = ? AND read_at IS NULL')
    .get(customerId).count;
}

/**
 * 读取顾客的消息中心内容。
 * 通知按时间倒序最多返回 60 条，公告按“置顶优先、时间倒序”返回。
 */
export function listMessages(db, customerId, { limit = 60 } = {}) {
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 60));

  const notifications = db
    .prepare(
      `SELECT * FROM notifications WHERE customer_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(customerId, safeLimit)
    .map(notificationDto);

  const announcements = db
    .prepare(
      `SELECT * FROM announcements WHERE active = 1
       ORDER BY is_pinned DESC, created_at DESC, id DESC LIMIT 20`,
    )
    .all()
    .map(announcementDto);

  return {
    unreadCount: getUnreadCount(db, customerId),
    notifications,
    announcements,
  };
}

/**
 * 标记通知为已读。
 * 不传 ids 表示“全部已读”；传 ids 时只处理属于当前顾客的通知，忽略别人的 id。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} customerId
 * @param {number[]|undefined} ids
 * @param {Date} [now]
 */
export function markNotificationsRead(db, customerId, ids, now = new Date()) {
  const nowIso = now.toISOString();
  let updated = 0;

  if (ids === undefined || ids === null) {
    const result = db
      .prepare('UPDATE notifications SET read_at = ? WHERE customer_id = ? AND read_at IS NULL')
      .run(nowIso, customerId);
    updated = Number(result.changes || 0);
  } else {
    if (!Array.isArray(ids) || ids.length > 100) {
      throw unprocessable('消息标识参数不正确', 'INVALID_NOTIFICATION_IDS');
    }
    const cleanIds = [];
    for (const raw of ids) {
      const id = Number(raw);
      if (Number.isInteger(id) && id > 0) cleanIds.push(id);
    }
    const update = db.prepare(
      'UPDATE notifications SET read_at = ? WHERE id = ? AND customer_id = ? AND read_at IS NULL',
    );
    for (const id of cleanIds) {
      updated += Number(update.run(nowIso, id, customerId).changes || 0);
    }
  }

  return { updated, unreadCount: getUnreadCount(db, customerId) };
}
