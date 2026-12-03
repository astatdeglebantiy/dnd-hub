const TAU = Math.PI * 2;

// Each preset defines its silhouette, repeat, and engraving rhythm.
const presets = [
  ["rose", "Роза и колючий плющ", "rose", 34, 2, 5],
  ["daisy", "Ромашка и полевые цветы", "flower", 36, 3, 8],
  ["acanthus", "Акант · старинный фолиант", "scroll", 41, 2, 3],
  ["oak", "Дубовые листья · королевский двор", "leaf", 32, 3, 3],
  ["laurel", "Лавровый венок · победа", "leaf", 23, 2, 4],
  ["fern", "Папоротник · древний лес", "leaf", 38, 5, 4],
  ["bramble", "Терновник · проклятая чаща", "thorn", 29, 4, 5],
  ["ivy", "Плющ · заброшенная крепость", "thorn", 35, 2, 3],
  ["lily", "Лилия · храм", "flower", 42, 2, 3],
  ["poppy", "Маки · память", "flower", 38, 2, 4],
  ["clover", "Клевер · удача", "flower", 25, 3, 3],
  ["thistle", "Чертополох · болотные тропы", "thorn", 40, 5, 4],
  ["wheat", "Колосья · праздник урожая", "leaf", 46, 6, 2],
  ["knot", "Кельтское плетение · клан", "knot", 34, 2, 3],
  ["braid", "Тройная коса · железные врата", "knot", 40, 3, 4],
  ["chain", "Цепь · темница", "knot", 20, 1, 4],
  ["waves", "Волны · морской поход", "scroll", 41, 3, 2],
  ["embers", "Языки пламени · костёр", "thorn", 25, 3, 2],
  ["frost", "Иней · зимняя ночь", "star", 39, 2, 6],
  ["moon", "Лунные знаки · полнолуние", "moon", 34, 2, 4],
  ["stars", "Созвездия · астрал", "star", 27, 1, 5],
  ["sun", "Солнце · рассвет", "star", 48, 3, 12],
  ["rune", "Руны · арканный круг", "rune", 27, 2, 5],
  ["gates", "Печати · врата подземелья", "rune", 38, 3, 4],
  ["gems", "Самоцветы · сокровищница", "rune", 22, 1, 3],
  ["eclipse", "Затмение · ритуал", "moon", 46, 3, 6],
];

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

function line(ctx, ...points) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
  ctx.stroke();
}

function ellipse(ctx, x, y, width, height, angle = 0, fill = false) {
  ctx.beginPath();
  ctx.ellipse(x, y, width, height, angle, 0, TAU);
  if (fill) ctx.fill();
  else ctx.stroke();
}

function petal(ctx, size, pointed) {
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-size * .72, -size * .25, -size * .44, -size * .8, 0, -size);
  ctx.bezierCurveTo(size * .44, -size * .8, size * .72, -size * .25, 0, 0);
  if (pointed) ctx.stroke();
  else ctx.fill();
}

function motif(ctx, family, detail, size, ink, groove) {
  ctx.strokeStyle = ctx.fillStyle = ink;
  ctx.lineWidth = .85;
  if (family === "rose" || family === "flower" || family === "leaf") {
    const count = family === "leaf" ? detail + 2 : detail;
    for (let i = 0; i < count; i++) {
      petal(ctx, size, family === "leaf");
      ctx.rotate(TAU / count);
    }
    if (family === "rose") {
      ctx.strokeStyle = groove;
      ellipse(ctx, 0, 0, size * .43, size * .43);
      line(ctx, [-size * .19, 0], [0, -size * .22], [size * .26, .5], [0, size * .14]);
    } else {
      ellipse(ctx, 0, 0, 1, 1, 0, true);
    }
  } else if (family === "scroll") {
    for (const sign of [-1, 1]) {
      ctx.save();
      ctx.scale(sign, sign);
      ctx.beginPath();
      ctx.moveTo(-size, 0);
      ctx.bezierCurveTo(-size * .3, -size * 1.15, size * 1.3, -size * 1.05, size * .85, -.5);
      ctx.bezierCurveTo(size * .62, size * .56, size * .04, size * .11, size * .28, -size * .19);
      ctx.stroke();
      ctx.translate(-size * .45, 0);
      ctx.rotate(-.68);
      petal(ctx, size * .66, false);
      ctx.restore();
    }
  } else if (family === "knot") {
    for (let i = 0; i < detail; i++) {
      ctx.rotate(Math.PI / detail);
      ellipse(ctx, 0, 0, size, size * .46);
    }
  } else if (family === "moon") {
    ctx.beginPath();
    ctx.arc(0, 0, size * .86, .76, TAU - .76);
    ctx.quadraticCurveTo(-size * .62, 0, size * .63, size * .59);
    ctx.stroke();
    ellipse(ctx, size * .45, 0, 1.1, 1.1, 0, true);
  } else if (family === "star") {
    for (let i = 0; i < detail; i++) {
      line(ctx, [0, -size], [0, 0]);
      if (detail < 9) line(ctx, [-1.4, -size * .53], [0, -size * .28], [1.4, -size * .53]);
      ctx.rotate(TAU / detail);
    }
    ellipse(ctx, 0, 0, 1.3, 1.3, 0, true);
  } else {
    for (let i = 0; i < detail; i++) {
      ctx.rotate(TAU / detail);
      if (family === "thorn") {
        line(ctx, [-size * .4, 0], [0, -size], [size * .12, -size * .22], [size * .32, 0]);
      } else {
        line(ctx, [0, -size], [size * .55, 0], [0, size * .48]);
      }
    }
  }
}

