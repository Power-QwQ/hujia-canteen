/**
 * 员工考勤服务：上下班打卡与历史统计。
 *
 * 规则：
 * - 每个员工每个营业日（北京时间）最多一条考勤记录。
 * - 必须先打上班卡，再打下班卡；同一天不能重复打同一种卡。
 * - 跨午夜班次不在当前版本范围内（下班卡只结算当天的上班记录）。
 * - 打卡与订单操作相互独立：没有打卡不会阻止员工接单/配送，避免忙碌时因忘记打卡无法工作。
 */

import { conflict, notFound } from '../errors.js';
import { businessDate, minutesBetween } from '../time.js';

/** 把考勤记录行转换成接口返回结构。 */
function attendanceDto(row, now = new Date()) {
  const isClosed = Boolean(row.clock_out_at);
  const workMinutes = isClosed ? minutesBetween(row.clock_in_at, row.clock_out_at) : null;
  return {
    id: row.id,
    workDate: row.work_date,
    clockInAt: row.clock_in_at,
    clockOutAt: row.clock_out_at || null,
    workMinutes,
    // 尚未下班的记录额外给出“已工作多久”，方便员工端实时显示。
    elapsedMinutes: isClosed ? workMinutes : minutesBetween(row.clock_in_at, now.toISOString()),
    isWorking: !isClosed,
    statusLabel: isClosed ? '已下班' : '工作中',
  };
}

/** 读取某位员工某天的考勤记录，没有则返回 null。 */
export function getAttendanceForDate(db, employeeId, date, now = new Date()) {
  const row = db
    .prepare('SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ?')
    .get(employeeId, date);
  return row ? attendanceDto(row, now) : null;
}

/** 读取员工今天的考勤记录。 */
export function getTodayAttendance(db, employeeId, now = new Date()) {
  return getAttendanceForDate(db, employeeId, businessDate(now), now);
}

/** 打上班卡。 */
export function clockIn(db, employeeId, now = new Date()) {
  const date = businessDate(now);
  const existing = db
    .prepare('SELECT id FROM attendance_records WHERE employee_id = ? AND work_date = ?')
    .get(employeeId, date);
  if (existing) {
    throw conflict('今天已经打过上班卡了，请注意休息', 'ALREADY_CLOCKED_IN');
  }

  const nowIso = now.toISOString();
  try {
    db.prepare(
      `INSERT INTO attendance_records (employee_id, work_date, clock_in_at, clock_out_at, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?)`,
    ).run(employeeId, date, nowIso, nowIso, nowIso);
  } catch (error) {
    // 极少数情况下两个请求同时写入同一天记录，触发 UNIQUE 约束；转成友好的业务提示。
    if (String(error?.message || '').includes('UNIQUE')) {
      throw conflict('今天已经打过上班卡了，请注意休息', 'ALREADY_CLOCKED_IN');
    }
    throw error;
  }

  return getTodayAttendance(db, employeeId, now);
}

/** 打下班卡。 */
export function clockOut(db, employeeId, now = new Date()) {
  const date = businessDate(now);
  const row = db
    .prepare('SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ?')
    .get(employeeId, date);

  if (!row) {
    throw conflict('还没有打上班卡，请先完成上班打卡', 'NOT_CLOCKED_IN');
  }
  if (row.clock_out_at) {
    throw conflict('今天已经打过下班卡了，明天记得准时上班', 'ALREADY_CLOCKED_OUT');
  }

  const nowIso = now.toISOString();
  db.prepare(
    'UPDATE attendance_records SET clock_out_at = ?, updated_at = ? WHERE id = ?',
  ).run(nowIso, nowIso, row.id);

  return getTodayAttendance(db, employeeId, now);
}

/**
 * 考勤历史与汇总。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} employeeId
 * @param {{ limit?: number }} [options]
 * @param {Date} [now]
 */
export function getAttendanceHistory(db, employeeId, { limit = 30 } = {}, now = new Date()) {
  const safeLimit = Math.min(90, Math.max(1, Number.parseInt(limit, 10) || 30));
  const month = businessDate(now).slice(0, 7);

  const rows = db
    .prepare(
      'SELECT * FROM attendance_records WHERE employee_id = ? ORDER BY work_date DESC LIMIT ?',
    )
    .all(employeeId, safeLimit);

  // 汇总单独查询全部记录，避免只统计最近 limit 条造成月度工时偏小。
  const summaryRows = db
    .prepare(
      'SELECT work_date, clock_in_at, clock_out_at FROM attendance_records WHERE employee_id = ?',
    )
    .all(employeeId);

  let totalMinutes = 0;
  let monthMinutes = 0;
  let monthDays = 0;

  for (const row of summaryRows) {
    const minutes = row.clock_out_at ? minutesBetween(row.clock_in_at, row.clock_out_at) : 0;
    totalMinutes += minutes;
    if (row.work_date.startsWith(month)) {
      monthDays += 1;
      monthMinutes += minutes;
    }
  }

  return {
    today: getTodayAttendance(db, employeeId, now),
    month,
    records: rows.map((row) => attendanceDto(row, now)),
    summary: {
      totalDays: summaryRows.length,
      totalMinutes,
      monthDays,
      monthMinutes,
    },
  };
}

/** 供其他模块获取员工信息（不含密码）。 */
export function findEmployeeById(db, employeeId) {
  const row = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
  if (!row) throw notFound('员工不存在', 'EMPLOYEE_NOT_FOUND');
  return row;
}
