# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "pillow", "skia-python"]
# ///
"""On macOS with ffmpeg: uv run assets/promo/render.py [--preview | --cover]"""

import sys
import subprocess
import tempfile
import wave
from pathlib import Path
from functools import lru_cache
from math import pi, sin, cos
import numpy as np
from PIL import Image
import skia as s

here = Path(__file__).resolve().parent
root = here.parents[1]
fps = 30
duration = 26
surface = s.Surface(1920, 1080)
c = surface.getCanvas()
white = "f7f7ff"
muted = "a4a7bd"
green = "52efaf"
red = "ff746f"
spectrum = ["65ccff", "7880ff", "ca86ff", "ff82b0", "ffae60"]


def color(h, a=1):
    return int(255 * max(0, min(a, 1))) << 24 | int(h, 16)


def paint(h, a=1, stroke=0):
    p = s.Paint(AntiAlias=True, Color=color(h, a))
    if stroke:
        p.setStyle(s.Paint.kStroke_Style)
        p.setStrokeWidth(stroke)
        p.setStrokeCap(s.Paint.kRound_Cap)
    return p


def grad(x, y, w, h=0, colors=spectrum, a=1):
    p = paint(white)
    p.setShader(
        s.GradientShader.MakeLinear(
            [(x, y), (x + w, y + h)], [color(k, a) for k in colors]
        )
    )
    return p


def rect(x, y, w, h, r, k, a=1, line=0):
    c.drawRoundRect(
        s.Rect.MakeXYWH(x, y, w, h),
        r,
        r,
        paint(k, a, line) if isinstance(k, str) else k,
    )


def dot(x, y, r, k, a=1, line=0):
    c.drawCircle(x, y, r, paint(k, a, line))


@lru_cache(None)
def font(z, b):
    f = s.Font(
        s.FontMgr.RefDefault().matchFamilyStyle(
            "Menlo" if b == 0 else "SF Pro Display",
            s.FontStyle(b or 400, 5, s.FontStyle.kUpright_Slant),
        ),
        z,
    )
    f.setSubpixel(True)
    f.setHinting(s.FontHinting.kNone)
    f.setLinearMetrics(True)
    return f


def txt(t, x, y, z, k=white, b=600, center=False, a=1):
    f = font(z, b)
    w = f.measureText(t)
    x -= w / 2 if center else 0
    c.drawString(
        t, x, y, f, grad(x, y, w, 0, spectrum, a) if k == "rainbow" else paint(k, a)
    )
    return w


def center(t, y, z, k=white, b=600, a=1):
    return txt(t, 960, y, z, k, b, True, a)


def ramp(v):
    return max(0, min(1, v))


def ease(t, start, d=0.55):
    u = ramp((t - start) / d)
    return u * u * u * (10 - 15 * u + 6 * u * u)


def pop(t, start, d=0.52):
    return 1 - (1 - ramp((t - start) / d)) ** 4


def zoom(x, y, q, dx=960, dy=540):
    c.save()
    c.translate(dx, dy)
    c.scale(q, q)
    c.translate(-x, -y)


def image(path):
    return s.Image.fromarray(
        np.asarray(Image.open(root / path).convert("RGBA")),
        colorType=s.ColorType.kRGBA_8888_ColorType,
    )


logo = image("packages/desktop/resources/relay-icon.png")
run = image("packages/site/public/images/relay-run.webp")


def draw(im, x, y, w):
    c.drawImageRect(
        im,
        s.Rect.MakeXYWH(x, y, w, w * im.height() / im.width()),
        s.SamplingOptions(s.FilterMode.kLinear),
    )


def glow(x, y, r, k, a):
    p = paint(k)
    p.setShader(
        s.GradientShader.MakeRadial(
            (x, y), r, [color(k, a), color(k, a * 0.34), color(k, 0)], [0, 0.45, 1]
        )
    )
    c.drawCircle(x, y, r, p)


