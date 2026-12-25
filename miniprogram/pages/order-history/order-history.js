/**
 * 我的订单（历史订单）页
 *
 * 支持按“全部 / 进行中 / 已完成 / 已取消”筛选，并支持下拉刷新与上拉加载更多。
 * 页面只负责展示与跳转，订单的金额、状态文案、进度等都由 utils/order.js 统一计算。
 */

const api = require('../../utils/api');
const cart = require('../../utils/cart');
const orderView = require('../../utils/order');
const ui = require('../../utils/ui');

/** 每页加载的订单数量；后端允许范围内取较小值，首屏更快。 */
const PAGE_SIZE = 10;

/** 四个筛选标签；key 会直接作为 status 参数传给后端。 */
const TABS = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'completed', label: '已完成' },
  { key: 'cancelled', label: '已取消' },
];

/** 不同标签下的空状态文案。 */
const EMPTY_COPY = {
  all: { title: '还没有点过餐', desc: '今天想吃点什么？去菜单看看后厨准备了哪些好菜。' },
  active: { title: '暂时没有进行中的订单', desc: '下单后可以在这里实时查看后厨备餐与骑手配送进度。' },
  completed: { title: '还没有已完成的订单', desc: '用餐后确认完成，订单就会归档到这里。' },
  cancelled: { title: '没有已取消的订单', desc: '取消的订单会保存在这里，方便随时核对。' },
};

Page({
  data: {
    tabs: TABS,
    activeTab: 'all',
    loading: true,
    loadingMore: false,
    errorText: '',
    orders: [],
    total: 0,
    hasMore: false,
    emptyTitle: EMPTY_COPY.all.title,
    emptyDesc: EMPTY_COPY.all.desc,
  },

  onLoad(options) {
    const wanted = options && options.status;
    const activeTab = TABS.some((tab) => tab.key === wanted) ? wanted : 'all';
    this.requestSeq = 0;
    this.hasLoadedOnce = false;
    this.applyTab(activeTab);
    this.loadList({ reset: true, silent: false });
  },

  onShow() {
    // 从详情页返回时刷新列表，保证状态、金额与最新进度一致。
    if (this.hasLoadedOnce) {
      this.loadList({ reset: true, silent: true });
    }
  },

  async onPullDownRefresh() {
    await this.loadList({ reset: true, silent: true });
    wx.stopPullDownRefresh();
  },

  onReachBottom() {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return;
    this.loadList({ reset: false, silent: true });
  },

  /** 设置当前标签及对应的空状态文案。 */
  applyTab(tabKey) {
    const copy = EMPTY_COPY[tabKey] || EMPTY_COPY.all;
    this.setData({
      activeTab: tabKey,
      emptyTitle: copy.title,
      emptyDesc: copy.desc,
    });
  },

  /** 切换筛选标签：清空旧列表并重新加载第一页。 */
  onTabChange(event) {
    const key = event.currentTarget.dataset.key;
    if (!key || key === this.data.activeTab) return;
    this.applyTab(key);
    this.setData({ orders: [], total: 0, hasMore: false, errorText: '' });
    this.loadList({ reset: true, silent: false });
  },

  /**
   * 加载订单列表。
   * @param {object} options reset=true 表示重新从第一页加载；silent=true 表示页面已有内容时不显示整页 loading
   */
  async loadList(options) {
    const reset = Boolean(options && options.reset);
    const silent = Boolean(options && options.silent);
    const tab = this.data.activeTab;

    if (reset) {
      // 每次重置都换一个序号；晚到的旧请求（例如切换标签前的请求）会因为这个序号不匹配而被丢弃。
      this.requestSeq += 1;
      if (!silent) this.setData({ loading: true, errorText: '' });
    } else {
      if (this.data.loadingMore) return;
      this.setData({ loadingMore: true });
    }
    const seq = this.requestSeq;

    try {
      const params = {
        limit: PAGE_SIZE,
        offset: reset ? 0 : this.data.orders.length,
      };
      if (tab !== 'all') params.status = tab;
      const result = await api.getOrders(params);
      if (seq !== this.requestSeq) return; // 标签已经切换，本次结果作废

      const rawItems = (result && result.items) || [];
      const fresh = rawItems.map((raw) => this.buildListItem(raw));
      const orders = reset ? fresh : this.data.orders.concat(fresh);
      const total = Number((result && result.total) || 0);
      this.hasLoadedOnce = true;
      this.setData({
        loading: false,
        loadingMore: false,
        errorText: '',
        orders,
        total,
        hasMore: orders.length < total && fresh.length > 0,
      });
    } catch (error) {
      if (seq !== this.requestSeq) return;
      console.warn('[我的订单] 加载失败：', error && error.message);
      if (silent && this.data.orders.length) {
        // 已有列表时只轻提示，不清空内容。
        ui.toastError(error);
        this.setData({ loadingMore: false });
        return;
      }
      this.setData({
        loading: false,
        loadingMore: false,
        errorText: (error && error.message) || '订单加载失败，请稍后重试',
      });
    }
  },

  /** 在通用订单视图上补充列表卡片需要的一句提示与右侧操作文案。 */
  buildListItem(raw) {
    const order = orderView.decorateOrder(raw);
    if (order.status === 'delivered') {
      order.footHint = '已送达，取餐后请确认完成';
      order.footAction = '去确认';
    } else if (order.status === 'completed') {
      order.footHint = '已完成 · 感谢您的认可';
      order.footAction = '';
    } else if (order.status === 'cancelled') {
      order.footHint = '已取消' + (order.cancelReason ? ' · ' + order.cancelReason : '');
      order.footAction = '';
    } else {
      order.footHint = order.etaMinutesSafe > 0 ? '预计还需 ' + order.etaMinutesSafe + ' 分钟' : '后厨马上就好';
      order.footAction = '查看进度';
    }
    // 列表缩略图：优先展示第一道菜的照片。
    order.thumb = order.items.length ? order.items[0].image : '';
    return order;
  },

  /** 点击订单卡片进入详情。 */
  openOrder(event) {
    const id = Number(event.currentTarget.dataset.id);
    if (!id) return;
    wx.navigateTo({ url: '/pages/order-detail/order-detail?id=' + id });
  },

  /** 已结束订单的“再来一单”：把菜品放回餐盘并跳到菜单。 */
  quickReorder(event) {
    const id = Number(event.currentTarget.dataset.id);
    const order = this.data.orders.find((item) => item.id === id);
    if (!order || !order.items.length) {
      ui.toast('这张订单里没有可再次点的菜品');
      return;
    }
    cart.replaceWith(order.items.map((item) => ({ dishId: item.dishId, quantity: item.quantity })));
    wx.switchTab({
      url: '/pages/menu/menu',
      success() {
        ui.toast('已加入餐盘，已售罄的菜品会自动忽略');
      },
    });
  },

  /** 空状态：去菜单点餐。 */
  goMenu() {
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  /** 错误态：重新加载。 */
  retry() {
    this.loadList({ reset: true, silent: false });
  },
});
