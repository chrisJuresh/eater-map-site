import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GlPainter, createShelves, createSprite } from './glPainter.js';

describe('the sprite atlas', () => {
  it('seats boxes inside it without any touching', () => {
    const place = createShelves(128);
    const boxes = [];
    for (let i = 0; ; i++) {
      const [w, h] = [20 + (i % 3) * 7, 18 + (i % 4) * 5];
      const seat = place(w, h);
      if (!seat) break;
      boxes.push({ ...seat, w, h });
    }
    expect(boxes.length).toBeGreaterThan(6);
    for (const [i, a] of boxes.entries()) {
      expect(a.x >= 1 && a.y >= 1 && a.x + a.w < 128 && a.y + a.h < 128).toBe(true);
      for (const b of boxes.slice(i + 1)) {
        expect(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y).toBe(true);
      }
    }
  });

  it('says so when a box can never fit', () => {
    expect(createShelves(64)(80, 10)).toBeNull();
    expect(createShelves(64)(10, 80)).toBeNull();
  });
});

describe('sending sprites', () => {
  beforeAll(() => vi.stubGlobal('document', { createElement: () => ({}) }));
  afterAll(() => vi.unstubAllGlobals());

  /** Enough of a WebGL context to remember what is set in it, and list what is drawn. */
  function fakeGl() {
    const state = { ACTIVE_TEXTURE: 'TEXTURE0', textures: {}, buffers: {}, view: null };
    const draws = [];
    const known = {
      drawingBufferWidth: 200, drawingBufferHeight: 100,
      isContextLost: () => false,
      getProgramParameter: () => true,
      getUniformLocation: (_, name) => name,
      getParameter: (name) => (name === 'MAX_TEXTURE_SIZE' ? 4096 : name === 'TEXTURE_BINDING_2D' ? state.textures[state.ACTIVE_TEXTURE] : state[name]),
      createTexture: () => ({}), createBuffer: () => ({}), createFramebuffer: () => ({}), createShader: () => ({}), createProgram: () => ({}),
      activeTexture: (unit) => (state.ACTIVE_TEXTURE = unit),
      bindTexture: (_, texture) => (state.textures[state.ACTIVE_TEXTURE] = texture),
      pixelStorei: (name, value) => (state[name] = value),
      bindBuffer: (target, buffer) => (state.buffers[target] = buffer),
      bufferData: (target, data) => (state.buffers[target].data = data.slice()),
      uniform4f: (_, ...view) => (state.view = view),
      drawElements(_, count, type, offset) {
        const corners = state.buffers.ELEMENT_ARRAY_BUFFER.data;
        const { data } = state.buffers.ARRAY_BUFFER;
        const [sx, sy, dx, dy] = state.view;
        const first = offset / corners.BYTES_PER_ELEMENT;
        draws.push(Array.from(corners.slice(first, first + count), (corner) => {
          const [x, y, , , alpha] = data.slice(corner * 5);
          // Back from clip space to px.
          return [((x * sx + dx + 1) / 2) * 200, ((1 - (y * sy + dy)) / 2) * 100, alpha].map((n) => Math.round(n * 1000) / 1000);
        }));
      }
    };
    const gl = new Proxy(known, { get: (target, key) => (key in target ? target[key] : key === key.toUpperCase() ? key : () => {}) });
    return { gl, state, draws };
  }
  const sprite = (width = 10, height = width) => createSprite({ width, height }, width, height);
  const setup = () => {
    const { gl, state, draws } = fakeGl();
    const painter = new GlPainter(gl);
    painter.begin(200, 100);
    return { gl, state, draws, painter };
  };

  it('draws part of a batch as two triangles each, wherever it has moved to', () => {
    const { painter, draws } = setup();
    const sprites = [sprite(10), sprite(20, 8), sprite(6)];
    painter.seatAll(sprites);
    painter.load(painter.dots, 3, [50, 100, 7], [20, 40, 9], sprites, [1, 0.5, 1]);
    painter.prepareGroup(0, painter.dots, 1, 2, 3, 5, -3);
    expect(draws).toHaveLength(2); // the group, then what is cut out of it
    const [left, top, right, bottom] = [95, 33, 115, 41];
    expect(draws[0]).toEqual([[left, top], [right, top], [left, bottom], [left, bottom], [right, top], [right, bottom]].map((at) => [...at, 0.5]));
    expect(draws[1][0]).toEqual([9, 3, 1]);
    draws.length = 0;
    painter.prepareGroup(0, painter.dots, 2, 2, 3);
    expect(draws).toHaveLength(0);
    expect(painter.groups[0].empty).toBe(true);
  });

  it('can draw more of them than fit in two bytes', () => {
    const { painter, draws } = setup();
    const one = sprite();
    painter.seatAll([one]);
    const count = 17000;
    painter.load(painter.dots, count, Array(count).fill(50), Array.from({ length: count }, (_, i) => i), Array(count).fill(one), Array(count).fill(1));
    painter.prepareGroup(0, painter.dots, count - 1, count);
    expect(draws[0][0]).toEqual([45, count - 1 - 5, 1]);
  });

  it('starts the atlas again when it is full, and says that what was loaded before no longer holds', () => {
    const { painter } = setup();
    const first = [sprite(400), sprite(401), sprite(402)];
    painter.seatAll(first);
    painter.load(painter.dots, 1, [0], [0], first, [1]);
    expect(painter.holds(painter.dots)).toBe(true);
    const next = [sprite(500), sprite(501)];
    painter.seatAll(next);
    expect(painter.atlas.size).toBe(1024);
    expect(painter.holds(painter.dots)).toBe(false);
    for (const { seat } of next) expect(seat.sheet).toBe(painter.atlas.sheet);
  });

  it('gives back everything it made on the graphics card', () => {
    const { gl } = fakeGl();
    const live = new Set();
    for (const kind of ['Texture', 'Buffer', 'Framebuffer', 'Program']) {
      gl[`create${kind}`] = () => {
        const made = {};
        live.add(made);
        return made;
      };
      gl[`delete${kind}`] = (made) => live.delete(made);
    }
    gl.isProgram = (made) => live.has(made);
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect() {}, setTransform() {} }) }) });
    const painter = new GlPainter(gl);
    painter.begin(200, 100);
    painter.prepareGroup(0, painter.dots, 0, 0);
    painter.prepareGroup(3, painter.names, 0, 0); // with none between
    painter.drawVeil('#fff', 0.5);
    painter.drawPatch('user', { box: { left: 0, top: 0, right: 9, bottom: 9 }, key: '', paint() {} }, 2, true);
    expect(live.size).toBeGreaterThan(9);
    painter.destroy();
    expect(live.size).toBe(0);
  });

  it('seats ahead of need without leaving a trace in the context', () => {
    const { painter, gl, state } = setup();
    const [theirs, underneath] = [{}, {}];
    gl.bindTexture(gl.TEXTURE_2D, underneath);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, theirs);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    const few = [sprite(), sprite()];
    expect(painter.seatAhead(few, 1000)).toBe(false);
    expect(painter.seatAhead([sprite()], 2e6)).toBe(true); // too much for the atlas as it is
    expect(painter.atlas.size).toBe(2048);
    expect(few[0].seat.sheet).not.toBe(painter.atlas.sheet);
    expect(state).toMatchObject({ ACTIVE_TEXTURE: 'TEXTURE3', UNPACK_PREMULTIPLY_ALPHA_WEBGL: false, UNPACK_FLIP_Y_WEBGL: true });
    expect(state.textures.TEXTURE3).toBe(theirs);
    expect(state.textures.TEXTURE0).toBe(underneath);
  });
});