def backdrop(t):
    c.clear(color("080912"))
    glow(400 + 350 * cos(t * 0.44), 880 + 240 * sin(t), 960, "4244ee", 0.29)
    glow(1510 + 310 * sin(t * 0.55), 180 + 270 * cos(t * 0.77), 880, "9e42f6", 0.21)
    glow(1850, 970 + 290 * cos(t), 640, "ff654b", 0.13)
    # A moving fan of fine paths echoes the two loops in the app mark.
    for i in range(44):
        u = i / 43
        path = s.Path()
        path.moveTo(-16, 610 + u * 510 + 160 * sin(t * 0.66))
        path.cubicTo(
            620,
            1610 - u * 620 + 200 * cos(t * 0.8),
            1220,
            480 + u * 1110 + 390 * sin(t * 0.67 + u),
            1950,
            260 + 650 * u + 180 * sin(t * 0.92),
        )
        p = grad(0, 0, 1920, 0, spectrum, 0.085 + 0.07 * sin(pi * u + t) ** 4)
        p.setStyle(s.Paint.kStroke_Style)
        p.setStrokeWidth(1.2)
        c.drawPath(path, p)


def badge(x, y, good, size=14):
    k = green if good else red
    dot(x, y, size, k, 0.16)

    def line(a, b, d, e):
        c.drawLine(
            x + size * a,
            y + size * b,
            x + size * d,
            y + size * e,
            paint(k, 1, size * 0.15),
        )

    if good:
        line(-0.47, 0, -0.14, 0.31)
        line(-0.14, 0.31, 0.48, -0.33)
    else:
        line(-0.32, -0.32, 0.32, 0.32)
        line(-0.32, 0.32, 0.32, -0.32)


def shop(broken, alert=0, passed=0):
    ink = "211f1d"
    rect(0, 0, 820, 460, 26, "f5f4f0")
    for i in range(3):
        dot(32 + 22 * i, 27, 6, "d2d1ce")
    rect(250, 10, 320, 34, 8, "ffffff")
    txt("shop.example/checkout", 410, 33, 16, "686763", 0, True)
    rect(0, 52, 820, 62, 0, "ffffff")
    txt("Ember.", 30, 93, 30, ink, 700)
    txt("Shop       Journal       Cart", 580, 90, 19, "63615e", 500)
    rect(26, 140, 768, 290, 19, "ffffff")
    txt("Checkout", 55, 201, 40, ink, 700)
    txt("Ember pour-over kettle  ·  Free shipping", 55, 237, 21, "696662", 500)
    txt("Card", 55, 296, 22, ink)
    txt("Visa ending 4242", 594, 296, 21, "666462", 500)
    rect(54, 316, 712, 1, 0, "dddddb")
    for amt, k in [(alert, "f74538"), (passed, "0ab06b")]:
        rect(43, 332, 734, 81, 14, k, 0.08 * amt)
        rect(43, 332, 734, 81, 14, k, amt, 2)
    txt("Order total", 64, 381, 23, "575351", 500)
    txt("$48.00", 247, 385, 37, ink, 700)
    x = 604 - 333 * broken
    rect(x, 344, 154, 57, 13, "c7470c")
    txt("Pay now", x + 77, 381, 24, "ffffff", 600, True)


def hero(t, start, headline, sub):
    p = pop(t, start)
    center(headline, 206 + 72 * (1 - p), 96, white, 600, p)
    q = pop(t, start + 0.15)
    center(sub, 284 + 50 * (1 - q), 44, muted, 500, q)