function band(ctx, length, preset, ink, groove, random) {
  const [, , family, spacing, strands, detail] = preset;
  const repeats = Math.max(1, Math.round(length / spacing));
  const step = length / repeats;
  ctx.lineWidth = .65;
  for (let i = 0; i < repeats; i++) {
    const x = i * step;
    ctx.strokeStyle = ink;
    for (let j = 0; j < strands; j++) {
      const bend = 2.5 + j * 1.15 + random() * 1.25;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + step * .16, -bend, x + step * .84, bend, x + step, 0);
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + step * .16, bend, x + step * .84, -bend, x + step, 0);
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(x + step / 2, 0);
    ctx.rotate((random() - .5) * .65);
    motif(ctx, family, detail, 4.5 + random() * 1.35, ink, groove);
    if (family === "flower" && i % 3 === 2) {
      ctx.translate(step * .26, -2);
      motif(ctx, "flower", 5, 2.5, ink, groove);
    }
    ctx.restore();
  }
}

export function frame(canvas, { theme = "acanthus", tone = "#d4ccba", seed = "Salt Dice",
  layout = "edge", border = "engraved", showPattern = true } = {}) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width < 40 || height < 40) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.clearRect(0, 0, width, height);
  const preset = presets.find(([id]) => id === theme) ?? presets[2];
  const ink = /^#[0-9a-f]{6}$/i.test(tone) ? tone : "#d4ccba";
  const groove = "#16161e";
  const inset = 13;
  const right = width - inset;
  const bottom = height - inset;

  if (border !== "none") {
    if (border === "engraved") {
      ctx.strokeStyle = groove;
      ctx.lineWidth = 21;
      ctx.strokeRect(inset, inset, right - inset, bottom - inset);
    }
    ctx.strokeStyle = ink;
    ctx.lineWidth = .8;
    const offsets = border === "line" ? [0] : [-9, 9];
    for (const offset of offsets) {
      ctx.strokeRect(inset + offset, inset + offset, right - inset - offset * 2, bottom - inset - offset * 2);
    }
  }
  if (!showPattern) return;

  if (layout === "frieze") {
    ctx.save();
    ctx.translate(inset + 5, height / 2);
    ctx.scale(1, 2);
    band(ctx, right - inset - 10, preset, ink, groove, randomFor(seed));
    ctx.restore();
    return;
  }

  if (layout === "field") {
    const random = randomFor(seed);
    for (let y = 34, row = 0; y <= height - 28; y += 32, row++) {
      for (let x = 28 + (row % 2) * 14; x <= width - 26; x += 28) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((random() - .5) * 1.2);
        motif(ctx, preset[2], preset[5], 6 + random() * 3, ink, groove);
        ctx.restore();
      }
    }
    return;
  }

  const sides = [
    [inset, inset, right - inset, 0], [right, inset, bottom - inset, Math.PI / 2],
    [right, bottom, right - inset, Math.PI], [inset, bottom, bottom - inset, -Math.PI / 2],
  ];
  sides.forEach(([x, y, length, angle], side) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    band(ctx, length, preset, ink, groove, randomFor(seed + "/" + side));
    ctx.restore();
  });
  for (const [x, y] of sides) {
    ctx.save();
    ctx.translate(x, y);
    if (border === "engraved") {
      ctx.fillStyle = groove;
      ellipse(ctx, 0, 0, 8, 8, 0, true);
    }
    motif(ctx, preset[2], preset[5], 6.2, ink, groove);
    ctx.restore();
  }
}

const hero = document.querySelector(".camp-border");
if (hero) new ResizeObserver(() => frame(hero)).observe(hero);

const form = document.querySelector("#ornament-controls");
if (form) {
  const preview = document.querySelector("#ornament-preview");
  form.elements.theme.replaceChildren(...presets.map(([id, name]) => new Option(name, id)));
  form.elements.theme.value = "acanthus";
  const draw = () => {
    const options = Object.fromEntries(new FormData(form));
    frame(preview, { ...options, showPattern: form.elements.showPattern.checked });
  };
  new ResizeObserver(draw).observe(preview);
  form.addEventListener("input", draw);
  form.addEventListener("change", draw);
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
