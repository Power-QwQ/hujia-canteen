/**
 * 配送地图的数据构造。
 *
 * 说明：我们没有购买腾讯位置服务的路线规划额度，所以地图上的路线是一条
 * “后厨 → 取餐点”的示意弧线，用来说明方向；真正的前往路线请点击“导航”，
 * 由微信内置地图给出步行/驾车方案。地图坐标来自后端配置（GCJ-02）。
 */

const config = require('../config/index');

/** 地图标注图标（相对小程序根目录的绝对路径）。 */
const ICONS = {
  kitchen: '/assets/map/pin-kitchen.png',
  destination: '/assets/map/pin-destination.png',
  courier: '/assets/map/pin-courier.png',
};

/** 判断一个点是否含有合法经纬度。 */
function validPoint(point) {
  return Boolean(
    point &&
      Number.isFinite(Number(point.lat)) &&
      Number.isFinite(Number(point.lng)) &&
      Math.abs(Number(point.lat)) <= 90 &&
      Math.abs(Number(point.lng)) <= 180
  );
}

/** 生成一个带气泡说明的地图标记。 */
function marker(id, point, iconPath, content) {
  return {
    id,
    latitude: Number(point.lat),
    longitude: Number(point.lng),
    iconPath,
    width: 32,
    height: 42,
    anchor: { x: 0.5, y: 1 },
    callout: {
      content,
      color: '#2E241B',
      fontSize: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: '#EBDCCB',
      bgColor: '#FFFCF7',
      padding: 8,
      display: 'BYCLICK',
      textAlign: 'center',
    },
  };
}

/** 计算一组坐标的中心点。 */
function centerOf(points) {
  const total = points.reduce(
    (acc, point) => ({ lat: acc.lat + Number(point.lat), lng: acc.lng + Number(point.lng) }),
    { lat: 0, lng: 0 }
  );
  return { lat: total.lat / points.length, lng: total.lng / points.length };
}

/**
 * 生成“后厨 → 某个取餐点”的路线视图。
 * 如果坐标缺失，返回一个安全的空视图，页面不至于崩溃。
 */
function buildRoute(origin, destination, destinationLabel) {
  if (!validPoint(origin) || !validPoint(destination)) {
    return { latitude: 30.2085, longitude: 120.2118, scale: config.MAP_DEFAULT_SCALE, markers: [], polyline: [], includePoints: [] };
  }
  const oLat = Number(origin.lat);
  const oLng = Number(origin.lng);
  const dLat = Number(destination.lat);
  const dLng = Number(destination.lng);

  // 取中点后向一侧偏移，得到一条略带弧度的示意路线（偏移量与两点距离成正比）。
  const midLat = (oLat + dLat) / 2 + (dLng - oLng) * 0.22;
  const midLng = (oLng + dLng) / 2 - (dLat - oLat) * 0.22;
  const points = [
    { latitude: oLat, longitude: oLng },
    { latitude: midLat, longitude: midLng },
    { latitude: dLat, longitude: dLng },
  ];

  return {
    latitude: midLat,
    longitude: midLng,
    scale: config.MAP_DEFAULT_SCALE,
    markers: [
      marker(1, origin, ICONS.kitchen, '后厨 · ' + (origin.name || '胡家食堂')),
      marker(2, destination, ICONS.destination, '取餐点 · ' + (destinationLabel || destination.name || '')),
    ],
    polyline: [
      { points, color: '#D4522B', width: 5, dottedLine: true, arrowLine: true },
    ],
    includePoints: points,
  };
}

/**
 * 生成园区总览地图：后厨 + 全部取餐点。
 * 用于顾客当前没有进行中订单时，提前了解去哪儿取餐。
 */
function buildOverviewMap(kitchen, spots) {
  const validSpots = (spots || []).filter(validPoint);
  if (!validPoint(kitchen) || validSpots.length === 0) {
    return { latitude: 30.2085, longitude: 120.2118, scale: config.MAP_DEFAULT_SCALE, markers: [], polyline: [], includePoints: [] };
  }
  const markers = [marker(1, kitchen, ICONS.kitchen, '后厨 · ' + (kitchen.name || '胡家食堂'))];
  const includePoints = [{ latitude: Number(kitchen.lat), longitude: Number(kitchen.lng) }];
  const polyline = [];

  validSpots.forEach((spot, index) => {
    markers.push(marker(index + 2, spot, ICONS.destination, (index + 1) + ' · ' + spot.name));
    includePoints.push({ latitude: Number(spot.lat), longitude: Number(spot.lng) });
    // 从后厨向每个取餐点画一条很淡的虚线，表示覆盖范围。
    polyline.push({
      points: [
        { latitude: Number(kitchen.lat), longitude: Number(kitchen.lng) },
        { latitude: Number(spot.lat), longitude: Number(spot.lng) },
      ],
      color: '#D8A98B',
      width: 2,
      dottedLine: true,
    });
  });

  const center = centerOf(includePoints);
  return {
    latitude: center.lat,
    longitude: center.lng,
    scale: config.MAP_DEFAULT_SCALE - 1,
    markers,
    polyline,
    includePoints,
  };
}

module.exports = { buildRoute, buildOverviewMap, validPoint };