def reel(t):
    repair = ease(t, 13.08, 0.81)
    fail = ease(t, 10.37, 0.23) * (1 - repair)
    passed = ease(t, 14.75, 0.2)
    zoom(
        960,
        653,
        1 + 0.045 * sin((t - 8) * 0.72),
        960,
        653 + 730 * (1 - pop(t, 8, 0.72)) - 1080 * ease(t, 15.54, 0.5),
    )
    rect(108, 355, 1704, 596, 38, "10121c")
    rect(108, 355, 1704, 596, 38, "ffffff", 0.18, 2)
    draw(logo, 144, 379, 60)
    txt("Checkout · Pay button", 223, 421, 35)
    txt("chromium", 601, 419, 23, muted, 0)
    rect(146, 464, 1620, 2, 0, "2a2c39")
    state, k = (
        ("Passed", green)
        if passed
        else ("Running", "a3bcff")
        if repair
        else ("Failed", red)
        if fail
        else ("Running", "a3bcff")
    )
    rect(1564, 383, 193, 51, 26, k, 0.12)
    dot(1592, 408, 7, k)
    txt(state, 1615, 418, 27, k)
    for i, label in enumerate(
        [
            "Tap “Add to cart”",
            "Tap “Checkout”",
            "See “Order total”",
            "Check that Pay now clears the total",
            "Screenshot · Checkout",
        ]
    ):
        y = 533 + 84 * i
        on = t >= 8.86 + i * 0.5 and i < 4 if not repair else t >= 13.47 + i * 0.32
        bad = i == 3 and fail > 0 and not repair
        if bad or (passed and i == 3):
            rect(146, y - 32, 752, 65, 15, red if bad else green, 0.11)
        if on:
            badge(184, y, not bad, 19)
        else:
            dot(184, y, 12, muted, 0.5, 2)
        txt(label, 225, y + 10, 31, white if on else muted, 500)
    c.save()
    c.translate(931, 479)
    shop(1 - repair, fail, passed)
    c.restore()
    c.restore()


def frame(t):
    backdrop(t)
    if t < 2:
        zoom(960, 540, 1 + 0.055 * t + 0.25 * ease(t, 1.77, 0.27))
        p = pop(t, -0.3)
        center("CODING AGENT", 401 + 40 * (1 - p), 34, "b2b7d7", 0, p)
        msg = "“Checkout fixed.”"
        n = int(ramp((t + 0.15) / 0.98) * len(msg))
        w = font(168, 600).measureText(msg)
        x = 960 - w / 2
        x += txt(msg[:n], x, 618, 168)
        if t < 1.12 or 1.36 < t < 1.69:
            rect(x + 8, 482, 8, 155, 4, "8e98ff")
        c.restore()
    elif t < 5:
        p = pop(t, 2, 0.56)
        q = ease(t, 2.75, 0.55)
        center(
            "Look closer.",
            203 + 80 * (1 - p),
            116,
            "rainbow",
            600,
            p * (1 - ease(t, 2.65, 0.23)),
        )
        zoom(
            410,
            230 + q * 162,
            1.46 + 0.68 * q + 0.1 * ease(t, 3.4, 1.6),
            960,
            650 + (1 - p) * 860 - 65 * q,
        )
        shop(ease(t, 2.37, 0.58), ease(t, 3.03, 0.25))
        c.restore()
        z = pop(t, 3.31)
        rect(505, 846 + (1 - z) * 55, 910, 99, 50, "31161e", z)
        center("Pay now hides the order total.", 912 + (1 - z) * 55, 51, red, 600, z)
    elif t < 8:
        p = pop(t, 5, 0.78)
        q = ease(t, 5.48, 0.68)
        glow(960 - 330 * q, 505, 590, "805aff", 0.37)
        zoom(0, 0, 2.9 - 1.9 * p - 0.4 * q, 960 - 330 * q, 515 - 40 * q)
        c.rotate(65 * (1 - p))
        draw(logo, -246, -246, 492)
        c.restore()
        txt(
            "Relay", 807, 556 + 80 * (1 - q), 231, white, 600, False, ease(t, 5.8, 0.38)
        )
        u = pop(t, 6)
        center(
            "Local verification for coding agents",
            745 + 55 * (1 - u),
            66,
            "rainbow",
            600,
            u,
        )
    elif t < 16:
        if t < 10.5:
            hero(t, 8, "Replay the checkout test.", "Relay follows the recorded steps.")
        elif t < 12.5:
            hero(t, 10.5, "Caught at step four.", "The button covers the price.")
        else:
            hero(t, 12.5, "Fix the CSS. Run it again.", "Same test. Same checks.")
        reel(t)
    elif t < 20:
        p = pop(t, 16, 0.76)
        q = ease(t, 17, 2.95)
        push = ease(t, 18.25, 1.15)
        zoom(
            640 + 210 * push,
            450 + 60 * push,
            0.95 + 0.05 * q + 0.66 * push,
            1230 + 750 * (1 - p) - 26 * q - 175 * push,
            540,
        )
        c.clipRRect(s.RRect.MakeRectXY(s.Rect.MakeWH(1280, 900), 26, 26), True)
        draw(run, 0, 0, 1280)
        c.restore()
        c.save()
        c.translate(-750 * push, 0)
        for i, (word, k) in enumerate([("See the", white), ("proof.", "rainbow")]):
            u = pop(t, 16 + 0.11 * i)
            txt(word, 96, 425 + 128 * i + 70 * (1 - u), 127, k, 600, False, u)
        for i, line in enumerate(["Review the steps", "and screenshots."]):
            txt(
                line,
                100,
                668 + i * 57,
                47,
                "c7c9df",
                500,
                False,
                pop(t, 16.55 + i * 0.1),
            )
        c.restore()
    elif t < 23:
        u = pop(t, 20, 0.65)
        zoom(960, 540, 1.64 - 0.64 * u + 0.046 * (t - 20))
        center("$0", 618, 436, "rainbow", 700)
        center("model cost for recorded replays", 784, 75, white, 600, pop(t, 20.28))
        c.restore()
    else:
        p = pop(t, 23, 0.65)
        zoom(960, 540, 0.89 + 0.11 * p + 0.012 * (t - 23))
        glow(960, 324, 570, "674bff", 0.25)
        draw(logo, 777, 130, 366)
        center("Relay", 626, 158)
        center("Web    ·    Android    ·    iOS", 734, 52, "c3c5d8", 500, pop(t, 23.2))
        center("github.com/bernaferrari/relay", 893, 45, "rainbow", 0, pop(t, 23.42))
        c.restore()
    for beat in [2, 5, 8, 16, 20, 23]:
        a = ramp(1 - abs(t - beat) / 0.14)
        if a:
            rect(0, 0, 1920, 1080, 0, "cabfff", 0.23 * a * a)
    return surface.makeImageSnapshot().toarray(
        colorType=s.ColorType.kRGBA_8888_ColorType
    )


