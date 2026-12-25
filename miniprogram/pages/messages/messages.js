/**
 * 消息中心
 *
 * 这里汇总两类消息：
 * 1. 订单通知：后厨接单、骑手出发、订单送达等节点会自动生成一条通知，点开可直达订单详情；
 * 2. 食堂公告：营业时间调整、今日推荐等面向所有顾客的通知。
 *
 * 未读的订单通知会高亮并显示小红点；页面展示期间每 15 秒自动刷新一次，
 * 离开页面时停止轮询。
 */

const api = require('../../utils/api');
const config = require('../../config/index');
const format = require('../../utils/format');
const poller = require('../../utils/poller');
const ui = require('../../utils/ui');

Page({
  data: {
    loading: true,
    errorText: '',
    unreadCount: 0,
    hasUnread: false,
    notifications: [],
    announcements: [],
    totalCount: 0,
    markingAll: false,
  },

  onLoad() {
    this.hasLoadedOnce = false;
    this.loadMessages(false);
  },

  onShow() {
    // 从订单详情返回或切回前台时刷新一次；首次进入由 onLoad 负责，避免重复请求。
    if (this.hasLoadedOnce) this.loadMessages(true);
    poller.startAutoRefresh(this, () => this.loadMessages(true), config.POLL_INTERVAL);
  },

  onHide() {
    poller.stopAutoRefresh(this);
  },

  onUnload() {
    poller.stopAutoRefresh(this);
  },

  async onPullDownRefresh() {
    await this.loadMessages(true);
    wx.stopPullDownRefresh();
  },

  /** 拉取消息列表与未读数。 */
  async loadMessages(silent) {
    if (silent && this.__loading) return;
    if (!silent) this.setData({ loading: true, errorText: '' });
    this.__loading = true;
    try {
      const data = await api.getMessages();
      const notifications = (data.notifications || []).map((item) => {
        const meta = format.eventMeta(item.eventType);
        return Object.assign({}, item, {
          glyph: meta.glyph,
          tone: meta.tone,
          timeText: format.relativeTime(item.createdAt),
          read: Boolean(item.read),
        });
      });
      const announcements = (data.announcements || []).map((item) =>
        Object.assign({}, item, { timeText: format.relativeTime(item.createdAt) })
      );
      // 置顶公告排在最前面，其余保持后端返回的顺序。
      announcements.sort((a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)));
      const unreadCount = Number(data.unreadCount || 0);
      this.hasLoadedOnce = true;
      this.setData({
        loading: false,
        errorText: '',
        unreadCount,
        hasUnread: unreadCount > 0,
        notifications,
        announcements,
        totalCount: notifications.length + announcements.length,
      });
    } catch (error) {
      console.warn('[消息] 加载失败：', error && error.message);
      if (silent && this.hasLoadedOnce) return; // 后台刷新失败保留旧内容，下一轮重试
      this.setData({
        loading: false,
        errorText: (error && error.message) || '消息加载失败，请稍后重试',
      });
    } finally {
      this.__loading = false;
    }
  },

  /**
   * 点击一条订单通知：先标为已读，再根据是否有 orderId 决定跳转订单详情还是仅提示。
   */
  async onNotificationTap(event) {
    const index = Number(event.currentTarget.dataset.index);
    const item = this.data.notifications[index];
    if (!item) return;

    if (!item.read) {
      // 先更新界面，让点击反馈立刻可见；接口失败时下一轮刷新会纠正。
      const notifications = this.data.notifications.map((entry, entryIndex) =>
        entryIndex === index ? Object.assign({}, entry, { read: true }) : entry
      );
      const unreadCount = Math.max(0, this.data.unreadCount - 1);
      this.setData({ notifications, unreadCount, hasUnread: unreadCount > 0 });
      api.markMessagesRead([item.id]).catch((error) => {
        console.warn('[消息] 标记已读失败：', error && error.message);
      });
    }

    if (item.orderId) {
      wx.navigateTo({ url: '/pages/order-detail/order-detail?id=' + item.orderId });
    } else {
      ui.toast('这是一条订单动态，当前没有可跳转的订单');
    }
  },

  /** 一键把全部订单通知标为已读。 */
  async markAllRead() {
    if (this.data.markingAll || this.data.unreadCount <= 0) return;
    this.setData({ markingAll: true });
    try {
      await api.markMessagesRead();
      const notifications = this.data.notifications.map((item) => Object.assign({}, item, { read: true }));
      this.setData({
        notifications,
        unreadCount: 0,
        hasUnread: false,
      });
      ui.toastSuccess('已全部标为已读');
    } catch (error) {
      console.warn('[消息] 全部已读失败：', error && error.message);
      ui.toastError(error);
    } finally {
      this.setData({ markingAll: false });
    }
  },

  /** 错误态：重新加载。 */
  retry() {
    this.loadMessages(false);
  },

  /** 空状态：去点餐。 */
  goMenu() {
    wx.switchTab({ url: '/pages/menu/menu' });
  },
});
