/**
 * 员工订单处理页
 *
 * 这一页是后厨、配送员、店长每天最常用的工作台：
 * - 顶部按状态分页签（今日全部 / 待接单 / 备餐中 / 配送中 / 待确认 / 已完结）；
 * - 每张订单卡片展示取餐点、取餐人电话、菜品明细、备注与金额；
 * - 根据“当前登录员工的角色 + 订单状态”显示允许的操作按钮：
 *   后厨/店长接单、配送员/店长出发、当前骑手/店长确认送达、店长取消订单。
 *
 * 界面只负责“显示哪些按钮”，真正能不能操作仍由后端校验，防止越权。
 * 完成订单（确认用餐完成）是顾客在自己手机上点的，员工端没有这个按钮。
 */

const config = require('../../config/index');
const api = require('../../utils/api');
const auth = require('../../utils/auth');
const format = require('../../utils/format');
const orderUtil = require('../../utils/order');
const ui = require('../../utils/ui');
const poller = require('../../utils/poller');

/**
 * 页签定义。
 * 每个页签对应一组查询参数，切换页签时直接交给 api.getStaffOrders。
 * 说明：带 status 的查询会返回所有日期里处于该状态的订单，方便处理隔夜未完成单。
 */
const TABS = [
  { key: 'all', label: '今日全部', hint: '今天提交的全部订单', query: { scope: 'today', limit: 100 } },
  { key: 'pending', label: '待接单', hint: '等待后厨接单', query: { status: 'pending', limit: 100 } },
  { key: 'preparing', label: '备餐中', hint: '后厨正在现炒备餐', query: { status: 'preparing', limit: 100 } },
  { key: 'delivering', label: '配送中', hint: '骑手正在送往取餐点', query: { status: 'delivering', limit: 100 } },
  { key: 'delivered', label: '待确认', hint: '已送达，等待顾客确认完成', query: { status: 'delivered', limit: 100 } },
  { key: 'history', label: '已完结', hint: '今天已完成或已取消的订单', query: { scope: 'history', limit: 100 } },
];

/** 从工作台跳转时可能带来 filter 参数，这里把各种写法都归一到页签 key。 */
function normalizeFilter(filter) {
  const aliases = {
    all: 'all',
    today: 'all',
    pending: 'pending',
    preparing: 'preparing',
    delivering: 'delivering',
    delivered: 'delivered',
    history: 'history',
    completed: 'history',
    done: 'history',
  };
  return aliases[String(filter || '').trim()] || 'all';
}

function findTab(key) {
  return TABS.find((item) => item.key === key) || TABS[0];
}

/** 操作成功后，判断更新后的订单是否还应留在当前页签里。 */
function orderMatchesTab(order, tabKey) {
  if (tabKey === 'all') return true;
  if (tabKey === 'history') return order.status === 'completed' || order.status === 'cancelled';
  return order.status === tabKey;
}

