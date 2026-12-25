/**
 * 交互反馈小工具：轻提示、确认框、输入框。
 * 把 wx.showToast / wx.showModal 的回调写法统一成 Promise，页面代码更直白。
 */

/** 普通文字提示（适合较长的后端错误信息）。 */
function toast(title) {
  wx.showToast({ title: String(title || '操作未完成').slice(0, 60), icon: 'none', duration: 2400 });
}

/** 成功提示：图标样式最多显示 7 个汉字。 */
function toastSuccess(title) {
  wx.showToast({ title: String(title || '操作成功').slice(0, 14), icon: 'success', duration: 1600 });
}

/** 把错误对象转成提示文案。 */
function toastError(error) {
  toast((error && error.message) || '操作失败，请稍后重试');
}

/**
 * 确认框。
 * @returns {Promise<boolean>} 用户点“确定”为 true，取消或失败为 false
 */
function confirmModal(options) {
  const settings = options || {};
  return new Promise((resolve) => {
    wx.showModal({
      title: settings.title || '请确认',
      content: settings.content || '',
      showCancel: true,
      confirmText: settings.confirmText || '确定',
      cancelText: settings.cancelText || '再想想',
      confirmColor: settings.confirmColor || '#C84220',
      cancelColor: '#7A6C5D',
      success(result) {
        resolve(Boolean(result.confirm));
      },
      fail() {
        resolve(false);
      },
    });
  });
}

/**
 * 带输入框的弹窗（例如店长取消订单时填写原因）。
 * @returns {Promise<string|null>} 确定时返回去掉首尾空格的内容（可能为空字符串），取消返回 null
 */
function promptModal(options) {
  const settings = options || {};
  return new Promise((resolve) => {
    wx.showModal({
      title: settings.title || '请输入',
      editable: true,
      placeholderText: settings.placeholderText || '',
      confirmText: settings.confirmText || '确定',
      cancelText: settings.cancelText || '取消',
      confirmColor: settings.confirmColor || '#C84220',
      cancelColor: '#7A6C5D',
      success(result) {
        if (!result.confirm) {
          resolve(null);
          return;
        }
        resolve(String(result.content || '').trim());
      },
      fail() {
        resolve(null);
      },
    });
  });
}

module.exports = { toast, toastSuccess, toastError, confirmModal, promptModal };
