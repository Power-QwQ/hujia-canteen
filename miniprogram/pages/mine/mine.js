/**
 * “我的”页面
 *
 * 顾客的账户中心，聚合了：
 * - 账户卡片：昵称、部门、脱敏手机号与登录方式，点击可进入个人资料编辑；
 * - 订单概览：进行中的订单、累计订单数量，以及去点餐的快捷入口；
 * - 功能入口：我的订单、个人资料、消息与通知、帮助与反馈、关于胡家食堂；
 * - 员工通道提示：只负责把员工引导到“员工专用”标签页，不会替顾客登录员工账号。
 *
 * 每次回到本页都会静默刷新，保证资料、订单数量与未读数是最新的。
 */

const api = require('../../utils/api');
const config = require('../../config/index');
const format = require('../../utils/format');
const orderUtil = require('../../utils/order');
const ui = require('../../utils/ui');
const app = getApp();

/** 帮助弹窗里的常见问题，内容与后端业务规则保持一致。 */
const FAQS = [
  {
    q: '下单后怎么付款？',
    a: '本小程序只负责点餐，不收取在线支付。请到取餐点取餐时，按订单金额线下结算。',
  },
  {
    q: '什么时候可以取餐？要等多久？',
    a: '后厨接单并备餐完成后，骑手会把餐送到你选择的取餐点。可以打开“配送”页查看位置和预计剩余时间。',
  },
  {
    q: '下错单了怎么取消？',
    a: '订单处于“待接单”时，可以在订单详情页自行取消；后厨接单后如需取消，请联系食堂工作人员处理。',
  },
  {
    q: '取到餐之后要做什么？',
    a: '拿到餐后，请打开订单详情页底部，点击“确认用餐完成”。这样订单才会归档到历史记录里。',
  },
  {
    q: '员工在哪里打卡、处理订单？',
    a: '请点击底部“员工专用”，使用工号和密码登录员工账号。顾客点餐与员工功能相互独立，不会互相影响。',
  },
];

/** 根据登录方式生成一句顾客能看懂的说明。 */
function loginModeText(user) {
  if (user && user.loginMode === 'wechat') return '微信快捷登录';
  return '设备快捷登录';
}

Page({
  data: {
    loading: true,
    errorText: '',
    user: { id: 0, name: '', department: '', phone: '', avatarText: '客', loginMode: 'device' },
    userInitial: '客',
    phoneText: '尚未填写手机号',
    loginModeLabel: '设备快捷登录',
    stats: { activeTotal: 0, totalOrders: 0, unreadCount: 0 },
    activeOrder: null,
    hasActiveOrder: false,
    campusName: '',
    serviceHours: '',
    version: '',
    faqs: FAQS,
    showSheet: false,
    sheetType: 'help',
  },

  onLoad() {
    this.hasLoadedOnce = false;
    this.loadData(false);
  },

  onShow() {
    // 从资料编辑页、订单详情页返回时静默刷新一次；首次进入由 onLoad 负责。
    if (this.hasLoadedOnce) this.loadData(true);
  },

  async onPullDownRefresh() {
    await this.loadData(true);
    wx.stopPullDownRefresh();
  },

  /** 并行加载账户、订单概况、未读数和园区配置。 */
  async loadData(silent) {
    if (this.__loading) return;
    if (!silent) this.setData({ loading: true, errorText: '' });
    this.__loading = true;
    try {
      const cachedConfig = app.globalData.config;
      const results = await Promise.all([
        api.getCustomerMe(),
        api.getCustomerOverview(),
        api.getOrders({ status: 'all', limit: 1, offset: 0 }),
        cachedConfig ? Promise.resolve(cachedConfig) : api.getConfig(),
      ]);
      const user = results[0] || {};
      const overview = results[1] || {};
      const orderPage = results[2] || {};
      const publicConfig = results[3] || {};
      app.globalData.config = publicConfig;

      // 找出最值得展示的一张进行中订单：优先配送中，其次备餐中、待接单、已送达。
      const activeOrders = (overview.activeOrders || []).map((order) => orderUtil.decorateOrder(order));
      const priority = { delivering: 0, preparing: 1, pending: 2, delivered: 3 };
      activeOrders.sort(
        (a, b) =>
          (priority[a.status] === undefined ? 9 : priority[a.status]) -
          (priority[b.status] === undefined ? 9 : priority[b.status])
      );
      const activeOrder = activeOrders[0] || null;

      const avatarText = user.avatarText || String(user.name || '客').slice(0, 1) || '客';
      this.hasLoadedOnce = true;
      this.setData({
        loading: false,
        errorText: '',
        user,
        userInitial: avatarText,
        phoneText: user.phone ? format.maskPhone(user.phone) : '尚未填写手机号',
        loginModeLabel: loginModeText(user),
        stats: {
          activeTotal: Number(overview.activeTotal || 0),
          totalOrders: Number(orderPage.total || 0),
          unreadCount: Number(overview.unreadCount || 0),
        },
        activeOrder,
        hasActiveOrder: Boolean(activeOrder),
        campusName: publicConfig.campusName || '',
        serviceHours: publicConfig.serviceHours || '',
        version: publicConfig.version || '',
      });
    } catch (error) {
      console.warn('[我的] 加载失败：', error && error.message);
      if (silent && this.hasLoadedOnce) return; // 静默刷新失败时保留旧数据，下次进入或下拉时再试
      this.setData({
        loading: false,
        errorText: (error && error.message) || '个人中心加载失败，请稍后重试',
      });
    } finally {
      this.__loading = false;
    }
  },

  /** 错误态重试。 */
  retry() {
    this.loadData(false);
  },

  /** 点击账户卡片或“个人资料”：编辑昵称、手机号、部门。 */
  goProfile() {
    wx.navigateTo({ url: '/pages/profile/profile' });
  },

  /** 查看全部订单。 */
  goOrders() {
    wx.navigateTo({ url: '/pages/order-history/order-history' });
  },

  /** 切到消息标签页。 */
  goMessages() {
    wx.switchTab({ url: '/pages/messages/messages' });
  },

  /** 点击进行中的订单，直达订单详情。 */
  goActiveOrder() {
    if (!this.data.activeOrder) return;
    wx.navigateTo({ url: '/pages/order-detail/order-detail?id=' + this.data.activeOrder.id });
  },

  /** 没有进行中订单时，去菜单点餐。 */
  goMenu() {
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  /** 员工通道：只切换到“员工专用”页，由员工自己输入工号与密码登录。 */
  goStaff() {
    wx.switchTab({ url: '/pages/staff/staff' });
  },

  /** 打开帮助或关于弹窗。 */
  openSheet(event) {
    const type = event.currentTarget.dataset.type === 'about' ? 'about' : 'help';
    this.setData({ showSheet: true, sheetType: type });
  },

  /** 关闭弹窗。 */
  closeSheet() {
    this.setData({ showSheet: false });
  },

  /** 阻止弹窗面板上的点击冒泡到遮罩，也用于 catchtouchmove 阻止背景滚动。 */
  noop() {},
});
