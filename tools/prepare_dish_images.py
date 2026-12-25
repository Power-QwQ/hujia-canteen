"""把演示菜品原图处理成小程序使用的 4:3 图片。

使用方式（仅维护素材时需要，运行小程序和后端不需要 Python）：
    python tools/prepare_dish_images.py

脚本会优先读取 .tmp-images/mealdb 中已经下载的原图；如果原图不存在，
则按下面记录的公开地址重新下载。最终只把压缩后的图片放到
miniprogram/assets/dishes 目录，原始大图不会进入仓库。
"""

from __future__ import annotations

import io
import urllib.request
from pathlib import Path

from PIL import Image, ImageEnhance, ImageOps

ROOT = Path(__file__).resolve().parent.parent
SOURCE_DIR = ROOT / ".tmp-images" / "mealdb"
OUTPUT_DIR = ROOT / "miniprogram" / "assets" / "dishes"

# 输出文件名 -> (TheMealDB 菜名, 公开图片地址)。
# 这些图片是开发阶段的演示素材，正式营业前应替换为食堂自己的菜品实拍图。
SOURCES = {
    "kungpao.jpg": (
        "Kung Pao Chicken",
        "https://www.themealdb.com/images/media/meals/1525872624.jpg",
    ),
    "tomato-egg.jpg": (
        "Chinese Tomato Egg Stir Fry",
        "https://www.themealdb.com/images/media/meals/rwvw8q1765660071.jpg",
    ),
    "beef-broccoli.jpg": (
        "Beef and Broccoli Stir-Fry",
        "https://www.themealdb.com/images/media/meals/m0p0j81765568742.jpg",
    ),
    "mapo-tofu.jpg": (
        "Ma Po Tofu",
        "https://www.themealdb.com/images/media/meals/1525874812.jpg",
    ),
    "sweet-sour-pork.jpg": (
        "Sweet and Sour Pork",
        "https://www.themealdb.com/images/media/meals/1529442316.jpg",
    ),
    "green-beans.jpg": (
        "Sichuan Style Stir-Fried Chinese Long Beans",
        "https://www.themealdb.com/images/media/meals/i0610h1765659464.jpg",
    ),
    "baby-cabbage.jpg": (
        "Napa Cabbage with Dried Shrimp",
        "https://www.themealdb.com/images/media/meals/9nh4dl1766435484.jpg",
    ),
    "eggplant.jpg": (
        "Sichuan Eggplant",
        "https://www.themealdb.com/images/media/meals/1oz4nb1765687990.jpg",
    ),
    "fried-rice.jpg": (
        "Japanese gohan rice",
        "https://www.themealdb.com/images/media/meals/kw92t41604181871.jpg",
    ),
    "tomato-egg-soup.jpg": (
        "Egg Drop Soup",
        "https://www.themealdb.com/images/media/meals/1529446137.jpg",
    ),
    "hot-sour-soup.jpg": (
        "Hot and Sour Soup",
        "https://www.themealdb.com/images/media/meals/1529445893.jpg",
    ),
}

# 旧素材文件名到新文件名的对应关系。首次生成时一些原图已经手动下载过，
# 复用它们可以避免重复下载；找不到时会按 SOURCES 的地址下载。
LEGACY_NAMES = {
    "kungpao.jpg": "kungpao.jpg",
    "tomato-egg.jpg": "tomatoegg.jpg",
    "beef-broccoli.jpg": "beefbroccoli.jpg",
    "mapo-tofu.jpg": "mapo.jpg",
    "sweet-sour-pork.jpg": "sweetpork.jpg",
    "green-beans.jpg": "longbeans.jpg",
    "baby-cabbage.jpg": "cabbage.jpg",
    "eggplant.jpg": "eggplant.jpg",
    "fried-rice.jpg": "rice.jpg",
    "tomato-egg-soup.jpg": "eggdropsoup.jpg",
    "hot-sour-soup.jpg": "hotsoursoup.jpg",
}


def load_source(output_name: str) -> Image.Image:
    """读取一张原图；没有缓存时从公开地址下载到内存。"""

    _, url = SOURCES[output_name]
    candidates = [SOURCE_DIR / output_name]
    legacy = LEGACY_NAMES.get(output_name)
    if legacy:
        candidates.append(SOURCE_DIR / legacy)

    for candidate in candidates:
        if candidate.exists():
            return Image.open(candidate).convert("RGB")

    request = urllib.request.Request(url, headers={"User-Agent": "HuJiaCanteen/1.0"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return Image.open(io.BytesIO(response.read())).convert("RGB")


def main() -> None:
    """裁成 4:3、轻微调整色彩，并写成适合小程序包体积的 JPEG。"""

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    total_bytes = 0

    for output_name in SOURCES:
        image = load_source(output_name)
        # 统一裁成 4:3，保证首页套餐卡、菜品卡和订单缩略图的视觉比例稳定。
        image = ImageOps.fit(image, (720, 540), method=Image.Resampling.LANCZOS)
        image = ImageEnhance.Color(image).enhance(1.04)
        image = ImageEnhance.Contrast(image).enhance(1.02)

        target = OUTPUT_DIR / output_name
        image.save(target, "JPEG", quality=78, optimize=True, progressive=True)
        size_kb = target.stat().st_size / 1024
        total_bytes += target.stat().st_size
        print(f"{output_name:24s} {size_kb:6.1f} KB")

    print(f"共 {len(SOURCES)} 张，合计 {total_bytes / 1024:.1f} KB")


if __name__ == "__main__":
    main()
