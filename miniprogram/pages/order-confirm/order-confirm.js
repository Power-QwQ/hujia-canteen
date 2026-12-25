/**
 * 确认订单页
 *
 * 顾客从菜单点“去结算”后进入这里，依次完成四件事：
 * 1. 选择取餐点（骑手会把餐送到这个位置）；
 * 2. 填写取餐人姓名、手机号（方便骑手到达时联系）；
 * 3. 核对菜品、数量与金额；
 * 4. 点击“确认下单”，把订单提交给后端。
 *
 * 几个重要的设计：
 * - 页面不信任本地价格，展示前会用最新菜单重新核对一次；
 * - 每次进入页面生成一个“请求号” requestId，网络抖动重复点击也只会产生一张订单；
 * - 下单成功后只清理本单已点的菜品，不会误删顾客后来新加的菜。
 */

const api = require('../../utils/api');
const cart = require('../../utils/cart');
const format = require('../../utils/format');
const session = require('../../utils/session');
const ui = require('../../utils/ui');
const config = require('../../config/index');

/** 单笔订单最多可点的总份数，与后端限制保持一致。 */
const MAX_ORDER_QUANTITY = 30;

/** 手机号格式：中国大陆 11 位手机号。 */
const PHONE_PATTERN = /^1[3-9]\d{9}$/;

/** 生成一个符合后端规则（8-64 位字母、数字、下划线、连字符）的请求号。 */
function makeRequestId() {
  return 'hj-' + Date.now().toString(36) + '-' + session.randomString(20);
}

