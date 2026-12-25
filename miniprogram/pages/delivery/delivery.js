/**
 * 配送进度页
 *
 * 页面回答顾客最关心的两个问题：
 * 1. “我的饭现在到哪儿了？”——用地图标出后厨、取餐点和骑手（配送中）的位置；
 * 2. “还要等多久？”——用后端根据订单状态估算的预计送达时间做倒计时展示。
 *
 * 说明：小程序没有采集骑手的实时 GPS，因此骑手图标是按“后厨 → 取餐点”
 * 路线比例绘制的示意位置，界面上会明确标注“示意”，不误导顾客。
 * 页面展示期间每 15 秒自动刷新一次，离开页面即停止。
 */

const api = require('../../utils/api');
const config = require('../../config/index');
const orderUtil = require('../../utils/order');
const poller = require('../../utils/poller');
const ui = require('../../utils/ui');
const app = getApp();

const KITCHEN_PIN = '../../assets/map/pin-kitchen.png';
const DEST_PIN = '../../assets/map/pin-destination.png';
const RIDER_PIN = '../../assets/map/pin-courier.png';

/** 判断一个坐标是否可以安全地交给地图组件。 */
function isValidPoint(point) {
  return Boolean(
    point &&
      Number.isFinite(Number(point.latitude !== undefined ? point.latitude : point.lat)) &&
      Number.isFinite(Number(point.longitude !== undefined ? point.longitude : point.lng))
  );
}

/** 把 { lat, lng } 转成地图组件认识的 { latitude, longitude }。 */
function toMapPoint(point) {
  return { latitude: Number(point.lat), longitude: Number(point.lng) };
}

