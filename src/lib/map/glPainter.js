// Puts images made with an ordinary 2D canvas into the map's own WebGL canvas.
//
// Three kinds of thing, all in CSS px from the top left of the map:
// - sprites: small cached images (a dot), drawn by the thousand from one texture
// - groups: sprites drawn together off screen, then laid down at one flat opacity,
//   so the overlaps inside a group never darken
// - patches: anything else, drawn with 2D canvas calls into a box of its own and
//   uploaded again only when its `key` changes
//
// Works in WebGL 1 and 2. It leaves GL state as it falls: MapLibre resets its own
// after a custom layer.

const VERTEX = `
precision highp float;
attribute vec2 a_pos;
attribute vec2 a_uv;
attribute float a_alpha;
varying vec2 v_uv;
varying float v_alpha;
void main() {
  v_uv = a_uv;
  v_alpha = a_alpha;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// highp: a screen-sized texture has more texels across than mediump can count.
const FRAGMENT = `
precision highp float;
uniform sampler2D u_image;
varying vec2 v_uv;
varying float v_alpha;
void main() {
  gl_FragColor = texture2D(u_image, v_uv) * v_alpha;
}`;

const FLOATS = 5; // x, y, u, v, alpha
const CORNERS = [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]];
const ATLAS_START = 1024;

/**
 * Seats for boxes on shelves, left to right and top to bottom, a pixel apart so that
 * smoothing never picks up a neighbour.
 */
export function createShelves(size) {
  let x = 1;
  let y = 1;
  let shelf = 0;
  return (width, height) => {
    if (x + width + 1 > size) {
      x = 1;
      y += shelf + 1;
      shelf = 0;
    }
    if (x + width + 1 > size || y + height + 1 > size) return null;
    const seat = { x, y };
    x += width + 1;
    shelf = Math.max(shelf, height);
    return seat;
  };
}

export class GlPainter {
  /** @param {WebGLRenderingContext | WebGL2RenderingContext} gl */
  constructor(gl) {
    this.gl = gl;
    this.program = this.compile();
    this.image = gl.getUniformLocation(this.program, 'u_image');
    this.buffer = gl.createBuffer();
    this.vertices = new Float32Array(0);
    this.groups = []; // { texture, framebuffer, width, height }
    this.patches = new Map(); // name → { texture, look, seat, … }
    this.scratch = document.createElement('canvas');
    this.atlas = { texture: this.texture(gl.LINEAR), size: 0, seats: new Map(), place: null };
    this.resetAtlas(ATLAS_START);
  }

  compile() {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    ['a_pos', 'a_uv', 'a_alpha'].forEach((name, i) => gl.bindAttribLocation(program, i, name));
    gl.linkProgram(program);
    // Both are false on a context that has just been lost, which is not our error.
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Marker shader: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
  }

  texture(filter) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  /** Call before anything else in a pass: MapLibre has used the context since. */
  begin(width, height) {
    const { gl } = this;
    this.width = width;
    this.height = height;
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.image, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    [2, 2, 1].reduce((offset, count, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, count, gl.FLOAT, false, FLOATS * 4, offset * 4);
      return offset + count;
    }, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // everything here is premultiplied
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  // ---- Sprites ------------------------------------------------------------------

  resetAtlas(size) {
    const { gl, atlas } = this;
    atlas.size = size;
    atlas.seats.clear();
    atlas.place = createShelves(size);
    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }

  /** Give every one of `canvases` a seat in the atlas. A pinch goes through a set of
   *  sizes, so it fills up: start again with just what this frame needs, and only
   *  if that alone is too much, in a bigger one. */
  seatAll(canvases) {
    const { gl, atlas } = this;
    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    const seat = (canvas) => {
      if (atlas.seats.has(canvas)) return true;
      const place = atlas.place(canvas.width, canvas.height);
      if (!place) return false;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, place.x, place.y, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      atlas.seats.set(canvas, place);
      return true;
    };
    const all = [...canvases];
    if (all.every(seat)) return;
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    for (let size = atlas.size; size <= limit; size *= 2) {
      this.resetAtlas(size);
      if (all.every(seat)) return;
    }
  }

  /**
   * Draw a group off screen, for `drawGroup` to lay on the map. Prerender only.
   * @param {number} index
   * @param {{sprite: {canvas: HTMLCanvasElement, size: number, height?: number}, x: number, y: number, alpha: number}[]} items
   *   bottom to top, `x` and `y` the middle of each. A sprite with no `height` is square
   * @param {typeof items} [above] what will be laid over this group. It is cut out of
   *   it, so that nothing here shows through a see-through dot on top
   */
  prepareGroup(index, items, above = []) {
    const { gl } = this;
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    let group = this.groups[index];
    if (!group) {
      group = this.groups[index] = { texture: this.texture(gl.NEAREST), framebuffer: gl.createFramebuffer() };
    }
    group.empty = !items.length;
    if (group.empty) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, group.framebuffer);
    if (group.width !== width || group.height !== height) {
      group.width = width;
      group.height = height;
      gl.bindTexture(gl.TEXTURE_2D, group.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, group.texture, 0);
    }
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.seatAll(new Set([...items, ...above].map((item) => item.sprite.canvas)));
    this.drawSprites(items);
    if (!above.length) return;
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    this.drawSprites(above);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Sprites already in the atlas, into whatever is bound. */
  drawSprites(items) {
    const { seats, size: atlasSize, texture } = this.atlas;
    this.start(items.length);
    for (const { sprite, x, y, alpha } of items) {
      const { canvas, size, height = size } = sprite;
      const seat = seats.get(canvas);
      if (!seat) continue;
      this.quad(x - size / 2, y - height / 2, size, height, alpha, [
        seat.x / atlasSize,
        seat.y / atlasSize,
        (seat.x + canvas.width) / atlasSize,
        (seat.y + canvas.height) / atlasSize
      ]);
    }
    this.finish(texture);
  }

  drawGroup(index, opacity) {
    const group = this.groups[index];
    if (!group || group.empty) return;
    this.start(1);
    // Upside down: GL fills a texture from the bottom, and a canvas from the top.
    this.quad(0, 0, this.width, this.height, opacity, [0, 1, 1, 0]);
    this.finish(group.texture);
  }

  /** One flat colour over everything drawn so far. */
  drawVeil(color, opacity) {
    const { gl, scratch } = this;
    this.veil ??= { texture: this.texture(gl.NEAREST) };
    if (this.veil.color !== color) {
      this.veil.color = color;
      scratch.width = scratch.height = 1;
      const ctx = scratch.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      gl.bindTexture(gl.TEXTURE_2D, this.veil.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
    }
    this.start(1);
    this.quad(0, 0, this.width, this.height, opacity, [0, 0, 1, 1]);
    this.finish(this.veil.texture);
  }

  // ---- Patches ------------------------------------------------------------------

  /**
   * Draw `box` of the map with ordinary 2D canvas calls. `paint` gets a context whose
   * origin is the map's, and is skipped while `key` is what it was last time: so
   * the key covers everything the picture depends on except where the box is.
   *
   * On a map that is moving, the last picture slides along with it. Once `settled`,
   * it is drawn again on whole pixels, so that it comes to rest sharp.
   */
  drawPatch(name, { box, key, paint }, dpr, settled) {
    const { gl, scratch } = this;
    let patch = this.patches.get(name);
    if (!patch) this.patches.set(name, (patch = { texture: this.texture(gl.LINEAR) }));
    // The hair keeps an edge that is all but on a pixel from being put before it.
    const insetX = box.left - Math.floor(box.left * dpr + 0.01) / dpr;
    const insetY = box.top - Math.floor(box.top * dpr + 0.01) / dpr;
    const look = `${dpr}|${key}`;
    const seat = `${insetX.toFixed(2)},${insetY.toFixed(2)}`;
    if (patch.look !== look || (settled && patch.seat !== seat)) {
      const width = Math.ceil((box.right - box.left + insetX) * dpr);
      const height = Math.ceil((box.bottom - box.top + insetY) * dpr);
      Object.assign(patch, { look, seat, insetX, insetY, width, height });
      scratch.width = width; // also clears it
      scratch.height = height;
      const ctx = scratch.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, (insetX - box.left) * dpr, (insetY - box.top) * dpr);
      paint(ctx);
      gl.bindTexture(gl.TEXTURE_2D, patch.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
    }
    this.start(1);
    this.quad(box.left - patch.insetX, box.top - patch.insetY, patch.width / dpr, patch.height / dpr, 1, [0, 0, 1, 1]);
    this.finish(patch.texture);
  }

  // ---- Quads --------------------------------------------------------------------

  start(quads) {
    const needed = quads * CORNERS.length * FLOATS;
    if (this.vertices.length < needed) this.vertices = new Float32Array(needed);
    this.used = 0;
  }

  quad(left, top, width, height, alpha, [u0, v0, u1, v1]) {
    const { vertices } = this;
    for (const [cx, cy] of CORNERS) {
      vertices[this.used++] = ((left + cx * width) / this.width) * 2 - 1;
      vertices[this.used++] = 1 - ((top + cy * height) / this.height) * 2;
      vertices[this.used++] = cx ? u1 : u0;
      vertices[this.used++] = cy ? v1 : v0;
      vertices[this.used++] = alpha;
    }
  }

  finish(texture) {
    const { gl } = this;
    if (!this.used) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.bufferData(gl.ARRAY_BUFFER, this.vertices.subarray(0, this.used), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, this.used / FLOATS);
  }
}
