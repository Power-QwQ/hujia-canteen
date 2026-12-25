/**
 * 把后端返回的订单整理成界面直接可用的结构。
 *
 * 后端字段是“原始数据”（分、UTC 时间、英文状态）；本文件负责生成：
 * 金额文本、状态配色、时间文本、五步进度条、按钮显隐条件等。
 * 配送页、订单详情、历史订单、员工订单页都复用这里的计算结果。
 */

const format = require('./format');

/** 订单进度条的五步定义，与后端 order_events 一一对应。 */
const STEP_DEFINITIONS = [
  { key: 'placed', label: '已下单', hint: '订单已提交', field: 'placedAt' },
  { key: 'accepted', label: '后厨接单', hint: '现炒现做', field: 'acceptedAt' },
  { key: 'dispatched', label: '骑手出发', hint: '送往取餐点', field: 'dispatchedAt' },
  { key: 'delivered', label: '已送达', hint: '请前往取餐点', field: 'deliveredAt' },
  { key: 'completed', label: '用餐完成', hint: '感谢您的认可', field: 'completedAt' },
];

/**
 * 根据各节点实际完成时间生成五步进度。
 * state 含义：done 已完成 / active 当前等待或待顾客操作 / todo 尚未到达。
 * 已取消的订单不走这条进度条，界面改为展示事件时间线。
 */
function buildProgress(order) {
  let activeAssigned = false;
  return STEP_DEFINITIONS.map((step) => {
    const timeValue = order[step.field];
    let state = 'todo';
    if (timeValue) {
      state = 'done';
    } else if (!activeAssigned && order.status !== 'cancelled' && order.status !== 'completed') {
      state = 'active';
      activeAssigned = true;
    }
    return {
      key: step.key,
      label: step.label,
      hint: step.hint,
      timeText: timeValue ? format.formatTime(timeValue) : '',
      state,
    };
  });
}

/** 根据订单状态生成一段简短的进度说明，供列表页与地图页复用。 */
function statusStory(order) {
  switch (order.status) {
    case 'pending':
      return { headline: '已下单，等待后厨接单', subline: '后厨接单后会第一时间为您备餐' };
    case 'preparing':
      return { headline: '后厨正在现炒', subline: '香喷喷的热饭马上出锅' };
    case 'delivering':
      return { headline: '骑手已出发', subline: '请留意骑手电话，准备到取餐点取餐' };
    case 'delivered':
      return {
        headline: '已送达，请前往取餐点',
        subline: order.spot
          ? '请到 ' + order.spot.name + ' 取餐，取餐后记得确认完成'
          : '取餐后记得确认完成',
      };
    case 'completed':
      return { headline: '订单已完成，感谢用餐', subline: '期待下一餐继续为您服务' };
    case 'cancelled':
      return {
        headline: '订单已取消',
        subline: order.cancelReason ? '取消原因：' + order.cancelReason : '本单已取消，不会产生费用',
      };
    default:
      return { headline: '订单处理中', subline: '请稍后查看最新进度' };
  }
}

/**
 * 装饰一张订单。
 * @param {object} raw 后端订单
 * @returns {object} 新的订单视图对象（不会修改原对象）
 */
function decorateOrder(raw) {
  const order = Object.assign({}, raw || {});
  const meta = format.statusMeta(order.status);
  const story = statusStory(order);
  const totalCents = Number(order.totalCents || 0);

  order.statusLabel = meta.label;
  order.statusTone = meta.tone;
  order.statusGlyph = meta.glyph;
  order.statusHeadline = story.headline;
  order.statusSubline = story.subline;
  order.isTerminal = order.status === 'completed' || order.status === 'cancelled';
  order.isActive = !order.isTerminal;
  order.canCancel = order.status === 'pending';
  order.canComplete = order.status === 'delivered';
  order.totalText = format.formatPrice(totalCents);
  order.itemsTotalText = format.formatPrice(order.itemsTotalCents || totalCents);
  order.deliveryFeeText = format.formatPrice(order.deliveryFeeCents || 0);
  order.placedText = format.formatDateTime(order.placedAt);
  order.placedShortText = format.formatTime(order.placedAt);
  order.etaText =
    order.status === 'completed'
      ? '已完成'
      : order.status === 'cancelled'
      ? '已取消'
      : order.status === 'delivered'
      ? '已送达'
      : order.etaMinutes > 0
      ? '约 ' + order.etaMinutes + ' 分钟'
      : '马上送达';
  order.etaMinutesSafe = Number.isFinite(Number(order.etaMinutes)) ? Math.max(0, Number(order.etaMinutes)) : 0;
  order.etaClockText =
    order.isActive && order.status !== 'delivered' && order.estimatedArrivalAt
      ? format.formatTime(order.estimatedArrivalAt)
      : '';
  order.etaBadgeText = order.status === 'delivered' ? '已送达' : order.etaMinutesSafe + ' 分钟';
  order.progress = buildProgress(order);

  order.items = (order.items || []).map((item) => {
    const copy = Object.assign({}, item);
    copy.unitPriceText = format.formatPrice(item.unitPriceCents);
    copy.subtotalText = format.formatPrice(item.subtotalCents);
    copy.image = item.dishImage || item.image || '';
    return copy;
  });

  order.events = (order.events || []).map((event) => {
    const eventInfo = format.eventMeta(event.type);
    return Object.assign({}, event, {
      glyph: eventInfo.glyph,
      tone: eventInfo.tone,
      timeText: format.formatDateTime(event.createdAt),
    });
  });

  // 列表页的一句话摘要：第一道菜名 + 其余件数。
  const firstItem = order.items[0];
  order.summaryText = firstItem
    ? firstItem.dishName + ' × ' + firstItem.quantity + (order.itemCount > firstItem.quantity ? ' 等 ' + order.itemCount + ' 件' : '')
    : '共 ' + (order.itemCount || 0) + ' 件';
  order.rider = order.rider || null;
  return order;
}

/**
 * 员工端给订单补充“当前员工能做什么”的标记。
 * 规则与后端完全一致，界面只显示允许的操作按钮，后端仍然会再次校验。
 *
 * @param {object} raw 后端订单
 * @param {object} staff 当前员工（含 id、role）
 */
function decorateStaffOrder(raw, staff) {
  const order = decorateOrder(raw);
  const role = staff && staff.role ? staff.role : '';
  const isRider = Boolean(order.rider && staff && order.rider.id === staff.id);
  order.canAccept = order.status === 'pending' && (role === 'manager' || role === 'kitchen');
  order.canDispatch = order.status === 'preparing' && (role === 'manager' || role === 'courier');
  order.canArrive = order.status === 'delivering' && (role === 'manager' || (role === 'courier' && isRider));
  order.canCancel = order.status === 'pending' || order.status === 'preparing' ? role === 'manager' : false;
  order.showCallCustomer = Boolean(order.contactPhone);
  order.riderDisplay = order.rider ? order.rider.name + (order.rider.phone ? ' · ' + order.rider.phone : '') : '';
  order.showRiderInfo = Boolean(order.rider);
  order.actionHint = '';
  if (order.status === 'pending' && role === 'courier') order.actionHint = '等待后厨接单后即可出发';
  if (order.status === 'preparing' && role === 'kitchen') order.actionHint = '备餐完成后由配送员开始配送';
  if (order.status === 'delivering' && role === 'courier' && !isRider) order.actionHint = '本单由 ' + order.rider.name + ' 配送中';
  if (order.status === 'delivered') order.actionHint = '已送达，等待顾客确认用餐完成';
  return order;
}

module.exports = { decorateOrder, decorateStaffOrder, statusStory };