/** 两个坐标之间的直线距离（公里），只用于展示“距取餐点约 xxx 米”。 */
function distanceKm(a, b) {
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const earthRadius = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 在两点之间按比例取一个“示意点”，t=0 是起点，t=1 是终点。 */
function pointAlong(from, to, t) {
  return {
    lat: from.lat + (to.lat - from.lat) * t,
    lng: from.lng + (to.lng - from.lng) * t,
  };
}

/** 中点坐标，作为地图默认视野中心。 */
function midpoint(a, b) {
  return { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
}

/**
 * 构造地图数据。
 *
 * @param {object} publicConfig 后端 /api/config 返回的园区配置
 * @param {object|null} selectedOrder 当前选中的订单（已装饰，含 status、spot）
 * @returns {{ lat:number, lng:number, scale:number, markers:Array, polyline:Array, includePoints:Array }}
 */
function buildMap(publicConfig, selectedOrder) {
  const kitchen = publicConfig && publicConfig.kitchen ? publicConfig.kitchen : null;
  const markers = [];
  const includePoints = [];
  const polyline = [];
  let center = { lat: 30.2741, lng: 120.1551 }; // 兜底坐标（杭州），仅在园区配置缺坐标时使用
  let scale = 13;

  if (selectedOrder && selectedOrder.spot) {
    // ---------- 有进行中的订单：显示后厨、取餐点和配送路线 ----------
    const dest = selectedOrder.spot;
    if (isValidPoint(kitchen)) {
      markers.push({
        id: 1,
        latitude: Number(kitchen.lat),
        longitude: Number(kitchen.lng),
        iconPath: KITCHEN_PIN,
        width: 40,
        height: 40,
        anchor: { x: 0.5, y: 1 },
        callout: {
          content: '胡家食堂 · 后厨',
          color: '#2B2118',
          fontSize: 11,
          bgColor: '#FFFCF7',
          padding: 6,
          borderRadius: 8,
          display: 'BYCLICK',
          textAlign: 'center',
        },
      });
      includePoints.push(toMapPoint(kitchen));
    }

    if (isValidPoint(dest)) {
      markers.push({
        id: 2,
        latitude: Number(dest.lat),
        longitude: Number(dest.lng),
        iconPath: DEST_PIN,
        width: 42,
        height: 42,
        anchor: { x: 0.5, y: 1 },
        callout: {
          content: selectedOrder.spot.name + '\n' + selectedOrder.spot.address,
          color: '#2B2118',
          fontSize: 11,
          bgColor: '#FFF7EA',
          padding: 8,
          borderRadius: 10,
          display: 'ALWAYS',
          textAlign: 'left',
        },
      });
      includePoints.push(toMapPoint(dest));
    }

    // 只有“配送中”才显示骑手的示意位置；待接单/备餐中显示骑手没有意义。
    if (selectedOrder.status === 'delivering' && isValidPoint(kitchen) && isValidPoint(dest)) {
      const riderPoint = pointAlong(kitchen, dest, 0.58);
      markers.push({
        id: 3,
        latitude: riderPoint.lat,
        longitude: riderPoint.lng,
        iconPath: RIDER_PIN,
        width: 42,
        height: 42,
        anchor: { x: 0.5, y: 1 },
        callout: {
          content: '骑手配送中（位置为示意）',
          color: '#B44422',
          fontSize: 11,
          bgColor: '#FFFCF7',
          padding: 6,
          borderRadius: 8,
          display: 'BYCLICK',
          textAlign: 'center',
        },
      });
    }

    if (isValidPoint(kitchen) && isValidPoint(dest)) {
      polyline.push({
        points: [toMapPoint(kitchen), toMapPoint(dest)],
        color: '#D4522B',
        width: 4,
        dottedLine: true,
      });
      center = midpoint(kitchen, dest);
      scale = 14;
    } else if (isValidPoint(dest)) {
      center = { lat: Number(dest.lat), lng: Number(dest.lng) };
      scale = 15;
    } else if (isValidPoint(kitchen)) {
      center = { lat: Number(kitchen.lat), lng: Number(kitchen.lng) };
    }
  } else {
    // ---------- 没有进行中的订单：展示园区后厨与全部取餐点 ----------
    if (isValidPoint(kitchen)) {
      markers.push({
        id: 1,
        latitude: Number(kitchen.lat),
        longitude: Number(kitchen.lng),
        iconPath: KITCHEN_PIN,
        width: 40,
        height: 40,
        anchor: { x: 0.5, y: 1 },
        callout: {
          content: '胡家食堂 · 后厨',
          color: '#2B2118',
          fontSize: 11,
          bgColor: '#FFFCF7',
          padding: 6,
          borderRadius: 8,
          display: 'BYCLICK',
          textAlign: 'center',
        },
      });
      includePoints.push(toMapPoint(kitchen));
      center = { lat: Number(kitchen.lat), lng: Number(kitchen.lng) };
    }

    const spots = (publicConfig && publicConfig.spots) || [];
    spots.forEach((spot, index) => {
      if (!isValidPoint(spot)) return;
      markers.push({
        id: index + 10,
        latitude: Number(spot.lat),
        longitude: Number(spot.lng),
        iconPath: DEST_PIN,
        width: 36,
        height: 36,
        anchor: { x: 0.5, y: 1 },
        callout: {
          content: spot.name,
          color: '#2B2118',
          fontSize: 11,
          bgColor: '#FFFCF7',
          padding: 6,
          borderRadius: 8,
          display: 'BYCLICK',
          textAlign: 'center',
        },
      });
      includePoints.push(toMapPoint(spot));
    });
  }

  // 只给地图传有效的 includePoints，避免个别配置缺坐标时地图白屏。
  const safeInclude = includePoints.filter(isValidPoint);
  return {
    lat: center.lat,
    lng: center.lng,
    scale,
    markers,
    polyline,
    includePoints: safeInclude.length >= 2 ? safeInclude : [],
  };
}

/** 给坐标数据补一个“地图组件格式”的合法性标记，方便 WXML 判断。 */
function pointIsValid(point) {
  return isValidPoint(point);
}

/** 多个进行中订单时，优先展示“配送中”，其次备餐中、待接单，最后已送达。 */
function pickDefaultOrder(orders) {
  const priority = { delivering: 0, preparing: 1, pending: 2, delivered: 3 };
  return orders
    .slice()
    .sort((a, b) => (priority[a.status] === undefined ? 9 : priority[a.status]) - (priority[b.status] === undefined ? 9 : priority[b.status]))[0];
}

Page({
  data: {
    loading: true,
    errorText: '',
    campusName: '',
    serviceHours: '',
    orders: [],
    selectedOrderId: 0,
    selectedOrder: null,
    hasOrders: false,
    mapReady: false,
    map: { lat: 30.2741, lng: 120.1551, scale: 13, markers: [], polyline: [], includePoints: [] },
    mapTitle: '园区取餐地图',
    mapLegendRider: false,
    mapCanNavigate: false,
    distanceText: '',
    spotAddressCopy: '',
  },

  onLoad() {
    this.hasLoadedOnce = false;
    this.publicConfig = app.globalData.config || null;
    this.loadData(false);
  },

  onShow() {
    if (this.hasLoadedOnce) this.loadData(true);
    poller.startAutoRefresh(this, () => this.loadData(true), config.POLL_INTERVAL);
  },

  onHide() {
    poller.stopAutoRefresh(this);
  },

  onUnload() {
    poller.stopAutoRefresh(this);
  },

  async onPullDownRefresh() {
    await this.loadData(true);
    wx.stopPullDownRefresh();
  },

  /** 拉取园区配置与进行中的订单，并更新地图和倒计时。 */
  async loadData(silent) {
    if (this.__loading) return;
    if (!silent) this.setData({ loading: true, errorText: '' });
    this.__loading = true;
    try {
      // 园区配置几乎不变，缓存在 app.globalData 中；没有缓存时再请求一次。
      let publicConfig = this.publicConfig || app.globalData.config;
      if (!publicConfig) {
        publicConfig = await api.getConfig();
        app.globalData.config = publicConfig;
      }
      this.publicConfig = publicConfig;

      const overview = await api.getCustomerOverview();
      const orders = (overview.activeOrders || []).map((order) => orderUtil.decorateOrder(order));
      // 骑手头像只显示姓氏，提前在 JS 里算好，避免在 WXML 表达式里取字符串下标。
      orders.forEach((order) => {
        order.riderInitial = order.rider && order.rider.name ? String(order.rider.name).slice(0, 1) : '骑';
      });
      const previousId = this.data.selectedOrderId;
      let selected = orders.find((order) => order.id === previousId) || pickDefaultOrder(orders) || null;

      if (selected) {
        const kitchenPoint = publicConfig.kitchen;
        if (isValidPoint(kitchenPoint) && isValidPoint(selected.spot)) {
          const km = distanceKm(kitchenPoint, selected.spot);
          selected.distanceText = km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(1) + ' km';
        }
      }

      const map = buildMap(publicConfig, selected);
      this.hasLoadedOnce = true;
      this.setData({
        loading: false,
        errorText: '',
        campusName: publicConfig.campusName || '',
        serviceHours: publicConfig.serviceHours || '',
        orders,
        hasOrders: orders.length > 0,
        selectedOrderId: selected ? selected.id : 0,
        selectedOrder: selected,
        mapReady: map.markers.length > 0,
        map,
        mapTitle: selected ? '实时配送地图' : '园区取餐地图',
        mapLegendRider: Boolean(selected && selected.status === 'delivering'),
        mapCanNavigate: Boolean(selected && selected.spot && pointIsValid(selected.spot)),
        // 把本单从后厨到取餐点的直线距离同步到页面数据，供“距后厨约”一栏显示。
        distanceText: selected && selected.distanceText ? selected.distanceText : '',
        spotAddressCopy: selected && selected.spot ? selected.spot.name + ' ' + selected.spot.address : '',
      });
    } catch (error) {
      console.warn('[配送] 加载失败：', error && error.message);
      if (silent && this.hasLoadedOnce) return; // 后台刷新失败保留旧画面，下一轮自动重试
      this.setData({
        loading: false,
        errorText: (error && error.message) || '配送进度加载失败，请稍后重试',
      });
    } finally {
      this.__loading = false;
    }
  },

  /** 切换查看另一张进行中的订单。 */
  onSelectOrder(event) {
    const id = Number(event.currentTarget.dataset.id);
    const selected = this.data.orders.find((order) => order.id === id);
    if (!selected || !this.publicConfig) return;
    this.applySelection(selected);
  },

  /** 把选中的订单同步到地图、状态卡片与导航按钮。 */
  applySelection(selected) {
    const map = buildMap(this.publicConfig, selected);
    this.setData({
      selectedOrderId: selected.id,
      selectedOrder: selected,
      map,
      mapTitle: '实时配送地图',
      mapLegendRider: selected.status === 'delivering',
      mapCanNavigate: Boolean(selected.spot && pointIsValid(selected.spot)),
      spotAddressCopy: selected && selected.spot ? selected.spot.name + ' ' + selected.spot.address : '',
    });
  },

  /** 点击地图标记时，简单提示这个点是什么（callout 已展示主要内容）。 */
  onMarkerTap(event) {
    const markerId = Number(event.detail && event.detail.markerId);
    const selected = this.data.selectedOrder;
    if (selected && markerId === 1) ui.toast('这里是胡家食堂后厨，饭菜从这里出发');
    if (selected && markerId === 2) ui.toast('这里是你的取餐点：' + selected.spot.name);
    if (selected && markerId === 3) ui.toast('骑手位置为路线示意，请以电话联系为准');
  },

  /** 复制取餐点地址，方便顾客粘贴到其他地图 App。 */
  copyAddress() {
    if (!this.data.spotAddressCopy) return;
    wx.setClipboardData({
      data: this.data.spotAddressCopy,
      success: () => ui.toastSuccess('地址已复制'),
    });
  },

  /** 调起微信内置地图，导航到当前订单的取餐点。 */
  openNavigation() {
    const selected = this.data.selectedOrder;
    if (!selected || !selected.spot || !pointIsValid(selected.spot)) {
      ui.toast('暂时没有可导航的取餐点');
      return;
    }
    wx.openLocation({
      latitude: Number(selected.spot.lat),
      longitude: Number(selected.spot.lng),
      name: selected.spot.name,
      address: selected.spot.address,
      scale: 17,
      fail: () => ui.toast('暂时无法打开地图，可以先复制地址后使用其他地图导航'),
    });
  },

  /** 拨打骑手电话；骑手还没接单时给出说明而不是报错。 */
  callRider() {
    const selected = this.data.selectedOrder;
    const phone = selected && selected.rider ? selected.rider.phone : '';
    if (!phone) {
      ui.toast('骑手接单后会在这里显示联系电话');
      return;
    }
    wx.makePhoneCall({
      phoneNumber: String(phone),
      fail: () => {},
    });
  },

  /** 跳转到订单详情查看菜品与完整动态。 */
  viewOrderDetail() {
    const selected = this.data.selectedOrder;
    if (!selected) return;
    wx.navigateTo({ url: '/pages/order-detail/order-detail?id=' + selected.id });
  },

  /** 没有进行中订单时，引导去菜单点餐。 */
  goMenu() {
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  /** 错误态：重新加载。 */
  retry() {
    this.loadData(false);
  },
});
