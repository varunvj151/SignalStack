
from pathlib import Path
from PIL import Image, ImageDraw

OUTPUT = Path("public/icons")
OUTPUT.mkdir(parents=True, exist_ok=True)

def create_icon(size, filename, maskable=False):
    high_size = size * 3
    scale = high_size / 512

    # Create a dark diagonal gradient.
    pixels = []
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            color = tuple(
                int(a + (b - a) * t)
                for a, b in zip((29, 29, 31), (58, 58, 60))
            )
            pixels.append(color)

    background = Image.new("RGB", (size, size))
    background.putdata(pixels)
    background = background.resize(
        (high_size, high_size), Image.Resampling.LANCZOS
    ).convert("RGBA")

    # Draw the green monitoring waveform.
    overlay = Image.new("RGBA", (high_size, high_size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    points = [
        (104, 272), (184, 272), (224, 168),
        (292, 368), (336, 272), (408, 272)
    ]

    # Keep the maskable artwork inside the safe area.
    factor = 0.70 if maskable else 1.0

    points = [
        (
            (256 + (x - 256) * factor) * scale,
            (256 + (y - 256) * factor) * scale
        )
        for x, y in points
    ]

    width = int(28 * factor * scale)

    draw.line(
        points,
        fill="#34c759",
        width=width,
        joint="curve"
    )

    # Rounded ends and joints.
    radius = width // 2
    for x, y in points:
        draw.ellipse(
            (x-radius, y-radius, x+radius, y+radius),
            fill="#34c759"
        )

    result = Image.alpha_composite(background, overlay)
    result = result.resize(
        (size, size), Image.Resampling.LANCZOS
    )

    result.convert("RGB").save(
        OUTPUT / filename,
        format="PNG",
        optimize=True
    )

    print(f"Created: {OUTPUT / filename}")

create_icon(192, "icon-192.png")
create_icon(512, "icon-512.png")
create_icon(512, "icon-maskable-512.png", maskable=True)

print("All PWA icons generated successfully!")
