/**
 * 页面轮询小工具：订单进度、消息、员工工作台需要定时刷新。
 *
 * 用法：在 onShow 里 startAutoRefresh(this, 任务函数)，在 onHide / onUnload 里
 * stopAutoRefresh(this)。工具会避免上一次请求还没回来时又发起下一次。
 */

const config = require('../config/index');

/** 开始自动刷新；重复调用会先清掉旧的定时器，不会产生多个计时器。 */
function startAutoRefresh(page, task, intervalMs) {
  stopAutoRefresh(page);
  if (!page || typeof task !== 'function') return;
  page.__refreshTimer = setInterval(() => {
    if (page.__refreshBusy) return;
    page.__refreshBusy = true;
    Promise.resolve()
      .then(task)
      .catch((error) => {
        // 后台刷新失败不打断用户当前操作，下一次定时器还会继续尝试。
        console.warn('[poll] 自动刷新失败：', error && error.message);
      })
      .then(() => {
        page.__refreshBusy = false;
      });
  }, intervalMs || config.POLL_INTERVAL);
}

/** 停止自动刷新。 */
function stopAutoRefresh(page) {
  if (page && page.__refreshTimer) {
    clearInterval(page.__refreshTimer);
    page.__refreshTimer = null;
  }
}

module.exports = { startAutoRefresh, stopAutoRefresh };
