/**
 * 订单详情页
 *
 * 顾客下单后会来到这个页面，它可以回答三个问题：
 * 1. 我的餐现在到哪一步了？（状态 + 五步进度条 + 动态时间线）
 * 2. 还要等多久、送到哪里？（预计时间 + 取餐点 + 骑手联系方式）
 * 3. 我现在能做什么？（取消待接单订单 / 查看配送地图 / 确认用餐完成 / 再来一单）
 *
 * 页面每 15 秒自动刷新一次；订单进入“已完成/已取消”后会自动停止轮询，节省流量与电量。
 */

const api = require('../../utils/api');
const cart = require('../../utils/cart');
const config = require('../../config/index');
const orderView = require('../../utils/order');
const poller = require('../../utils/poller');
const ui = require('../../utils/ui');

Page({
  data: {
    loading: true,
    errorText: '',
    order: null,

    // 由订单状态推导出的界面开关，避免在 WXML 里写复杂判断
    showProgress: false,
    showEta: false,
    showDeliveredReminder: false,
    showRider: false,
    showPlacedTip: false,

    acting: false,
  },

  onLoad(options) {
    const query = options || {};
    const orderId = Number(query.id);
    this.justPlaced = query.justPlaced === '1';
    this.orderData = null;
    if (!Number.isInteger(orderId) || orderId <= 0) {
      this.setData({
        loading: false,
        errorText: '订单编号不正确，请返回订单列表重新进入。',
      });
      return;
    }
    this.orderId = orderId;
    this.loadOrder(false);
  },

  onShow() {
    // 页面每次显示都先拉一次最新状态；若订单仍在进行中，再开启定时刷新。
    if (this.orderId) {
      this.loadOrder(!this.data.loading && Boolean(this.data.order)).then(() => {
        if (this.orderData && this.orderData.isActive) {
          poller.startAutoRefresh(this, () => this.loadOrder(true), config.POLL_INTERVAL);
        }
      });
    }
  },

  onHide() {
    // 页面被遮挡或切到后台时停止轮询，避免无意义的请求。
    poller.stopAutoRefresh(this);
  },

  onUnload() {
    poller.stopAutoRefresh(this);
  },

  async onPullDownRefresh() {
    await this.loadOrder(true);
    wx.stopPullDownRefresh();
  },

  /**
   * 拉取订单详情。
   * @param {boolean} silent 为 true 时表示后台刷新：不显示整页 loading，失败也不覆盖已有内容。
   */
  async loadOrder(silent) {
    if (silent) {
      if (this.loadingLock) return;
      this.loadingLock = true;
    } else {
      this.setData({ loading: true, errorText: '' });
    }

    try {
      const raw = await api.getOrder(this.orderId);
      this.applyOrder(raw);
    } catch (error) {
      console.warn('[订单详情] 加载失败：', error && error.code, error && error.message);
      const orderGone = error && (error.status === 404 || error.code === 'ORDER_NOT_FOUND');
      if (silent && !orderGone) {
        // 后台刷新偶发网络失败：保留当前页面，下一轮轮询会自动重试。
        return;
      }
      poller.stopAutoRefresh(this);
      this.orderData = null;
      this.setData({
        loading: false,
        order: null,
        errorText: (error && error.message) || '订单加载失败，请稍后重试',
      });
    } finally {
      if (silent) this.loadingLock = false;
    }
  },

  /** 把后端订单转换成页面视图，并更新轮询状态。 */
  applyOrder(raw) {
    const view = orderView.decorateOrder(raw);
    view.events = view.events.map((event, index) =>
      Object.assign({}, event, { viewKey: 'event-' + index, isLatest: index === view.events.length - 1 })
    );
    this.orderData = view;

    this.setData({
      loading: false,
      errorText: '',
      order: view,
      showProgress: view.status !== 'cancelled',
      showEta: view.status === 'pending' || view.status === 'preparing' || view.status === 'delivering',
      showDeliveredReminder: view.status === 'delivered',
      showRider: Boolean(view.rider && view.rider.phone),
      showPlacedTip: Boolean(this.justPlaced) && view.isActive,
    });

    if (view.isTerminal) {
      // 订单已经结束，不会再变化，停止自动刷新。
      poller.stopAutoRefresh(this);
      this.justPlaced = false;
    }
  },

  /** 重新加载（错误态按钮）。 */
  retry() {
    this.loadOrder(false).then(() => {
      if (this.orderData && this.orderData.isActive) {
        poller.startAutoRefresh(this, () => this.loadOrder(true), config.POLL_INTERVAL);
      }
    });
  },

  /** 复制订单编号，方便向食堂工作人员核对。 */
  copyOrderNo() {
    const order = this.data.order;
    if (!order) return;
    wx.setClipboardData({
      data: order.orderNo,
      success() {
        ui.toast('订单编号已复制');
      },
    });
  },

  /** 拨打骑手电话（仅在骑手接单且留有电话时显示入口）。 */
  callRider() {
    const order = this.data.order;
    const phone = order && order.rider && order.rider.phone;
    if (!phone) {
      ui.toast('骑手电话暂未提供，请稍后再试');
      return;
    }
    wx.makePhoneCall({
      phoneNumber: String(phone),
      fail() {
        // 用户自己取消拨号也会走到 fail，这里不额外打扰。
      },
    });
  },

  /** 查看配送地图。 */
  goDelivery() {
    wx.switchTab({ url: '/pages/delivery/delivery' });
  },

  /** 查看全部订单。 */
  goHistory() {
    wx.navigateTo({ url: '/pages/order-history/order-history' });
  },

  /** 返回菜单。 */
  goMenu() {
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  /** 顾客确认用餐完成：delivered → completed。 */
  async completeOrder() {
    if (this.data.acting) return;
    const confirmed = await ui.confirmModal({
      title: '确认用餐完成？',
      content: '确认后订单会归档为已完成，期待再次为您服务。',
      confirmText: '确认完成',
      cancelText: '再等等',
    });
    if (!confirmed) return;

    this.setData({ acting: true });
    try {
      await api.completeOrder(this.orderId);
      ui.toastSuccess('用餐愉快');
      this.justPlaced = false;
      await this.loadOrder(true);
    } catch (error) {
      console.warn('[订单详情] 确认完成失败：', error && error.code, error && error.message);
      ui.toastError(error);
      // 可能是订单状态已经变化（例如已被取消），重新拉一次让页面展示真实状态。
      await this.loadOrder(true);
    } finally {
      this.setData({ acting: false });
    }
  },

  /** 顾客取消订单：只有待接单状态可以取消。 */
  async cancelOrder() {
    if (this.data.acting) return;
    const confirmed = await ui.confirmModal({
      title: '确定取消订单吗？',
      content: '仅待接单的订单可以自助取消；取消后不会产生任何费用。',
      confirmText: '确认取消',
      cancelText: '不取消',
    });
    if (!confirmed) return;

    this.setData({ acting: true });
    try {
      await api.cancelOrder(this.orderId);
      ui.toastSuccess('订单已取消');
      this.justPlaced = false;
      await this.loadOrder(true);
    } catch (error) {
      console.warn('[订单详情] 取消订单失败：', error && error.code, error && error.message);
      ui.toastError(error);
      // 例如后厨刚刚接单，此时不能再取消；刷新后按钮会自动隐藏。
      await this.loadOrder(true);
    } finally {
      this.setData({ acting: false });
    }
  },

  /** 再来一单：把本单菜品原样放回餐盘，然后跳到菜单页。 */
  reorder() {
    const order = this.orderData;
    if (!order || !order.items || !order.items.length) {
      ui.toast('这张订单里没有可再次点的菜品');
      return;
    }
    const items = order.items.map((item) => ({ dishId: item.dishId, quantity: item.quantity }));
    cart.replaceWith(items);
    wx.switchTab({
      url: '/pages/menu/menu',
      success() {
        ui.toast('已加入餐盘，已售罄的菜品会自动忽略');
      },
    });
  },
});
