# -*- coding: utf-8 -*-
"""
胡家食堂小程序静态检查工具（开发自检用，不随小程序打包）。

检查内容：
1. app.json 里登记的所有页面都有 .js / .json / .wxml / .wxss 四个文件；
2. 所有 WXML 标签成对闭合，没有写错的标签；
3. WXML 里绑定的事件处理函数（bindtap / catchtap / bindinput 等）在对应页面 JS 中存在；
4. 所有 WXSS 大括号成对，引用的本地图片确实存在；
5. 所有 JS / JSON 文件语法合法（JS 语法另外由 node --check 检查）。

运行：python tools/check_miniprogram.py
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MP = os.path.join(ROOT, "miniprogram")

errors = []
warnings = []


def add_error(msg):
    errors.append(msg)
    print("[FAIL]", msg)


def add_warning(msg):
    warnings.append(msg)
    print("[WARN]", msg)


# WXML 中常见的自闭合标签（即使没写 /> 也不需要闭合）
VOID_TAGS = {
    "image", "input", "icon", "progress", "switch", "slider", "import", "include", "wxs",
}

EVENT_ATTRS = (
    "bindtap", "catchtap", "bindinput", "bindfocus", "bindblur", "bindconfirm",
    "bindchange", "bindscrolltolower", "bindscroll", "bindlongpress",
    "bindtouchstart", "bindtouchend", "bindtouchmove", "bindsubmit", "bindreset",
)


def scan_tags(wxml):
    """按字符扫描 WXML，返回 (tag_name, is_closing, is_self_closing, raw_attrs, line)。"""
    tags = []
    i, n = 0, len(wxml)
    line = 1
    while i < n:
        ch = wxml[i]
        if ch == "\n":
            line += 1
            i += 1
            continue
        if ch != "<":
            i += 1
            continue
        # 注释
        if wxml.startswith("<!--", i):
            end = wxml.find("-->", i + 4)
            if end == -1:
                add_error("WXML 注释未闭合（第 %d 行附近）" % line)
                break
            line += wxml.count("\n", i, end + 3)
            i = end + 3
            continue
        # 跳过表达式里的比较符：只有 < 后紧跟字母、/ 或 ! 才当作标签
        if i + 1 < n and not (wxml[i + 1].isalpha() or wxml[i + 1] in "/!"):
            i += 1
            continue
        # 读取到标签结束的 >，引号内的 > 不算
        j = i + 1
        quote = None
        while j < n:
            c = wxml[j]
            if quote:
                if c == quote:
                    quote = None
            elif c in "\"'":
                quote = c
            elif c == ">":
                break
            elif c == "\n":
                line += 1
            j += 1
        if j >= n:
            add_error("WXML 标签未闭合（第 %d 行附近）" % line)
            break
        raw = wxml[i + 1:j].strip()
        if raw.startswith("!"):
            i = j + 1
            continue
        closing = raw.startswith("/")
        self_closing = raw.endswith("/")
        body = raw[1:].strip() if closing else raw[:-1].strip() if self_closing else raw
        name_match = re.match(r"([A-Za-z0-9_-]+)", body)
        if not name_match:
            i = j + 1
            continue
        name = name_match.group(1)
        attrs = body[name_match.end():]
        tags.append((name, closing, self_closing, attrs, line))
        i = j + 1
    return tags


def check_wxml(page_path):
    full = os.path.join(MP, page_path + ".wxml")
    with open(full, "r", encoding="utf-8") as fh:
        wxml = fh.read()
    tags = scan_tags(wxml)
    stack = []
    for name, closing, self_closing, attrs, line in tags:
        if closing:
            if not stack:
                add_error("%s.wxml:%d 多余的结束标签 </%s>" % (page_path, line, name))
            elif stack[-1] != name:
                add_error("%s.wxml:%d 结束标签 </%s> 与开始标签 <%s> 不匹配" % (page_path, line, name, stack[-1]))
            else:
                stack.pop()
        elif not self_closing and name not in VOID_TAGS:
            stack.append(name)
    if stack:
        add_error("%s.wxml 有未闭合的标签：%s" % (page_path, ", ".join(stack)))

    # 注释中不能出现连续两个减号（WXML 注释规范）
    for m in re.finditer(r"<!--(.*?)-->", wxml, re.S):
        if "--" in m.group(1):
            add_error("%s.wxml 的注释内容中出现了 '--'" % page_path)

    # 检查所有事件处理函数
    js_path = os.path.join(MP, page_path + ".js")
    with open(js_path, "r", encoding="utf-8") as fh:
        js = fh.read()
    for name, closing, self_closing, attrs, line in tags:
        if closing:
            continue
        for attr in EVENT_ATTRS:
            pattern = r"(?:^|\s)" + attr + r"\s*=\s*\"([^\"]+)\""
            for m in re.finditer(pattern, attrs):
                handler = m.group(1).strip()
                if not handler or "{{" in handler:
                    continue
                if not re.search(r"(?:^|\n)\s*(?:async\s+)?" + re.escape(handler) + r"\s*\(", js):
                    add_error("%s.wxml:%d 绑定的 %s=\"%s\" 在 JS 中不存在" % (page_path, line, attr, handler))

    # 检查 wx:for 是否带 wx:key（仅警告，不影响运行）
    for m in re.finditer(r"<([A-Za-z0-9_-]+)([^>]*?)wx:for=", wxml, re.S):
        attrs = m.group(2)
        tail_end = wxml.find(">", m.end())
        tail = wxml[m.end():tail_end]
        if "wx:key" not in attrs and "wx:key" not in tail:
            add_warning("%s.wxml 的 <%s wx:for> 建议加上 wx:key 提升列表更新性能" % (page_path, m.group(1)))


def check_wxss(page_path):
    full = os.path.join(MP, page_path + ".wxss")
    with open(full, "r", encoding="utf-8") as fh:
        css = fh.read()
    no_comments = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
    depth = 0
    for ch in no_comments:
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth < 0:
                add_error("%s.wxss 出现多余的右大括号" % page_path)
                break
    if depth != 0:
        add_error("%s.wxss 大括号未闭合（差值 %d）" % (page_path, depth))


def main():
    with open(os.path.join(MP, "app.json"), "r", encoding="utf-8") as fh:
        app = json.load(fh)
    pages = app.get("pages", [])
    if not pages:
        add_error("app.json 中没有登记页面")
    for page in pages:
        for ext in (".js", ".json", ".wxml", ".wxss"):
            path = os.path.join(MP, page + ext)
            if not os.path.isfile(path):
                add_error("缺少页面文件：%s%s" % (page, ext))
        if os.path.isfile(os.path.join(MP, page + ".wxml")):
            check_wxml(page)
        if os.path.isfile(os.path.join(MP, page + ".wxss")):
            check_wxss(page)

    # 选项卡配置里的页面也必须在 pages 里
    for item in app.get("tabBar", {}).get("list", []):
        if item.get("pagePath") not in pages:
            add_error("tabBar 中的 %s 未登记在 pages 中" % item.get("pagePath"))
        for key in ("iconPath", "selectedIconPath"):
            if item.get(key) and not os.path.isfile(os.path.join(MP, item[key])):
                add_error("tabBar 图标不存在：%s" % item[key])

    # 检查 app.wxss 和公共样式里引用的本地图片
    for css_file in [os.path.join(MP, "app.wxss")] + [
        os.path.join(MP, p + ".wxss") for p in pages if os.path.isfile(os.path.join(MP, p + ".wxss"))
    ]:
        with open(css_file, "r", encoding="utf-8") as fh:
            css = fh.read()
        for m in re.finditer(r"url\(\s*['\"]?(/assets/[^)'\"]+)", css):
            asset = os.path.join(MP, m.group(1).lstrip("/"))
            if not os.path.isfile(asset):
                add_error("%s 引用的图片不存在：%s" % (os.path.basename(css_file), m.group(1)))

    # 提取 WXML 中所有 /assets/ 图片路径并核对存在
    for page in pages:
        wxml_path = os.path.join(MP, page + ".wxml")
        if not os.path.isfile(wxml_path):
            continue
        with open(wxml_path, "r", encoding="utf-8") as fh:
            wxml = fh.read()
        for m in re.finditer(r"['\"](/assets/[^'\"{}]+)['\"]", wxml):
            asset = os.path.join(MP, m.group(1).lstrip("/"))
            if not os.path.isfile(asset):
                add_error("%s.wxml 引用的图片不存在：%s" % (page, m.group(1)))

    # 检查页面 JSON 能否解析
    for page in pages:
        json_path = os.path.join(MP, page + ".json")
        if os.path.isfile(json_path):
            try:
                with open(json_path, "r", encoding="utf-8") as fh:
                    json.load(fh)
            except Exception as exc:  # noqa: BLE001
                add_error("%s.json 解析失败：%s" % (page, exc))

    print("\n检查完成：共 %d 个页面，%d 个错误，%d 个提醒。" % (len(pages), len(errors), len(warnings)))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
