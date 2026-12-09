#!/usr/bin/env python3
"""
把一个文件夹里的照片批量导入 photos/。
  · 自动按 EXIF 纠正方向（竖拍不会躺倒）
  · 长边缩放到 MAX_SIDE，压缩为渐进式 JPEG（网页加载会快很多）
  · 按文件名排序后重新编号为 01.jpg、02.jpg…
原图不会被修改。

用法：  python import-photos.py "C:/Users/xxx/Desktop/某文件夹"
可选：  python import-photos.py "源目录" 1600     # 指定长边像素
"""
import sys
from pathlib import Path

try:
    from PIL import Image, ImageOps
except ImportError:
    print("需要 Pillow：pip install pillow")
    sys.exit(1)

MAX_SIDE = 1600
QUALITY = 84
EXT_OK = {'.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff'}

here = Path(__file__).parent
dst_dir = here / 'photos'


def main() -> None:
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    src = Path(sys.argv[1]).expanduser()
    if not src.is_dir():
        print(f"找不到目录：{src}")
        sys.exit(1)
    if len(sys.argv) > 2:
        global MAX_SIDE
        MAX_SIDE = int(sys.argv[2])

    dst_dir.mkdir(exist_ok=True)
    files = sorted(
        (p for p in src.iterdir() if p.is_file() and p.suffix.lower() in EXT_OK),
        key=lambda p: p.name,
    )
    if not files:
        print("这个目录里没有图片")
        sys.exit(1)

    total_before = 0
    total_after = 0
    for i, f in enumerate(files, 1):
        total_before += f.stat().st_size
        out = dst_dir / f"{i:02d}.jpg"
        with Image.open(f) as im:
            im = ImageOps.exif_transpose(im)
            if im.mode != 'RGB':
                im = im.convert('RGB')
            im.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
            im.save(out, 'JPEG', quality=QUALITY, optimize=True, progressive=True)
        total_after += out.stat().st_size
        print(f"  {i:02d}  {f.name}  ->  {out.name}  {out.stat().st_size/1024:.0f} KB  {im.size[0]}x{im.size[1]}")

    print()
    print(f"导入 {len(files)} 张：{total_before/1048576:.1f} MB → {total_after/1048576:.1f} MB")
    print("接下来运行：node add-photos.mjs")


if __name__ == '__main__':
    main()
