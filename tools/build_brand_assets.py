"""生成胡家食堂的品牌标识、底部导航图标与地图标记。

这些图片全部由代码绘制，因此不涉及第三方版权。修改配色或图标造型时，
只需调整下面的常量并重新运行：

    python tools/build_brand_assets.py

运行小程序本身不需要安装 Python 或 Pillow；此脚本仅用于维护设计素材。
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "miniprogram" / "assets"

# 统一配色，和 app.wxss 中的设计变量保持一致。
BRAND = "#D95135"
BRAND_DARK = "#B83E26"
INK = "#2B211B"
TAUPE = "#9B8878"
CREAM = "#FFF4E3"
GOLD = "#EFC47B"
GREEN = "#2F5D49"

FONT_KAI = "C:/Windows/Fonts/STKAITI.TTF"
FONT_BOLD = "C:/Windows/Fonts/msyhbd.ttc"
FONT_REGULAR = "C:/Windows/Fonts/msyh.ttc"


def hex_to_rgba(value: str, alpha: int = 255) -> tuple[int, int, int, int]:
    """把 #RRGGBB 转成 Pillow 使用的 RGBA 元组。"""

    value = value.lstrip("#")
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16), alpha


def font(path: str, size: int) -> ImageFont.FreeTypeFont:
    """加载 Windows 自带字体；找不到时退回 Pillow 默认字体以免脚本中断。"""

    try:
        return ImageFont.truetype(path, size)
    except OSError:
        return ImageFont.load_default()


def draw_centered_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    center: tuple[float, float],
    text_font: ImageFont.FreeTypeFont,
    fill: str | tuple[int, int, int, int],
) -> None:
    """以文字中心点为锚点绘制，便于让“胡”字和图标在视觉上居中。"""

    draw.text(center, text, font=text_font, fill=fill, anchor="mm")