if "--cover" in sys.argv:
    Image.fromarray(frame(7)).convert("RGB").save(
        here / "Relay-cover.jpg", quality=95, subsampling=0
    )
    sys.exit()

if "--preview" in sys.argv:
    sheet = Image.new("RGB", (1440, 1350))
    for i, t in enumerate([1.5, 2.6, 4, 7, 9.6, 11, 15.3, 18, 21, 25]):
        sheet.paste(
            Image.fromarray(frame(t)).resize((480, 270)),
            (480 * (i % 3), 270 * (i // 3)),
        )
    sheet.crop((0, 0, 1440, 1080)).save("/tmp/relay-frames.jpg", quality=92)
    sys.exit()


def score(path):
    rate = 48000
    mix = np.zeros((rate * duration, 2))
    rng = np.random.default_rng(29)

    def sound(at, length, vol, fn, pan=0):
        start = round(at * rate)
        out = mix[start : start + round(length * rate)]
        t = np.arange(len(out)) / rate
        if not len(t):
            return
        v = vol * fn(t) * np.minimum(1, t * 1400) * np.minimum(1, (length - t) * 80)
        out[:] += v[:, None] * np.sqrt([1 - pan, 1 + pan])

    def note(at, midi, length, vol, pan=0, pad=False):
        f = 440 * 2 ** ((midi - 69) / 12)

        def synth(t):
            a = 2 * pi * f * t
            if pad:
                return (
                    (np.sin(a) + np.sin(1.003 * a) + 0.25 * np.sin(2 * a))
                    * 0.5
                    * np.sin(pi * t / length) ** 1.4
                )
            return np.sin(a + 0.68 * np.sin(a * 2) * np.exp(-14 * t)) * np.exp(
                -5 * t / length
            )

        sound(at, length, vol, synth, pan)

    def noise(t):
        x = rng.standard_normal(len(t))
        return np.diff(x, prepend=0) * 0.55

    for i in range(14):
        at = 0.035 + i * 0.057 + rng.uniform(0, 0.017)
        sound(
            at,
            0.07,
            0.09,
            lambda t: (noise(t) + np.sin(t * rng.uniform(2900, 5600)))
            * np.exp(-85 * t),
            rng.uniform(-0.45, 0.45),
        )
    for at in [2, 3.25, 5, 8, 12.5, 16, 19.65, 23]:

        def sweep(t):
            n = np.convolve(rng.standard_normal(len(t)), np.ones(26) / 6, mode="same")
            return n * np.exp(-(((t - 0.38) / 0.15) ** 2))

        sound(at - 0.4, 0.88, 0.067, sweep)
    chords = [
        (38, [57, 61, 64, 66]),
        (42, [57, 61, 64, 68]),
        (35, [54, 57, 61, 66]),
        (37, [56, 59, 64, 68]),
    ]
    for bar in range(12):
        at = bar * 2
        bass, keys = chords[bar % 4]
        for j, k in enumerate(keys):
            note(at + 0.018 * j, k, 3.1, 0.053, (j - 1.5) * 0.42, True)
        for j in range(8):
            if bar < 2 and j % 3:
                continue
            if bar == 5 and j > 1:
                continue
            if bar == 11 and j >= 4:
                break
            m = keys[[0, 2, 3, 1, 2, 0, 3, 2][j]] + 12
            note(
                at + j * 0.25,
                m,
                0.69,
                0.069 if j % 2 == 0 else 0.036,
                0.4 * sin(j * 3.7),
            )
            note(at + j * 0.25 + 0.375, m, 0.6, 0.018, -0.44)
        for dt in [0, 0.75, 1.5]:
            if bar < 2 and dt or bar == 5 and dt or bar == 11 and dt >= 1:
                continue
            note(at + dt, bass, 0.96, 0.23)
    for i in range(4, 46):
        if i in [5, 6, 7, 9, 21, 22, 23, 24, 39]:
            continue
        at = i * 0.5
        sound(
            at,
            0.44,
            0.41,
            lambda t: np.sin(2 * pi * (50 * t + 2.2 * (1 - np.exp(-42 * t))))
            * np.exp(-10 * t),
        )
        if i % 2:
            sound(
                at,
                0.22,
                0.14,
                lambda t: (noise(t) + 0.5 * np.sin(t * 1210)) * np.exp(-23 * t),
            )
        sound(at + 0.25, 0.13, 0.062, lambda t: noise(t) * np.exp(-32 * t), 0.35)
    for at in [3.25, 10.37]:
        note(at, 59, 0.32, 0.135)
        note(at + 0.14, 54, 0.52, 0.14)
    for at in [5, 14.75, 16, 23]:
        for j, k in enumerate([73, 80, 85]):
            note(at + j * 0.11, k, 1.54, 0.093, j * 0.25 - 0.25)
    for j, k in enumerate([38, 50, 57, 61, 64, 66, 69]):
        note(23 + 0.03 * j, k, 3, 0.19 if j == 0 else 0.09)
    mix[18000:] += mix[:-18000, ::-1] * 0.14
    mix[-48000:] *= np.linspace(1, 0, 48000)[:, None]
    with wave.open(str(path), "wb") as wav:
        wav.setparams((2, 2, rate, 0, "NONE", ""))
        wav.writeframes((np.tanh(mix * 1.55) * 29000).astype("<i2").tobytes())


with tempfile.TemporaryDirectory() as temp:
    audio = Path(temp) / "music.wav"
    score(audio)
    proc = subprocess.Popen(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            "1920x1080",
            "-r",
            str(fps),
            "-i",
            "-",
            "-i",
            str(audio),
            "-vf",
            "scale=out_color_matrix=bt709,format=yuv420p",
            "-colorspace",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_primaries",
            "bt709",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "16",
            "-c:a",
            "aac",
            "-b:a",
            "256k",
            "-movflags",
            "+faststart",
            str(here / "Relay.mp4"),
        ],
        stdin=subprocess.PIPE,
    )
    for i in range(duration * fps):
        proc.stdin.write(frame(i / fps))
    proc.stdin.close()
    sys.exit(proc.wait())
