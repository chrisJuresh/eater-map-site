// Puts images made with an ordinary 2D canvas into the map's own WebGL canvas.
//
// Three kinds of thing, all in CSS px from the top left of the map:
// - sprites: small cached images (a dot), drawn by the thousand from one texture. They
//   are sent in a batch, which can be drawn again somewhere else on screen without being
//   sent again: that is all a pan is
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
uniform vec4 u_view; // scale, then shift
varying vec2 v_uv;
varying float v_alpha;
void main() {
  v_uv = a_uv;
  v_alpha = a_alpha;
  gl_Position = vec4(a_pos * u_view.xy + u_view.zw, 0.0, 1.0);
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
const SPRITE_FLOATS = FLOATS * 4; // a sprite is four corners, and its triangles share them
const ATLAS_START = 1024;
/** As big as the atlas gets to hold sprites drawn ahead of need. */
const ATLAS_AHEAD = 2048;
/** Shelves are never packed tight. */
const ATLAS_FILL = 0.7;

/** A canvas to be drawn `size` CSS px wide. The painter keeps its seat in the atlas on it. */
export const createSprite = (canvas, size, height = size) => ({ canvas, size, height, seat: null });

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
    this.view = gl.getUniformLocation(this.program, 'u_view');
    this.buffer = gl.createBuffer();
    this.vertices = new Float32Array(6 * FLOATS);
    this.corners = gl.createBuffer(); // which corners make each sprite's triangles
    this.cornersFor = 0;
    this.cornerType = gl.UNSIGNED_SHORT;
    this.dots = this.batch();
    this.names = this.batch();
    this.groups = []; // { texture, framebuffer, width, height }
    this.patches = new Map(); // name → { texture, look, seat, … }
    this.scratch = document.createElement('canvas');
    // `sheet` is a new object each time it is emptied, so a seat says by itself if it still holds.
    this.atlas = { texture: this.texture(gl.LINEAR), size: 0, sheet: null, place: null, taken: 0 };
    this.resetAtlas(ATLAS_START);
  }

  /** Let go of everything on the graphics card. The map outlives a painter: every change
   *  of theme brings a new one. */
  destroy() {
    const { gl } = this;
    if (!gl.isProgram(this.program)) return; // it all went with a lost context
    const images = [this.atlas, ...this.groups, ...this.patches.values(), this.veil];
    for (const image of images) if (image) gl.deleteTexture(image.texture);
    for (const group of this.groups) if (group) gl.deleteFramebuffer(group.framebuffer);
    for (const buffer of [this.buffer, this.corners, this.dots.buffer, this.names.buffer]) gl.deleteBuffer(buffer);
    gl.deleteProgram(this.program);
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
    for (let i = 0; i < 3; i++) gl.enableVertexAttribArray(i);
    this.bound = null;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.corners);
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

  /** Read vertices from `buffer`, moved by `view`. */
  use(buffer, scaleX, scaleY, shiftX, shiftY) {
    const { gl } = this;
    if (this.bound !== buffer) {
      this.bound = buffer;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, FLOATS * 4, 0);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, FLOATS * 4, 8);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, FLOATS * 4, 16);
    }
    gl.uniform4f(this.view, scaleX, scaleY, shiftX, shiftY);
  }

  // ---- Sprites ------------------------------------------------------------------

  resetAtlas(size) {
    const { gl, atlas } = this;
    atlas.size = size;
    atlas.sheet = {};
    atlas.taken = 0;
    atlas.place = createShelves(size);
    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }

  /** Give a sprite a seat in the atlas, which has to be bound. False if there is none left. */
  seat(sprite) {
    const { gl, atlas } = this;
    if (sprite.seat?.sheet === atlas.sheet) return true;
    const { canvas } = sprite;
    const { width, height } = canvas;
    const place = atlas.place(width, height);
    if (!place) return false;
    gl.texSubImage2D(gl.TEXTURE_2D, 0, place.x, place.y, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    atlas.taken += (width + 1) * (height + 1);
    sprite.seat = {
      sheet: atlas.sheet,
      u0: place.x / atlas.size,
      v0: place.y / atlas.size,
      u1: (place.x + width) / atlas.size,
      v1: (place.y + height) / atlas.size
    };
    return true;
  }

  seatEach(sprites) {
    for (let i = 0; i < sprites.length; i++) if (!this.seat(sprites[i])) return false;
    return true;
  }

  /** Give every one of `sprites` a seat in the atlas. A pinch goes through a set of
   *  sizes, so it can fill up: start again with just what this frame needs, and only
   *  if that alone is too much, in a bigger one. */
  seatAll(sprites) {
    const { gl, atlas } = this;
    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    if (this.seatEach(sprites)) return;
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    for (let size = atlas.size; size <= limit; size *= 2) {
      this.resetAtlas(size);
      if (this.seatEach(sprites)) return;
    }
  }

  /**
   * Seat sprites that may be wanted soon, between frames. MapLibre remembers what it last
   * set in the context, so everything touched here is put back.
   * @param {number} area texels all of what is wanted soon takes up, these included
   * @returns {boolean} whether the atlas was emptied to make room, and the rest have to be
   *   seated again
   */
  seatAhead(sprites, area) {
    const { gl, atlas } = this;
    if (gl.isContextLost()) return false;
    const { sheet } = atlas;
    const unit = gl.getParameter(gl.ACTIVE_TEXTURE);
    gl.activeTexture(gl.TEXTURE0);
    const texture = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    if (!this.fits(area) && atlas.size < Math.min(ATLAS_AHEAD, gl.getParameter(gl.MAX_TEXTURE_SIZE))) {
      this.resetAtlas(ATLAS_AHEAD);
    }
    if (!this.seatEach(sprites) && atlas.taken > area) {
      // Full of what is no longer wanted: another theme's, say.
      this.resetAtlas(atlas.size);
      this.seatEach(sprites);
    }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
    gl.activeTexture(unit);
    return atlas.sheet !== sheet;
  }

  /** Whether the atlas has room for sprites of this many texels in all. */
  fits(area) {
    return area <= this.atlas.size ** 2 * ATLAS_FILL;
  }

  /** Whether what was loaded into a batch can still be drawn. */
  holds(batch) {
    return batch.sheet === this.atlas.sheet;
  }

  batch() {
    return { buffer: this.gl.createBuffer(), vertices: new Float32Array(0), sheet: null };
  }

  /**
   * Send sprites for `prepareGroup` to draw, bottom to top. They need seats already.
   * @param {ReturnType<GlPainter['batch']>} batch
   * @param {number} count
   * @param {ArrayLike<number>} xs the middle of each
   * @param {ArrayLike<number>} ys
   * @param {ReturnType<typeof createSprite>[]} sprites
   * @param {ArrayLike<number>} alphas
   */
  load(batch, count, xs, ys, sprites, alphas) {
    const { gl } = this;
    if (batch.vertices.length < count * SPRITE_FLOATS) batch.vertices = new Float32Array(count * SPRITE_FLOATS);
    const { vertices } = batch;
    const { sheet } = this.atlas;
    batch.sheet = sheet;
    for (let i = 0, at = 0; i < count; i++, at += SPRITE_FLOATS) {
      const { size, height, seat } = sprites[i];
      if (seat?.sheet !== sheet) {
        vertices.fill(0, at, at + SPRITE_FLOATS); // no size, so nothing is drawn
        continue;
      }
      const left = xs[i] - size / 2;
      const top = ys[i] - height / 2;
      const right = left + size;
      const bottom = top + height;
      const { u0, v0, u1, v1 } = seat;
      const alpha = alphas[i];
      vertices[at] = left;
      vertices[at + 1] = top;
      vertices[at + 2] = u0;
      vertices[at + 3] = v0;
      vertices[at + 4] = alpha;
      vertices[at + 5] = right;
      vertices[at + 6] = top;
      vertices[at + 7] = u1;
      vertices[at + 8] = v0;
      vertices[at + 9] = alpha;
      vertices[at + 10] = left;
      vertices[at + 11] = bottom;
      vertices[at + 12] = u0;
      vertices[at + 13] = v1;
      vertices[at + 14] = alpha;
      vertices[at + 15] = right;
      vertices[at + 16] = bottom;
      vertices[at + 17] = u1;
      vertices[at + 18] = v1;
      vertices[at + 19] = alpha;
    }
    this.use(batch.buffer, 1, 1, 0, 0);
    gl.bufferData(gl.ARRAY_BUFFER, vertices.subarray(0, count * SPRITE_FLOATS), gl.DYNAMIC_DRAW);
    this.growCorners(count);
  }

  /** The same for every batch: only its length matters. */
  growCorners(count) {
    if (count <= this.cornersFor) return;
    const { gl } = this;
    const sprites = Math.max(count, 2 * this.cornersFor);
    const wide = sprites * 4 >= 65536; // the very last index means something else to WebGL 2
    if (wide) gl.getExtension('OES_element_index_uint'); // part of WebGL 2
    const corners = new (wide ? Uint32Array : Uint16Array)(sprites * 6);
    for (let i = 0; i < sprites; i++) corners.set([4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 2, 4 * i + 1, 4 * i + 3], i * 6);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, corners, gl.STATIC_DRAW);
    this.cornersFor = sprites;
    this.cornerType = wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  }

  /**
   * Draw a group off screen, for `drawGroup` to lay on the map. Prerender only.
   * @param {number} index
   * @param {ReturnType<GlPainter['batch']>} batch
   * @param {number} from the group is the batch's sprites from this one…
   * @param {number} to …to before this one
   * @param {number} [above] and those from `to` to before this one will be laid over the
   *   group. They are cut out of it, so that nothing here shows through a see-through dot
   *   on top
   * @param {number} [shiftX] how far the batch has moved since it was loaded
   * @param {number} [shiftY]
   */
  prepareGroup(index, batch, from, to, above = to, shiftX = 0, shiftY = 0) {
    const { gl } = this;
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    let group = this.groups[index];
    if (!group) {
      group = this.groups[index] = { texture: this.texture(gl.NEAREST), framebuffer: gl.createFramebuffer() };
    }
    group.empty = to <= from;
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

    const scaleX = 2 / this.width;
    const scaleY = -2 / this.height;
    this.use(batch.buffer, scaleX, scaleY, shiftX * scaleX - 1, shiftY * scaleY + 1);
    gl.bindTexture(gl.TEXTURE_2D, this.atlas.texture);
    this.drawSprites(from, to);
    if (above <= to) return;
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    this.drawSprites(to, above);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  drawSprites(from, to) {
    const { gl } = this;
    const bytes = this.cornerType === gl.UNSIGNED_INT ? 4 : 2;
    gl.drawElements(gl.TRIANGLES, (to - from) * 6, this.cornerType, from * 6 * bytes);
  }

  drawGroup(index, opacity) {
    const group = this.groups[index];
    if (!group || group.empty) return;
    // Upside down: GL fills a texture from the bottom, and a canvas from the top.
    this.drawImage(group.texture, 0, 0, this.width, this.height, opacity, 1, 0);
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
    this.drawImage(this.veil.texture, 0, 0, this.width, this.height, opacity);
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
    this.drawImage(patch.texture, box.left - patch.insetX, box.top - patch.insetY, patch.width / dpr, patch.height / dpr, 1);
  }

  /** One whole texture into a box. `v0` and `v1` are where its top and bottom are taken from. */
  drawImage(texture, left, top, width, height, alpha, v0 = 0, v1 = 1) {
    const { gl, vertices } = this;
    for (let i = 0, at = 0; i < 6; i++) {
      // Two triangles: corners 0 1 2, then 2 1 3, as in `growCorners`.
      const corner = i < 3 ? i : i === 3 ? 2 : i === 4 ? 1 : 3;
      const cx = corner & 1;
      const cy = corner >> 1;
      vertices[at++] = ((left + cx * width) / this.width) * 2 - 1;
      vertices[at++] = 1 - ((top + cy * height) / this.height) * 2;
      vertices[at++] = cx;
      vertices[at++] = cy ? v1 : v0;
      vertices[at++] = alpha;
    }
    this.use(this.buffer, 1, 1, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
}