def build_logo() -> None:
    """绘制品牌标识：朱砂红印章底 + 米白色书法“胡”字。"""

    size = 512
    scale = 2
    canvas = Image.new("RGBA", (size * scale, size * scale), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    S = lambda v: int(v * size * scale)  # noqa: E731 - 这里的短函数只服务坐标缩放

    # 圆角印章底。
    draw.rounded_rectangle((S(0.02), S(0.02), S(0.98), S(0.98)), radius=S(0.225), fill=BRAND)
    # 内圈细线让标识在较小尺寸下依然有层次。
    draw.rounded_rectangle(
        (S(0.085), S(0.085), S(0.915), S(0.915)),
        radius=S(0.17),
        outline=hex_to_rgba(CREAM, 115),
        width=max(2, S(0.012)),
    )
    # 右下角一枚浅金色小印，像盖在纸上的落款。
    draw.ellipse((S(0.665), S(0.695), S(0.855), S(0.885)), fill=hex_to_rgba(GOLD, 235))
    draw.ellipse((S(0.705), S(0.735), S(0.815), S(0.845)), fill=hex_to_rgba(BRAND, 235))

    draw_centered_text(
        draw,
        "胡",
        (size * scale * 0.5, size * scale * 0.485),
        font(FONT_KAI, S(0.56)),
        CREAM,
    )

    image = canvas.resize((size, size), Image.Resampling.LANCZOS)
    (ASSETS / "brand").mkdir(parents=True, exist_ok=True)
    image.save(ASSETS / "brand" / "logo.png", optimize=True)


def icon_menu(draw: ImageDraw.ImageDraw, w: int, color: str) -> None:
    """菜单：一只盛饭的碗，上方两缕热气。"""

    line = hex_to_rgba(color)
    width = int(w * 0.058)
    # 碗沿
    draw.line((w * 0.20, w * 0.53, w * 0.80, w * 0.53), fill=line, width=width)
    draw.line((w * 0.20, w * 0.53, w * 0.20, w * 0.57), fill=line, width=width)
    draw.line((w * 0.80, w * 0.53, w * 0.80, w * 0.57), fill=line, width=width)
    # 半圆形碗身
    draw.arc((w * 0.20, w * 0.35, w * 0.80, w * 0.85), 0, 180, fill=line, width=width)
    # 两条简化的热气
    draw.line((w * 0.40, w * 0.22, w * 0.40, w * 0.38), fill=line, width=width)
    draw.line((w * 0.60, w * 0.22, w * 0.60, w * 0.38), fill=line, width=width)
    # 碗底小底座
    draw.line((w * 0.38, w * 0.84, w * 0.62, w * 0.84), fill=line, width=width)


def icon_delivery(draw: ImageDraw.ImageDraw, w: int, color: str) -> None:
    """配送：一辆简笔外卖小车，突出“送餐”而不是普通地图标记。"""

    line = hex_to_rgba(color)
    width = int(w * 0.058)
    # 两个轮子
    draw.ellipse((w * 0.13, w * 0.63, w * 0.37, w * 0.87), outline=line, width=width)
    draw.ellipse((w * 0.63, w * 0.63, w * 0.87, w * 0.87), outline=line, width=width)
    # 车身折线
    draw.line(
        [(w * 0.25, w * 0.67), (w * 0.38, w * 0.45), (w * 0.66, w * 0.45), (w * 0.75, w * 0.67)],
        fill=line,
        width=width,
        joint="curve",
    )
    # 车把与座位
    draw.line((w * 0.60, w * 0.45, w * 0.60, w * 0.29, w * 0.72, w * 0.29), fill=line, width=width)
    draw.line((w * 0.34, w * 0.42, w * 0.48, w * 0.42), fill=line, width=width)
    # 车尾的小餐箱
    draw.rounded_rectangle(
        (w * 0.39, w * 0.24, w * 0.55, w * 0.39),
        radius=w * 0.035,
        outline=line,
        width=width,
    )


def icon_messages(draw: ImageDraw.ImageDraw, w: int, color: str) -> None:
    """消息：带三个小圆点的对话气泡。"""

    line = hex_to_rgba(color)
    width = int(w * 0.058)
    draw.rounded_rectangle(
        (w * 0.16, w * 0.20, w * 0.84, w * 0.68),
        radius=w * 0.12,
        outline=line,
        width=width,
    )
    draw.line(
        [(w * 0.32, w * 0.67), (w * 0.32, w * 0.84), (w * 0.49, w * 0.67)],
        fill=line,
        width=width,
        joint="curve",
    )
    for x in (0.36, 0.50, 0.64):
        draw.ellipse((w * (x - 0.035), w * 0.405, w * (x + 0.035), w * 0.475), fill=line)


def icon_mine(draw: ImageDraw.ImageDraw, w: int, color: str) -> None:
    """我的：圆头与半圆肩膀的人像轮廓。"""

    line = hex_to_rgba(color)
    width = int(w * 0.058)
    draw.ellipse((w * 0.34, w * 0.16, w * 0.66, w * 0.50), outline=line, width=width)
    draw.arc((w * 0.17, w * 0.52, w * 0.83, w * 1.02), 180, 360, fill=line, width=width)


def icon_staff(draw: ImageDraw.ImageDraw, w: int, color: str) -> None:
    """员工专用：带挂绳夹的工牌，区别于顾客端的“我的”。"""

    line = hex_to_rgba(color)
    width = int(w * 0.058)
    draw.rounded_rectangle(
        (w * 0.15, w * 0.27, w * 0.85, w * 0.81),
        radius=w * 0.09,
        outline=line,
        width=width,
    )
    # 顶部夹子
    draw.rounded_rectangle(
        (w * 0.40, w * 0.15, w * 0.60, w * 0.29),
        radius=w * 0.04,
        outline=line,
        width=width,
    )
    # 工牌上的小人像
    draw.ellipse((w * 0.27, w * 0.41, w * 0.41, w * 0.55), outline=line, width=width)
    draw.arc((w * 0.23, w * 0.55, w * 0.45, w * 0.74), 180, 360, fill=line, width=width)
    # 右侧信息线
    draw.line((w * 0.51, w * 0.46, w * 0.73, w * 0.46), fill=line, width=width)
    draw.line((w * 0.51, w * 0.60, w * 0.67, w * 0.60), fill=line, width=width)


ICON_BUILDERS = {
    "menu": icon_menu,
    "delivery": icon_delivery,
    "messages": icon_messages,
    "mine": icon_mine,
    "staff": icon_staff,
}


def build_tabbar_icons() -> None:
    """绘制 81×81 的底部导航图标（普通态 + 选中态）。"""

    output = ASSETS / "tabbar"
    output.mkdir(parents=True, exist_ok=True)
    size = 81
    scale = 4

    for name, builder in ICON_BUILDERS.items():
        for suffix, color in (("", TAUPE), ("-active", BRAND)):
            big = Image.new("RGBA", (size * scale, size * scale), (0, 0, 0, 0))
            draw = ImageDraw.Draw(big)
            builder(draw, size * scale, color)
            image = big.resize((size, size), Image.Resampling.LANCZOS)
            image.save(output / f"{name}{suffix}.png", optimize=True)


def build_cart_icon() -> None:
    """购物车条使用的白色餐袋图标。"""

    size = 96
    scale = 4
    big = Image.new("RGBA", (size * scale, size * scale), (0, 0, 0, 0))
    draw = ImageDraw.Draw(big)
    w = size * scale
    width = int(w * 0.05)
    white = hex_to_rgba(CREAM)
    draw.rounded_rectangle(
        (w * 0.23, w * 0.34, w * 0.77, w * 0.84),
        radius=w * 0.08,
        outline=white,
        width=width,
    )
    draw.arc((w * 0.33, w * 0.17, w * 0.67, w * 0.51), 180, 360, fill=white, width=width)
    draw.line((w * 0.39, w * 0.34, w * 0.39, w * 0.49), fill=white, width=width)
    draw.line((w * 0.61, w * 0.34, w * 0.61, w * 0.49), fill=white, width=width)
    # 袋子正面的小碗形弧线
    draw.arc((w * 0.35, w * 0.46, w * 0.65, w * 0.72), 0, 180, fill=white, width=width)
    draw.line((w * 0.35, w * 0.58, w * 0.65, w * 0.58), fill=white, width=width)
    image = big.resize((size, size), Image.Resampling.LANCZOS)
    (ASSETS / "icons").mkdir(parents=True, exist_ok=True)
    image.save(ASSETS / "icons" / "cart.png", optimize=True)


def build_map_markers() -> None:
    """绘制后厨、取餐点、骑手三种地图标记，用不同颜色和汉字区分。"""

    output = ASSETS / "map"
    output.mkdir(parents=True, exist_ok=True)
    spec = {
        "kitchen": ("厨", GREEN),
        "destination": ("取", BRAND),
        "courier": ("骑", "#D99A2B"),
    }
    scale = 4

    for name, (glyph, color) in spec.items():
        width, height = 80, 104
        big = Image.new("RGBA", (width * scale, height * scale), (0, 0, 0, 0))
        draw = ImageDraw.Draw(big)
        S = lambda v: int(v * scale)  # noqa: E731
        rgb = hex_to_rgba(color)

        # 图钉外形：圆头 + 朝下的三角形。先画同色轮廓，再叠加，避免接缝。
        draw.ellipse((S(8), S(6), S(72), S(70)), fill=rgb)
        draw.polygon([(S(15), S(56)), (S(65), S(56)), (S(40), S(100))], fill=rgb)
        # 顶部高光，轻量增加立体感。
        draw.ellipse((S(17), S(13), S(56), S(44)), fill=hex_to_rgba("#FFFFFF", 34))
        # 中央的米白圆与汉字。
        draw.ellipse((S(17), S(15), S(63), S(61)), fill=hex_to_rgba(CREAM))
        draw_centered_text(
            draw,
            glyph,
            (width * scale * 0.5, height * scale * 0.37),
            font(FONT_BOLD, S(28)),
            rgb,
        )

        image = big.resize((width, height), Image.Resampling.LANCZOS)
        image.save(output / f"pin-{name}.png", optimize=True)


def main() -> None:
    """生成全部品牌素材，并在控制台列出结果。"""

    build_logo()
    build_tabbar_icons()
    build_cart_icon()
    build_map_markers()
    print("品牌标识、导航图标、购物车图标和地图标记已生成。")


if __name__ == "__main__":
    main()