Page({
  data: {
    loading: true,
    errorText: '',

    // 餐盘内容（已用最新菜单核价）
    empty: false,
    entries: [],
    itemCount: 0,
    itemsTotalText: '¥0',
    totalText: '¥0',
    tooMany: false,

    // 取餐点与联系人
    spots: [],
    spotId: 0,
    contactName: '',
    contactPhone: '',
    remark: '',
    remarkLength: 0,

    // 结算说明
    paymentLabel: '到点线下结算',
    paymentNote: '小程序不收取在线支付，取餐时请按订单金额线下结算。',
    serviceHours: '',

    submitting: false,
  },

  onLoad() {
    // 请求号在页面创建时固定下来：如果“下单成功但回包丢失”，再次点击会复用同一个请求号，
    // 后端能识别为同一单并返回原订单，避免重复下单。
    this.requestId = makeRequestId();
    this.loadPage({ silent: false });
  },

  onShow() {
    // 从后台切回前台时刷新价格与库存；首次进入由 onLoad 负责加载，这里不重复请求。
    if (this.hasLoadedOnce) {
      this.loadPage({ silent: true });
    }
  },

  /** 加载最新菜单、门店配置与顾客资料，并重建订单预览。 */
  async loadPage(options) {
    const silent = Boolean(options && options.silent);
    if (!silent) this.setData({ loading: true, errorText: '' });

    try {
      const results = await Promise.all([
        api.getMenu(),
        api.getConfig(),
        api.getCustomerMe().catch(() => null),
      ]);
      const menu = results[0];
      const publicConfig = results[1];
      const profile = results[2];
      this.hasLoadedOnce = true;
      this.menuData = menu;
      this.publicConfig = publicConfig;

      // 用最新菜单核对餐盘：已售罄、已下架的菜会被自动排除。
      const cartMap = cart.read();
      const view = cart.buildView(cartMap, menu.dishes);
      const entries = view.entries.map((entry) => ({
        dishId: entry.dishId,
        name: entry.dish.name,
        image: entry.dish.image,
        quantity: entry.quantity,
        unitPriceText: format.formatPrice(entry.dish.priceCents),
        subtotalText: format.formatPrice(entry.subtotalCents),
      }));

      const spots = publicConfig.spots || [];
      let spotId = Number(this.data.spotId) || 0;
      if (!spots.some((spot) => spot.id === spotId)) {
        // 上次选的取餐点可能已停用；若本地保存过且仍有效则恢复，否则让顾客重新选择。
        const savedSpotId = Number(wx.getStorageSync(config.STORAGE_KEYS.LAST_SPOT)) || 0;
        spotId = spots.some((spot) => spot.id === savedSpotId) ? savedSpotId : 0;
      }

      // 联系人信息：优先保留用户正在输入的内容；首次进入用上次下单信息或账号资料填充。
      let contactName = this.data.contactName;
      let contactPhone = this.data.contactPhone;
      if (!contactName && !contactPhone) {
        const saved = wx.getStorageSync(config.STORAGE_KEYS.LAST_CONTACT);
        if (saved && typeof saved === 'object') {
          contactName = saved.name || '';
          contactPhone = saved.phone || '';
        }
        if (!contactName && profile && profile.name) contactName = profile.name;
        if (!contactPhone && profile && profile.phone) contactPhone = profile.phone;
      }

      const payment = publicConfig.payment || {};
      this.setData({
        loading: false,
        errorText: '',
        empty: entries.length === 0,
        entries,
        itemCount: view.count,
        itemsTotalText: format.formatPrice(view.totalCents),
        totalText: format.formatPrice(view.totalCents),
        tooMany: view.count > MAX_ORDER_QUANTITY,
        spots,
        spotId,
        contactName: String(contactName).slice(0, 20),
        contactPhone: String(contactPhone).slice(0, 11),
        paymentLabel: payment.label || '到点线下结算',
        paymentNote: payment.note || '小程序不收取在线支付，取餐时请按订单金额线下结算。',
        serviceHours: publicConfig.serviceHours || '',
      });
    } catch (error) {
      console.warn('[确认订单] 加载失败：', error && error.message);
      if (silent) {
        ui.toastError(error);
        return;
      }
      this.setData({
        loading: false,
        errorText: (error && error.message) || '订单信息加载失败，请稍后重试',
      });
    }
  },

  /** 重试加载。 */
  retry() {
    this.loadPage({ silent: false });
  },

  /** 选择取餐点。 */
  onSpotChange(event) {
    const spotId = Number(event.currentTarget.dataset.id);
    if (!spotId || spotId === this.data.spotId) return;
    this.setData({ spotId });
  },

  /** 输入取餐人姓名。 */
  onNameInput(event) {
    this.setData({ contactName: event.detail.value });
  },

  /** 输入手机号（只接受数字，最多 11 位）。 */
  onPhoneInput(event) {
    const digits = String(event.detail.value || '').replace(/\D/g, '').slice(0, 11);
    this.setData({ contactPhone: digits });
  },

  /** 输入备注。 */
  onRemarkInput(event) {
    const remark = String(event.detail.value || '');
    this.setData({ remark, remarkLength: remark.length });
  },

  /** 校验表单；不通过时用轻提示告诉顾客哪一项需要修改。 */
  validateForm() {
    const name = String(this.data.contactName || '').trim();
    const phone = String(this.data.contactPhone || '').trim();
    const remark = String(this.data.remark || '').trim();
    if (!this.data.spotId) {
      ui.toast('请先选择取餐点');
      return false;
    }
    if (name.length < 1 || name.length > 20) {
      ui.toast('请填写取餐人姓名（1-20 个字）');
      return false;
    }
    if (!PHONE_PATTERN.test(phone)) {
      ui.toast('请填写正确的 11 位手机号，方便骑手联系你');
      return false;
    }
    if (remark.length > 100) {
      ui.toast('备注最多填写 100 个字');
      return false;
    }
    if (this.data.itemCount > MAX_ORDER_QUANTITY) {
      ui.toast('单笔订单最多 ' + MAX_ORDER_QUANTITY + ' 份，请减少数量或分两单下单');
      return false;
    }
    return true;
  },

  /** 提交订单。按钮在请求期间会锁定，防止连续点击。 */
  async submitOrder() {
    if (this.data.submitting) return;
    if (this.data.empty) {
      ui.toast('餐盘还是空的，先去选几道菜吧');
      return;
    }
    if (!this.validateForm()) return;

    this.setData({ submitting: true });
    const payload = {
      requestId: this.requestId,
      items: this.data.entries.map((entry) => ({ dishId: entry.dishId, quantity: entry.quantity })),
      spotId: this.data.spotId,
      contactName: String(this.data.contactName).trim(),
      contactPhone: String(this.data.contactPhone).trim(),
      remark: String(this.data.remark || '').trim(),
    };

    try {
      const result = await api.createOrder(payload);
      const order = result && result.order;
      if (!order || !order.id) {
        // 极少见：后端返回结构异常。提示顾客去订单列表确认，避免盲目再次下单。
        ui.toast('订单已提交，请到“我的订单”查看结果');
        return;
      }

      // 下单成功：只从餐盘移除本单包含的菜品。
      cart.removeMany(this.data.entries.map((entry) => entry.dishId));
      try {
        wx.setStorageSync(config.STORAGE_KEYS.LAST_CONTACT, {
          name: payload.contactName,
          phone: payload.contactPhone,
        });
        wx.setStorageSync(config.STORAGE_KEYS.LAST_SPOT, this.data.spotId);
      } catch (storageError) {
        console.warn('[确认订单] 保存常用信息失败：', storageError && storageError.message);
      }

      // redirectTo 会替换当前页面：顾客按返回时回到菜单，而不是再次回到结算页。
      wx.redirectTo({
        url: '/pages/order-detail/order-detail?id=' + order.id + '&justPlaced=1',
      });
    } catch (error) {
      console.warn('[确认订单] 提交失败：', error && error.code, error && error.message);
      // 菜品售罄/下架：提示后重新拉取菜单，页面会自动剔除失效菜品。
      if (error && (error.code === 'DISH_SOLD_OUT' || error.code === 'DISH_UNAVAILABLE')) {
        ui.toastError(error);
        this.loadPage({ silent: true });
        return;
      }
      ui.toastError(error);
    } finally {
      this.setData({ submitting: false });
    }
  },

  /** 返回菜单继续选菜。 */
  backToMenu() {
    wx.navigateBack({
      fail() {
        // 如果页面栈里没有上一页（例如从分享卡片直接进入），就切换回菜单首页。
        wx.switchTab({ url: '/pages/menu/menu' });
      },
    });
  },
});
