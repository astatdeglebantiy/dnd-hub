const TAU = Math.PI * 2;

function randomFor(seed) {
  let state = 2166136261;
  for (const character of String(seed)) {
    state = Math.imul(state ^ character.codePointAt(0), 16777619);
  }
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function leaf(ctx, x, y, angle, size, ivy) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(size, size);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  if (ivy) {
    ctx.bezierCurveTo(-0.55, -0.45, -0.72, -1, -0.24, -0.79);
    ctx.lineTo(0, -1.33);
    ctx.lineTo(0.24, -0.79);
    ctx.bezierCurveTo(0.72, -1, 0.55, -0.45, 0, 0);
  } else {
    ctx.bezierCurveTo(-0.58, -0.38, -0.38, -0.87, 0, -1.13);
    ctx.bezierCurveTo(0.4, -0.89, 0.54, -0.3, 0, 0);
  }
  ctx.fill();
  ctx.restore();
}

function flower(ctx, x, y, size, theme, palette, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = palette.flower;
  if (theme === "rose") {
    for (const [count, reach, petal] of [[5, .55, .46], [5, .32, .33]]) {
      for (let i = 0; i < count; i++) {
        ctx.rotate(TAU / count);
        ctx.beginPath();
        ctx.ellipse(size * reach, 0, size * petal, size * .34, .5, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = palette.center;
        ctx.lineWidth = .5;
        ctx.stroke();
      }
      ctx.rotate(.5);
    }
  } else {
    const count = theme === "wild" ? 5 : 8;
    for (let i = 0; i < count; i++) {
      ctx.rotate(TAU / count);
      ctx.beginPath();
      ctx.ellipse(size * .58, 0, size * .43, size * (count === 5 ? .24 : .17), 0, 0, TAU);
      ctx.fill();
    }
  }
  ctx.fillStyle = palette.center;
  ctx.beginPath();
  ctx.arc(0, 0, size * .24, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function vine(ctx, length, theme, palette, random) {
  const count = Math.max(1, Math.round(length / 46));
  const step = length / count;
  const ivy = theme === "rose";
  ctx.strokeStyle = ctx.fillStyle = palette.stem;
  ctx.lineWidth = 1;
  for (let i = 0; i < count; i++) {
    const x = i * step;
    const side = i % 2 ? -1 : 1;
    const arch = side * (7 + random() * 5);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.bezierCurveTo(x + step * .35, arch, x + step * .65, arch, x + step, 0);
    ctx.stroke();

    for (const [offset, direction] of [[.31, -side], [.71, side]]) {
      const start = x + step * offset;
      const end = start + step * .14;
      const tip = direction * (7 + random() * 3);
      ctx.beginPath();
      ctx.moveTo(start, arch * .65);
      ctx.quadraticCurveTo(end - 3, tip * .25, end, tip);
      ctx.stroke();
      leaf(ctx, end, tip, direction > 0 ? 2.25 : .65, 3 + random() * 1.6, ivy);
      if (ivy) {
        ctx.beginPath();
        ctx.moveTo(start, arch * .65);
        ctx.lineTo(start - 3, arch * .65 + direction * 3);
        ctx.lineTo(start + 2, arch * .65 + direction);
        ctx.fill();
      }
    }
    if (i % 2 === 0 || random() > .72) {
      flower(ctx, x + step * .47, arch * .72, 3.7 + random() * 1.8,
        !ivy && i % 3 === 2 ? "wild" : theme, palette, random() * TAU);
    }
  }
}

export function frame(canvas, { theme = "rose", stem = "#9b825c", flower: color = "#bd7478",
  center = "#e8c48a", seed = "Salt Dice" } = {}) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width < 40 || height < 40) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  const palette = { stem, flower: color, center };
  const padding = 13;
  const right = width - padding;
  const bottom = height - padding;
  const sides = [
    [padding, padding, right - padding, 0],
    [right, padding, bottom - padding, Math.PI / 2],
    [right, bottom, right - padding, Math.PI],
    [padding, bottom, bottom - padding, -Math.PI / 2],
  ];
  sides.forEach(([x, y, length, angle], side) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    vine(ctx, length, theme, palette, randomFor(seed + "/" + side));
    ctx.restore();
    flower(ctx, x, y, 6.2, theme, palette, angle);
  });
}

const hero = document.querySelector(".camp-border");
if (hero) new ResizeObserver(() => frame(hero)).observe(hero);

const form = document.querySelector("#ornament-controls");
if (form) {
  const preview = document.querySelector("#ornament-preview");
  const draw = () => frame(preview, Object.fromEntries(new FormData(form)));
  new ResizeObserver(draw).observe(preview);
  form.addEventListener("input", draw);
  form.addEventListener("submit", event => event.preventDefault());
  document.querySelector("#new-seed").addEventListener("click", () => {
    form.elements.seed.value = crypto.getRandomValues(new Uint32Array(1))[0];
    draw();
  });
  document.querySelector("#download-ornament").addEventListener("click", () => {
    const link = document.createElement("a");
    link.download = "salt-dice-ornament.png";
    link.href = preview.toDataURL("image/png");
    link.click();
  });
}