Page({
  data: {
    tabs: TABS.map((item) => ({ key: item.key, label: item.label })),
    activeTab: 'all',
    activeTabLabel: TABS[0].label,
    activeTabHint: TABS[0].hint,
    scrollIntoView: 'tab-all',

    staffName: '',
    staffRoleLabel: '',
    orders: [],
    totalShown: 0,
    loading: true,
    loadError: '',
    hasLoaded: false,
    updatedText: '',

    // 正在提交操作的订单 id 与动作，用于按钮防重复点击与显示“处理中…”
    actingId: 0,
    actingAction: '',
  },

  onLoad(options) {
    const key = normalizeFilter(options && options.filter);
    const tab = findTab(key);
    this.setData({
      activeTab: tab.key,
      activeTabLabel: tab.label,
      activeTabHint: tab.hint,
      scrollIntoView: 'tab-' + tab.key,
    });
  },

  onShow() {
    if (!this.ensureStaff()) return;
    // 每 15 秒自动刷新列表，让新订单和顾客确认完成的状态及时出现。
    poller.startAutoRefresh(this, () => this.backgroundRefresh(), config.POLL_INTERVAL);
    // 首次进入显示骨架；处理完订单返回时静默刷新，避免整页闪动。
    this.loadOrders(this.data.hasLoaded);
  },

  onHide() {
    poller.stopAutoRefresh(this);
  },

  onUnload() {
    poller.stopAutoRefresh(this);
    // 页面销毁后，之前发出的请求即使返回也不再更新界面。
    this._loadSeq = (this._loadSeq || 0) + 1;
  },

  async onPullDownRefresh() {
    if (auth.getStaffUser()) {
      await this.loadOrders(this.data.hasLoaded);
    }
    wx.stopPullDownRefresh();
  },

  /** 确认本地有员工登录态并同步员工姓名、角色；没有则引导回员工专用页登录。 */
  ensureStaff() {
    const staff = auth.getStaffUser();
    if (!staff) {
      this.redirectToStaffLogin();
      return null;
    }
    this.staff = staff;
    this.setData({ staffName: staff.name || '员工', staffRoleLabel: staff.roleLabel || '员工' });
    return staff;
  },

  /** 未登录或登录失效时回到员工专用页。用 _redirecting 防止重复跳转。 */
  redirectToStaffLogin() {
    if (this._redirecting) return;
    this._redirecting = true;
    poller.stopAutoRefresh(this);
    ui.toast('请先登录员工账号');
    setTimeout(() => {
      wx.switchTab({
        url: '/pages/staff/staff',
        complete: () => {
          this._redirecting = false;
        },
      });
    }, 350);
  },

  /** 登录过期弹窗：确认后回到员工专用页重新登录。 */
  handleExpired() {
    if (this._expiredShown) return;
    this._expiredShown = true;
    poller.stopAutoRefresh(this);
    wx.showModal({
      title: '登录已过期',
      content: '请重新登录员工账号后继续处理订单。顾客点餐不受影响。',
      showCancel: false,
      confirmText: '去登录',
      confirmColor: '#C44820',
      complete: () => {
        wx.switchTab({
          url: '/pages/staff/staff',
          complete: () => {
            this._expiredShown = false;
          },
        });
      },
    });
  },

  isAuthError(error) {
    if (!error) return false;
    return error.status === 401 || error.code === 'UNAUTHORIZED' || error.code === 'TOKEN_EXPIRED';
  },

  /**
   * 加载当前页签的订单。
   * @param {boolean} silent 静默刷新：保留旧列表，失败不切到错误页
   */
  async loadOrders(silent) {
    if (!auth.getStaffUser()) {
      this.handleExpired();
      return;
    }
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    const tab = findTab(this.data.activeTab);

    if (!silent) this.setData({ loading: true, loadError: '' });
    try {
      const result = await api.getStaffOrders(Object.assign({}, tab.query));
      if (seq !== this._loadSeq) return;
      const rawList = result && Array.isArray(result.orders) ? result.orders : [];
      const staff = auth.getStaffUser() || this.staff;
      const orders = rawList.map((raw) => orderUtil.decorateStaffOrder(raw, staff));
      this.setData({
        orders,
        totalShown: orders.length,
        loading: false,
        loadError: '',
        hasLoaded: true,
        updatedText: format.formatTime(new Date()),
      });
    } catch (error) {
      if (seq !== this._loadSeq) return;
      if (this.isAuthError(error)) {
        this.handleExpired();
        return;
      }
      if (silent && this.data.hasLoaded) {
        // 后台刷新失败不打扰正在处理订单的员工，保留当前列表，下一轮会自动重试。
        console.warn('[staff-orders] 自动刷新失败：', error && error.message);
        return;
      }
      this.setData({
        loading: false,
        loadError: (error && error.message) || '订单加载失败，请稍后重试',
      });
    }
  },

  /** 定时刷新：有操作正在提交或正在弹确认框时先跳过，避免列表在用户操作中途变化。 */
  async backgroundRefresh() {
    if (this.data.actingId || this._modalOpen) return;
    if (!auth.getStaffUser()) {
      this.handleExpired();
      return;
    }
    await this.loadOrders(this.data.hasLoaded);
  },

  /** 点击页签：清空旧列表，显示新页签的加载骨架。 */
  onTabTap(event) {
    const key = event.currentTarget.dataset.key;
    if (!key || key === this.data.activeTab || this.data.actingId) return;
    const tab = findTab(key);
    // 让之前还没返回的请求失效，防止旧页签的响应覆盖新页签。
    this._loadSeq = (this._loadSeq || 0) + 1;
    this.setData({
      activeTab: tab.key,
      activeTabLabel: tab.label,
      activeTabHint: tab.hint,
      scrollIntoView: 'tab-' + tab.key,
      orders: [],
      totalShown: 0,
      loading: true,
      loadError: '',
      hasLoaded: false,
      updatedText: '',
    });
    this.loadOrders(false);
  },

  /** 下拉刷新或点击空状态按钮时的重新加载。 */
  retryLoad() {
    this.loadOrders(false);
  },

  /** 顶部“刷新”按钮：已有数据时静默刷新，避免整页骨架闪烁。 */
  manualRefresh() {
    this.loadOrders(this.data.hasLoaded);
  },

  /** 拨打顾客电话。用户主动取消拨号不算错误，不弹提示。 */
  callCustomer(event) {
    const phone = String(event.currentTarget.dataset.phone || '').trim();
    if (!phone) {
      ui.toast('这位顾客没有留下联系电话');
      return;
    }
    wx.makePhoneCall({
      phoneNumber: phone,
      fail(error) {
        const raw = error && error.errMsg ? String(error.errMsg) : '';
        if (raw.indexOf('cancel') >= 0 || raw.indexOf('取消') >= 0) return;
        ui.toast('拨号没有成功，请手动拨打 ' + phone);
      },
    });
  },

  /** 找到当前卡片对应的订单对象。 */
  findOrder(id) {
    return this.data.orders.find((item) => item.id === id) || null;
  },

  /**
   * 主要操作按钮：接单 / 开始配送 / 确认送达。
   * 每次操作前都弹确认框，避免忙碌时误触；确认后调用对应接口。
   */
  async onPrimaryAction(event) {
    if (this.data.actingId) return;
    const id = Number(event.currentTarget.dataset.id);
    const action = event.currentTarget.dataset.action;
    const order = this.findOrder(id);
    if (!order) return;

    let title = '';
    let content = '';
    let confirmText = '';
    let successText = '';
    let run = null;

    if (action === 'accept' && order.canAccept) {
      title = '确认接单？';
      content =
        '订单 ' + order.orderNo + '，共 ' + order.itemCount + ' 件，送到「' + order.spot.name +
        '」。接单后后厨开始备餐，并通知顾客。';
      confirmText = '确认接单';
      successText = '已接单，开始备餐';
      run = () => api.acceptOrder(id);
    } else if (action === 'dispatch' && order.canDispatch) {
      title = '取餐出发？';
      content =
        '请确认已取到订单 ' + order.orderNo + ' 的餐品。出发后将记录你为本次配送的骑手，并通知顾客。';
      confirmText = '开始配送';
      successText = '已出发，正在配送';
      run = () => api.dispatchOrder(id);
    } else if (action === 'arrive' && order.canArrive) {
      title = '确认送达？';
      content =
        '请确认餐品已送到「' + order.spot.name + '」。确认后顾客会收到取餐通知，并可在用餐后确认完成。';
      confirmText = '确认送达';
      successText = '已送达取餐点';
      run = () => api.arriveOrder(id);
    } else {
      // 页面数据可能刚被刷新，按钮状态已过期：不执行并静默同步一次。
      this.loadOrders(true);
      return;
    }

    this._modalOpen = true;
    const confirmed = await ui.confirmModal({
      title,
      content,
      confirmText,
      cancelText: '取消',
    });
    this._modalOpen = false;
    if (!confirmed) return;
    await this.runAction(id, action, run, successText);
  },

  /** 店长取消订单：必须填写原因，原因会随通知一起发给顾客。 */
  async onCancelTap(event) {
    if (this.data.actingId) return;
    const id = Number(event.currentTarget.dataset.id);
    const order = this.findOrder(id);
    if (!order || !order.canCancel) return;

    this._modalOpen = true;
    const reason = await ui.promptModal({
      title: '取消订单 ' + order.orderNo,
      placeholderText: '请填写取消原因（必填，1-100 个字）',
      confirmText: '确认取消',
      cancelText: '不取消了',
    });
    this._modalOpen = false;
    if (reason === null) return;
    if (!reason) {
      ui.toast('请填写取消原因');
      return;
    }
    if (reason.length > 100) {
      ui.toast('取消原因最多 100 个字');
      return;
    }
    await this.runAction(id, 'cancel', () => api.cancelOrderByStaff(id, reason), '订单已取消');
  },

  /**
   * 统一执行订单操作：显示处理中 → 调接口 → 用返回的最新订单更新卡片。
   * 如果更新后订单不再属于当前页签（例如在“待接单”里接了单），就从列表移除。
   */
  async runAction(id, action, runner, successText) {
    if (this.data.actingId) return;
    this.setData({ actingId: id, actingAction: action });
    try {
      const updated = await runner();
      const staff = auth.getStaffUser() || this.staff;
      const decorated = orderUtil.decorateStaffOrder(updated, staff);
      const nextOrders = this.data.orders
        .map((item) => (item.id === id ? decorated : item))
        .filter((item) => orderMatchesTab(item, this.data.activeTab));
      this.setData({
        orders: nextOrders,
        totalShown: nextOrders.length,
        actingId: 0,
        actingAction: '',
        updatedText: format.formatTime(new Date()),
      });
      ui.toastSuccess(successText);
    } catch (error) {
      this.setData({ actingId: 0, actingAction: '' });
      if (this.isAuthError(error)) {
        this.handleExpired();
        return;
      }
      ui.toastError(error);
      // 409 状态冲突、403 权限变化、404 订单不存在：说明列表已过期，立即同步最新数据。
      if (error && (error.status === 409 || error.status === 403 || error.status === 404)) {
        await this.loadOrders(true);
      }
    }
  },
});
