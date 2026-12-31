/*
 * Seam carving engine. Runs inside a Web Worker, no libraries.
 *
 * Forward energy, as in Rubinstein, Shamir and Avidan (2008). The cost of
 * removing a pixel is how visible the new join between its neighbours would be.
 *
 * carve() does not return a smaller picture. It returns an "order" map with one
 * number per pixel: the step at which that pixel is removed. With that map, any
 * narrower or wider size can be drawn at once without searching again.
 */
function seamEngine() {
  const KEPT = 65535;
  const WEIGHT = 100000; // far above any real join cost, so paint always wins

  function toGray(rgba) {
    const n = rgba.length >> 2, g = new Int32Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4)
      g[i] = (rgba[p] * 299 + rgba[p + 1] * 587 + rgba[p + 2] * 114) / 1000 | 0;
    return g;
  }

  function transpose(src, w, h, Type) {
    const out = new Type(src.length);
    for (let y = 0; y < h; y++)
      for (let x = 0, i = y * w; x < w; x++, i++) out[x * h + y] = src[i];
    return out;
  }

  /*
   * gray, mask: w*h arrays. mask is 0 none, 1 keep, 2 erase.
   * count: most seams to find. untilErased: stop once no erase paint is left.
   * onSeams(columns, from, to): seams found so far, as original columns.
   */
  function carve({ gray, mask, w, h, count, untilErased, onSeams }) {
    const g = Int32Array.from(gray);
    const bias = new Int32Array(w * h);
    let left = 0;
    if (mask) for (let i = 0; i < mask.length; i++) {
      if (mask[i] === 1) bias[i] = WEIGHT;
      else if (mask[i] === 2) { bias[i] = -WEIGHT; left++; }
    }
    const col = new Uint16Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) col[y * w + x] = x;

    const order = new Uint16Array(w * h).fill(KEPT);
    const from = new Int8Array(w * h);
    let prev = new Int32Array(w), cur = new Int32Array(w);
    const max = Math.min(count, w - 2);
    const BATCH = 8;
    let batch = new Uint16Array(BATCH * h), inBatch = 0, k = 0;

    for (; k < max; k++) {
      if (untilErased && left === 0) break;
      const cw = w - k, last = cw - 1;

      for (let x = 0; x < cw; x++) {
        const a = g[x ? x - 1 : 0], b = g[x < last ? x + 1 : last];
        prev[x] = (a > b ? a - b : b - a) + bias[x];
      }
      for (let y = 1; y < h; y++) {
        const r = y * w, u = r - w;
        for (let x = 0; x < cw; x++) {
          const a = g[r + (x ? x - 1 : 0)], b = g[r + (x < last ? x + 1 : last)], up = g[u + x];
          const join = a > b ? a - b : b - a;
          let best = prev[x], dir = 0;
          if (x) { const c = prev[x - 1] + (up > a ? up - a : a - up); if (c < best) { best = c; dir = -1; } }
          if (x < last) { const c = prev[x + 1] + (up > b ? up - b : b - up); if (c < best) { best = c; dir = 1; } }
          cur[x] = best + join + bias[r + x];
          from[r + x] = dir;
        }
        const t = prev; prev = cur; cur = t;
      }

      let x = 0;
      for (let i = 1; i < cw; i++) if (prev[i] < prev[x]) x = i;
      for (let y = h - 1; y >= 0; y--) {
        const r = y * w, i = r + x, step = from[i], end = r + cw;
        const c = col[i];
        order[r + c] = k;
        batch[inBatch * h + y] = c;
        if (bias[i] < 0) left--;
        g.copyWithin(i, i + 1, end);
        bias.copyWithin(i, i + 1, end);
        col.copyWithin(i, i + 1, end);
        if (y) x += step;
      }
      if (++inBatch === BATCH) {
        if (onSeams) onSeams(batch, inBatch, k + 1, max);
        batch = new Uint16Array(BATCH * h); inBatch = 0;
      }
    }
    if (inBatch && onSeams) onSeams(batch.slice(0, inBatch * h), inBatch, k, max);
    return { order, found: k };
  }

  /* axis "x" removes vertical seams (width), "y" removes horizontal ones (height). */
  function run({ rgba, mask, w, h, axis, count, untilErased }, onSeams) {
    let gray = toGray(rgba);
    if (axis === 'x') return carve({ gray, mask, w, h, count, untilErased, onSeams });
    gray = transpose(gray, w, h, Int32Array);
    const m = mask && transpose(mask, w, h, Uint8Array);
    const r = carve({ gray, mask: m, w: h, h: w, count, untilErased, onSeams });
    return { order: transpose(r.order, h, w, Uint16Array), found: r.found };
  }

  if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof document === 'undefined') {
    self.onmessage = e => {
      const { id, job } = e.data;
      const r = run(job, (seams, n, done, total) =>
        self.postMessage({ id, seams, n, done, total }));
      self.postMessage({ id, order: r.order, found: r.found }, [r.order.buffer]);
    };
  }
  return { run, KEPT };
}
if (typeof module !== 'undefined') module.exports = seamEngine;
