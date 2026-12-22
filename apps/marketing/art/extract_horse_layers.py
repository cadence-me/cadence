"""Separate each horse from the lines around it in the two source drawings.

Run from apps/marketing:  python3 art/extract_horse_layers.py
Needs Pillow, numpy and opencv-python-headless. Writes the two image layers the
site serves from public/brand. The arcs, waves, bars and dots are not exported:
they are drawn in code (src/scripts/scene.ts).
"""
from PIL import Image, ImageDraw
import numpy as np, cv2


def save(arr, path):
    ys, xs = np.nonzero(arr[..., 3] > 15)
    box = (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)
    Image.fromarray(arr[box[1]:box[3], box[0]:box[2]]).save(path, quality=87, method=6)
    print(path, "placed at", box)


def hero():
    a = np.array(Image.open("art/hero-source.png").convert("RGBA"))
    poly = [(140, 335), (185, 200), (195, 95), (250, 85), (300, 95), (330, 104), (400, 104), (525, 160), (525, 182),
            (432, 215), (432, 394), (380, 414), (335, 437), (303, 437), (298, 420), (240, 388), (215, 422), (160, 412), (140, 372)]
    m = Image.new("L", (a.shape[1], a.shape[0]), 0)
    ImageDraw.Draw(m).polygon(poly, fill=255)
    a[np.array(m) == 0, 3] = 0
    save(a, "public/brand/cadence-horse-head-layer.webp")


def closing():
    a = np.array(Image.open("art/closing-source.png").convert("RGBA"))
    h, w = a.shape[:2]
    s = w / 2000  # polygons below are in a 2000-wide frame
    k = lambda n: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (n, n))
    # Dense hatching survives a close then an open; thin isolated lines do not.
    solid = cv2.morphologyEx(cv2.morphologyEx((a[..., 3] > 45).astype(np.uint8), cv2.MORPH_CLOSE, k(9)), cv2.MORPH_OPEN, k(15))
    n, lab, st, _ = cv2.connectedComponentsWithStats(solid)
    core = cv2.dilate((lab == 1 + np.argmax(st[1:, 4])).astype(np.uint8), k(9))

    def P(pts):
        m = Image.new("L", (w, h), 0)
        ImageDraw.Draw(m).polygon([(x * s, y * s) for x, y in pts], fill=1)
        return np.array(m)

    wisps = (
        P([(505, 300), (600, 278), (800, 285), (790, 330), (760, 400), (700, 450), (640, 452), (560, 438), (510, 410)])  # tail
        | P([(975, 180), (1100, 105), (1215, 100), (1235, 130), (1150, 230), (1040, 268), (985, 255)])  # mane
        | P([(1205, 90), (1285, 90), (1290, 150), (1210, 150)])  # ears
        | P([(860, 500), (895, 500), (995, 568), (1050, 560), (1050, 575), (992, 604), (940, 604), (862, 528)])  # hind leg
        | P([(1100, 462), (1190, 458), (1190, 502), (1105, 506)])  # bent fore hoof
        | P([(1228, 398), (1262, 403), (1328, 508), (1326, 542), (1283, 538), (1243, 442)])  # reaching fore leg
        | P([(832, 478), (852, 478), (856, 505), (834, 500)])
    )
    a[(core | wisps) == 0, 3] = 0
    save(a, "public/brand/cadence-horse-running-layer.webp")


hero()
closing()
