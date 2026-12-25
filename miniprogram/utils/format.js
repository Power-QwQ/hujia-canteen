/**
 * 展示格式化工具：金额、日期、时长、订单状态文案与配色。
 *
 * 后端统一用“分”和 UTC 时间字符串传数据；界面统一用“元”和北京时间展示。
 * 所有转换集中在这里，保证各个页面显示一致，也方便以后调整文案。
 */

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 数字补零成两位字符串。 */
function pad2(value) {
  return value < 10 ? '0' + value : String(value);
}

/** 把后端返回的时间值转成 Date；无效时返回 null。 */
function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 金额（分）转成带 ¥ 的文本：整数元不显示 .00，有角分时保留两位小数。 */
function formatPrice(cents) {
  const value = Number(cents);
  if (!Number.isFinite(value)) return '¥0';
  const negative = value < 0;
  const absolute = Math.abs(Math.round(value));
  const yuan = Math.floor(absolute / 100);
  const fraction = absolute % 100;
  const text = fraction === 0 ? String(yuan) : yuan + '.' + pad2(fraction);
  return (negative ? '-¥' : '¥') + text;
}

/** 时间点格式化：12月25日 12:05 */
function formatDateTime(value) {
  const date = toDate(value);
  if (!date) return '—';
  return date.getMonth() + 1 + '月' + date.getDate() + '日 ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

/** 只显示时:分，例如 12:05；无效时显示 --:--。 */
function formatTime(value) {
  const date = toDate(value);
  if (!date) return '--:--';
  return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

/**
 * 带星期的日期标签：12月25日 周五。
 * 不传参数时默认取当前时间（首页和员工工作台的“今天”标签会这样用）；
 * 传入无效内容时仍返回“—”，方便页面直接展示占位符。
 */
function formatDateWithWeek(value) {
  const date = value ? toDate(value) : new Date();
  if (!date) return '—';
  return date.getMonth() + 1 + '月' + date.getDate() + '日 ' + WEEKDAYS[date.getDay()];
}

/**
 * 格式化只有日期部分的字符串（如考勤的 workDate: "2026-12-25"）。
 * 不能直接 new Date("2026-12-25")：部分手机会按 UTC 解析，导致日期少一天。
 */
function formatWorkDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!match) return '—';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return month + '月' + day + '日 ' + WEEKDAYS[date.getDay()];
}

/** 月份标签：2026-12 → 2026年12月 */
function formatMonth(value) {
  const match = /^(\d{4})-(\d{2})/.exec(String(value || ''));
  if (!match) return '';
  return match[1] + '年' + Number(match[2]) + '月';
}

/** 当前年份。 */
function currentYear() {
  return new Date().getFullYear();
}

/** 把分钟数格式化成“1小时5分钟”/“25分钟”；无效值显示 —。 */
function formatDuration(minutes) {
  if (minutes === null || minutes === undefined || !Number.isFinite(Number(minutes))) return '—';
  const total = Math.max(0, Math.round(Number(minutes)));
  if (total < 60) return total + '分钟';
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? hours + '小时' : hours + '小时' + rest + '分钟';
}

/** 根据小时返回问候语。 */
function greeting(value) {
  const date = toDate(value) || new Date();
  const hour = date.getHours();
  if (hour < 5) return '夜深了';
  if (hour < 11) return '早上好';
  if (hour < 13) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

/** 消息列表用的相对时间：刚刚 / 5分钟前 / 今天 12:05 / 12月25日 12:05。 */
function relativeTime(value) {
  const date = toDate(value);
  if (!date) return '';
  const now = new Date();
  const diffMinutes = Math.floor((now.getTime() - date.getTime()) / 60000);
  if (diffMinutes < 1) return '刚刚';
  if (diffMinutes < 60) return diffMinutes + '分钟前';
  const sameDay =
    now.getFullYear() === date.getFullYear() &&
    now.getMonth() === date.getMonth() &&
    now.getDate() === date.getDate();
  if (sameDay) return '今天 ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  return formatDateTime(value);
}

/** 手机号脱敏：138****8000，用于展示，不用于拨号。 */
function maskPhone(phone) {
  const text = String(phone || '');
  if (!/^1\d{10}$/.test(text)) return text || '未填写';
  return text.slice(0, 3) + '****' + text.slice(7);
}

/**
 * 订单状态对应的中文、配色与印章字。
 * tone 会拼成全局样式类名，例如 tone="orange" → class="status-tag tone-orange"。
 */
const STATUS_META = {
  pending: { label: '待接单', tone: 'amber', glyph: '待' },
  preparing: { label: '备餐中', tone: 'orange', glyph: '厨' },
  delivering: { label: '配送中', tone: 'blue', glyph: '骑' },
  delivered: { label: '已送达', tone: 'green', glyph: '达' },
  completed: { label: '已完成', tone: 'ink', glyph: '成' },
  cancelled: { label: '已取消', tone: 'grey', glyph: '止' },
};

/** 安全取得状态元信息，未知状态回退成中性样式。 */
function statusMeta(status) {
  return STATUS_META[status] || { label: '处理中', tone: 'ink', glyph: '单' };
}

/**
 * 订单进度事件对应的印章字与配色。
 * 与后端 order_events.type 一一对应：placed / accepted / dispatched / delivered / completed / cancelled。
 */
const EVENT_META = {
  placed: { glyph: '单', tone: 'ink' },
  accepted: { glyph: '厨', tone: 'orange' },
  dispatched: { glyph: '骑', tone: 'blue' },
  delivered: { glyph: '达', tone: 'green' },
  completed: { glyph: '成', tone: 'green' },
  cancelled: { glyph: '止', tone: 'grey' },
};

/** 取得进度事件的展示元信息。 */
function eventMeta(type) {
  return EVENT_META[type] || { glyph: '记', tone: 'ink' };
}

module.exports = {
  formatPrice,
  formatDateTime,
  formatTime,
  formatDateWithWeek,
  formatWorkDate,
  formatMonth,
  currentYear,
  formatDuration,
  greeting,
  relativeTime,
  maskPhone,
  statusMeta,
  eventMeta,
};
