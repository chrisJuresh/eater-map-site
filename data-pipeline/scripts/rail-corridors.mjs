// Turning tracks into lines.
//
// OpenStreetMap maps every physical track. Drawn as they are, a line's two tracks are
// two strokes that split apart as you zoom in, the ten outside Victoria are a solid
// wedge, and two lines on neighbouring tracks are painted one over the other. A map of
// LINES wants each drawn once, and lines that run together side by side.
//
// So tracks are merged into a graph of corridors, each knowing which lines run along
// it. The method is the one Bast, Brosi and Storandt describe for drawing transit maps
// from real geometry ("Efficient Generation of Geographically Accurate Transit Maps"):
//
//   1. mergePaths   walk every path in short steps, snapping each step to a graph node
//                   already within reach and going the same way, or adding a new one
//   2. toChains     the runs between junctions, each with its set of lines
//   3. orderLines   which line goes on which side, so that lines cross as little as
//                   possible where corridors meet
//   4. alignChains  slide a whole corridor sideways by half-bands, so that a line
//                   carries on straight when another joins or leaves it
//
// Everything here is pure and in metres; build-tube.mjs does the projecting.

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export const pathLength = (path) => {
  let sum = 0;
  for (let i = 1; i < path.length; i++) sum += dist(path[i - 1], path[i]);
  return sum;
};

/** The same path as points `step` apart. */
export function resample(path, step) {
  const total = pathLength(path);
  const count = Math.max(1, Math.round(total / step));
  const every = total / count;
  const out = [path[0]];
  let walked = 0;
  let next = every;
  for (let i = 1; i < path.length; i++) {
    const length = dist(path[i - 1], path[i]);
    while (length > 0 && next <= walked + length + 1e-9 && out.length < count) {
      out.push(lerp(path[i - 1], path[i], (next - walked) / length));
      next += every;
    }
    walked += length;
  }
  out.push(path[path.length - 1]);
  return out;
}

/** Douglas-Peucker. `tolerance` may depend on where: (point) => metres. */
export function simplify(path, tolerance) {
  const slack = typeof tolerance === 'function' ? tolerance : () => tolerance;
  if (path.length < 3) return path;
  const keep = new Uint8Array(path.length);
  keep[0] = keep[path.length - 1] = 1;
  const stack = [[0, path.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    const [a, b] = [path[from], path[to]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const lengthSq = dx * dx + dy * dy;
    let worst = 1;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const p = path[i];
      const t = lengthSq ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq)) : 0;
      const off = Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]) / slack(p);
      if (off > worst) [worst, at] = [off, i];
    }
    if (at < 0) continue;
    keep[at] = 1;
    stack.push([from, at], [at, to]);
  }
  return path.filter((_, i) => keep[i]);
}

/** Join paths that meet end to end, straightest continuation first, so that a line is
 *  walked in long runs rather than way by way. */
export function joinPaths(paths) {
  const key = (p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
  const ends = new Map();
  paths.forEach((path, i) => {
    for (const p of [path[0], path[path.length - 1]]) {
      const k = key(p);
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push(i);
    }
  });
  const used = new Uint8Array(paths.length);
  const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  const extend = (run) => {
    for (;;) {
      const tail = run[run.length - 1];
      const going = heading(run[run.length - 2], tail);
      let best = null;
      let bestTurn = Math.PI / 3; // sharper than this is another track, not a continuation
      for (const i of ends.get(key(tail)) ?? []) {
        if (used[i]) continue;
        const path = key(paths[i][0]) === key(tail) ? paths[i] : [...paths[i]].reverse();
        const turn = Math.abs(Math.atan2(Math.sin(heading(path[0], path[1]) - going), Math.cos(heading(path[0], path[1]) - going)));
        if (turn < bestTurn) [best, bestTurn] = [{ i, path }, turn];
      }
      if (!best) return run;
      used[best.i] = 1;
      run.push(...best.path.slice(1));
    }
  };
  const out = [];
  const order = paths.map((path, i) => [pathLength(path), i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (used[i]) continue;
    used[i] = 1;
    out.push(extend(extend([...paths[i]]).reverse()));
  }
  return out;
}

// ---- 1. Merging -------------------------------------------------------------------

const setKey = (lines) => [...lines].sort((a, b) => a - b).join(',');

/** The lines along one link, with a name for the set that is only worked out when it
 *  changes: finding chains compares millions of them. */
class Lines extends Set {
  add(line) {
    this.known = null;
    return super.add(line);
  }
  delete(line) {
    this.known = null;
    return super.delete(line);
  }
  get key() {
    return (this.known ??= setKey(this));
  }
}

class Graph {
  constructor(cell) {
    this.cell = cell;
    this.nodes = []; // { p, h: [cos 2θ, sin 2θ], w }
    this.links = []; // node -> Map(node -> Set(line))
    this.grid = new Map();
  }
  at(p) {
    return `${Math.floor(p[0] / this.cell)},${Math.floor(p[1] / this.cell)}`;
  }
  add(p, h) {
    const id = this.nodes.length;
    this.nodes.push({ p, h, w: 1 });
    this.links.push(new Map());
    this.put(id);
    return id;
  }
  put(id) {
    const k = this.at(this.nodes[id].p);
    if (!this.grid.has(k)) this.grid.set(k, new Set());
    this.grid.get(k).add(id);
  }
  move(id, p, h) {
    const node = this.nodes[id];
    const before = this.at(node.p);
    const share = 1 / (node.w + 1);
    node.p = lerp(node.p, p, share);
    node.h = lerp(node.h, h, share);
    node.w += 1;
    if (this.at(node.p) === before) return;
    this.grid.get(before).delete(id);
    this.put(id);
  }
  *near(p) {
    const [cx, cy] = [Math.floor(p[0] / this.cell), Math.floor(p[1] / this.cell)];
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) yield* this.grid.get(`${x},${y}`) ?? [];
    }
  }
  link(a, b, line) {
    for (const [from, to] of [[a, b], [b, a]]) {
      if (!this.links[from].has(to)) this.links[from].set(to, new Lines());
      this.links[from].get(to).add(line);
    }
  }
  unlink(a, b, line) {
    for (const [from, to] of [[a, b], [b, a]]) {
      const lines = this.links[from].get(to);
      lines?.delete(line);
      if (lines && !lines.size) this.links[from].delete(to);
    }
  }
  /** Make b part of a. */
  absorb(a, b) {
    for (const [other, lines] of [...this.links[b]]) {
      for (const line of [...lines]) {
        this.unlink(b, other, line);
        if (other !== a) this.link(a, other, line);
      }
    }
    this.grid.get(this.at(this.nodes[b].p)).delete(b);
    this.move(a, this.nodes[b].p, this.nodes[b].h);
  }
  /** Whether `line` already goes from a to b within `limit`. */
  joined(a, b, line, limit) {
    const best = new Map([[a, 0]]);
    for (const [node, length] of best) {
      if (node === b) return true;
      for (const [other, lines] of this.links[node]) {
        const total = length + dist(this.nodes[node].p, this.nodes[other].p);
        if (lines.has(line) && total <= limit && !best.has(other)) best.set(other, total);
      }
    }
    return false;
  }
  /** A way already in the graph from a to b that is hardly longer than going direct. */
  route(a, b, limit) {
    let frontier = [[a, 0, [a]]];
    for (let hop = 0; hop < 6 && frontier.length; hop++) {
      const next = [];
      for (const [node, length, via] of frontier) {
        for (const other of this.links[node].keys()) {
          if (via.includes(other)) continue;
          const total = length + dist(this.nodes[node].p, this.nodes[other].p);
          if (total > limit) continue;
          if (other === b) return [...via, b];
          next.push([other, total, [...via, other]]);
        }
      }
      frontier = next.slice(0, 40);
    }
    return null;
  }
}

// Which of a path's points only pass what they are near: the runs too short to count. A
// path's own line is always worth meeting, or its branches would come apart.
function passes(graph, found, line, least) {
  const out = found.map(() => false);
  const own = (id) => [...graph.links[id].values()].some((lines) => lines.has(line));
  for (let from = 0; from < found.length; from++) {
    if (found[from] < 0) continue;
    let to = from;
    while (to + 1 < found.length && found[to + 1] >= 0) to += 1;
    if (to - from + 1 < least) for (let i = from; i <= to; i++) out[i] = !own(found[i]);
    from = to;
  }
  return out;
}

/**
 * Merge paths that run within `reach` metres of each other, the same way, for at least
 * `least` metres. Lines that only cross are not running together, however long the slant.
 * `items`: [{ line, path }]. Returns the graph.
 */
export function mergePaths(items, reach, { step = Math.max(6, reach / 3), turn = 35, least = 0 } = {}) {
  const graph = new Graph(reach);
  const sameWay = Math.cos((2 * turn * Math.PI) / 180);
  const order = items.map((item) => [pathLength(item.path), item]).sort((a, b) => b[0] - a[0]);
  const trails = [];
  for (const [length, { line, path }] of order) {
    if (length < 1) continue;
    const points = resample(path, step);
    // Its own last few nodes are always within reach. Snapping back to them would fold
    // the path up on itself.
    const recent = [];
    const hold = Math.ceil((1.6 * reach) / step);
    let previous = -1;
    const trail = [];
    trails.push({ line, path, trail });
    const headings = points.map((_, i) => {
      const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      return [Math.cos(2 * angle), Math.sin(2 * angle)];
    });
    const nearest = (i, taken) => {
      let best = -1;
      let bestOff = reach;
      for (const id of graph.near(points[i])) {
        const node = graph.nodes[id];
        const off = dist(node.p, points[i]);
        if (off >= bestOff || taken(id)) continue;
        const size = Math.hypot(...node.h) || 1;
        if ((node.h[0] * headings[i][0] + node.h[1] * headings[i][1]) / size < sameWay) continue;
        [best, bestOff] = [id, off];
      }
      return best;
    };
    const passing = least ? passes(graph, points.map((_, i) => nearest(i, () => false)), line, least / step) : null;
    const known = graph.nodes.length;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const h = headings[i];
      let best = passing?.[i] ? -1 : nearest(i, (id) => recent.includes(id) || (least && id >= known));
      if (best < 0) best = graph.add(p, h);
      else graph.move(best, p, h);
      if (previous >= 0 && previous !== best) {
        const direct = dist(graph.nodes[previous].p, graph.nodes[best].p);
        const via = graph.route(previous, best, direct * 1.3 + step) ?? [previous, best];
        for (let j = 1; j < via.length; j++) graph.link(via[j - 1], via[j], line);
        for (const id of via) if (!recent.includes(id)) recent.push(id);
      } else if (previous < 0) recent.push(best);
      while (recent.length > hold) recent.shift();
      trail.push(best);
      previous = best;
    }
  }
  meetAgain(graph, trails, reach, step);
  return graph;
}

// Where one path of a line ends on another, each may have been snapped to a different node,
// leaving a gap. Make those one node.
function meetAgain(graph, trails, reach, step) {
  const key = (line, p) => `${line}|${p[0].toFixed(1)},${p[1].toFixed(1)}`;
  const at = new Map();
  for (const one of trails) for (const p of [one.path[0], one.path[one.path.length - 1]]) at.set(key(one.line, p), []);
  for (const one of trails) for (const p of one.path) at.get(key(one.line, p))?.push(one);
  const into = new Map();
  const now = (id) => {
    while (into.has(id)) id = into.get(id);
    return id;
  };
  for (const one of trails) {
    for (const [p, end] of [[one.path[0], one.trail[0]], [one.path[one.path.length - 1], one.trail[one.trail.length - 1]]]) {
      for (const other of at.get(key(one.line, p))) {
        if (other === one) continue;
        const from = now(end);
        let to = -1;
        let off = Infinity;
        for (const id of other.trail) {
          const away = dist(graph.nodes[now(id)].p, p);
          if (away < off) [to, off] = [now(id), away];
        }
        const apart = dist(graph.nodes[from].p, graph.nodes[to].p);
        if (from === to || apart > reach || graph.joined(from, to, one.line, 1.5 * apart + 2 * step)) continue;
        graph.absorb(to, from);
        into.set(from, to);
      }
    }
  }
}

/** Pull each point of a run toward its neighbours, ends held. */
function smooth(path, rounds) {
  let out = path;
  for (let r = 0; r < rounds; r++) {
    out = out.map((p, i) => (i === 0 || i === out.length - 1 ? p : lerp(p, lerp(out[i - 1], out[i + 1], 0.5), 0.5)));
  }
  return out;
}

/**
 * Ease the graph's nodes toward the line their neighbours make. Where two lines that only
 * cross at a slant shared a few nodes, each was pulled sideways onto the other: this
 * spreads that over a length no one can see. Nothing moves further than `limit`.
 */
export function relax(graph, limit, rounds = 40) {
  const { nodes, links } = graph;
  // For each node, the neighbours it lies between, and for how many lines. A line with one
  // way in and one out lies between those, however sharp the turn: that is what wants
  // easing. Where a line forks, only what carries straight on counts.
  const pairs = nodes.map((node, id) => {
    const near = [...links[id]];
    const ways = new Map();
    near.forEach(([, lines], i) => {
      for (const line of lines) ways.set(line, [...(ways.get(line) ?? []), i]);
    });
    const found = new Map();
    for (const on of ways.values()) {
      on.forEach((i, at) => {
        for (const j of on.slice(at + 1)) {
          if (on.length > 2) {
            const [u, v] = [i, j].map((k) => nodes[near[k][0]].p).map((p) => [p[0] - node.p[0], p[1] - node.p[1]]);
            if (u[0] * v[0] + u[1] * v[1] > -0.5 * Math.hypot(...u) * Math.hypot(...v)) continue;
          }
          const key = i * 64 + j;
          if (!found.has(key)) found.set(key, [near[i][0], near[j][0], 0]);
          found.get(key)[2] += 1;
        }
      });
    }
    return [...found.values()];
  });
  const home = nodes.map((node) => node.p);
  let now = home;
  for (let round = 0; round < rounds; round++) {
    now = now.map((p, id) => {
      if (!pairs[id].length) return p;
      let [x, y, weight] = [0, 0, 0];
      for (const [a, b, w] of pairs[id]) {
        x += ((now[a][0] + now[b][0]) / 2) * w;
        y += ((now[a][1] + now[b][1]) / 2) * w;
        weight += w;
      }
      const to = lerp(p, [x / weight, y / weight], 0.5);
      const off = dist(to, home[id]);
      return off > limit ? lerp(home[id], to, limit / off) : to;
    });
  }
  nodes.forEach((node, id) => (node.p = now[id]));
  return graph;
}

// ---- 2. Chains --------------------------------------------------------------------

/** The runs between junctions: [{ from, to, path, lines: [ids] }]. */
export function toChains(graph, { rounds = 3 } = {}) {
  const { links, nodes } = graph;
  const breaks = (id) => {
    if (links[id].size !== 2) return true;
    const [a, b] = [...links[id].values()];
    return a.key !== b.key;
  };
  const done = new Set();
  const edge = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const chains = [];
  const walk = (start, next) => {
    const ids = [start, next];
    done.add(edge(start, next));
    while (!breaks(ids[ids.length - 1]) && ids[ids.length - 1] !== start) {
      const here = ids[ids.length - 1];
      const on = [...links[here].keys()].find((id) => id !== ids[ids.length - 2]);
      if (on === undefined || done.has(edge(here, on))) break;
      done.add(edge(here, on));
      ids.push(on);
    }
    const lines = [...links[start].get(next)].sort((a, b) => a - b);
    chains.push({ from: ids[0], to: ids[ids.length - 1], path: smooth(ids.map((id) => nodes[id].p), rounds), lines });
  };
  for (let id = 0; id < nodes.length; id++) if (links[id].size && breaks(id)) for (const next of links[id].keys()) if (!done.has(edge(id, next))) walk(id, next);
  for (let id = 0; id < nodes.length; id++) for (const next of links[id].keys()) if (!done.has(edge(id, next))) walk(id, next); // loops
  return chains;
}

/**
 * Take out what merging leaves behind: stubs, and places where one line goes round
 * both sides of a small island.
 */
export function tidy(graph, reach, stub = 2.5 * reach) {
  for (let round = 0; round < 6; round++) {
    let changed = 0;
    const chains = toChains(graph, { rounds: 0 });
    const drop = (chain, line) => {
      // Rebuilt from positions would be fragile, so chains carry their nodes here.
      for (let i = 1; i < chain.ids.length; i++) graph.unlink(chain.ids[i - 1], chain.ids[i], line);
      changed += 1;
    };
    withIds(graph, chains);
    const byLine = new Map();
    for (const chain of chains) {
      chain.length = pathLength(chain.path);
      for (const line of chain.lines) {
        if (!byLine.has(line)) byLine.set(line, []);
        byLine.get(line).push(chain);
      }
    }
    for (const [line, own] of byLine) {
      const at = new Map();
      for (const chain of own) for (const end of [chain.from, chain.to]) at.set(end, (at.get(end) ?? 0) + 1);
      const gone = new Set();
      for (const chain of [...own].sort((a, b) => a.length - b.length)) {
        const free = [chain.from, chain.to].filter((end) => at.get(end) === 1).length;
        // A stub off a line that carries on. A short line with nothing else to it stays.
        if (free === 1 && chain.length < stub) {
          const joint = at.get(chain.from) === 1 ? chain.to : chain.from;
          if (at.get(joint) < 3) continue;
          drop(chain, line);
          gone.add(chain);
          for (const end of [chain.from, chain.to]) at.set(end, at.get(end) - 1);
        }
      }
      // Islands: another way round, on this same line, that is never far away.
      const detour = (chain) => {
        const best = new Map([[chain.from, 0]]);
        const queue = [chain.from];
        const limit = chain.length * 1.6 + 2 * reach;
        const trail = new Map();
        while (queue.length) {
          queue.sort((a, b) => best.get(a) - best.get(b));
          const node = queue.shift();
          if (node === chain.to) break;
          for (const other of own) {
            if (other === chain || gone.has(other) || (other.from !== node && other.to !== node)) continue;
            const end = other.from === node ? other.to : other.from;
            const total = best.get(node) + other.length;
            if (total > limit || total >= (best.get(end) ?? Infinity)) continue;
            best.set(end, total);
            trail.set(end, [node, other]);
            queue.push(end);
          }
        }
        if (!best.has(chain.to) || chain.from === chain.to) return null;
        const route = [];
        for (let node = chain.to; node !== chain.from; node = trail.get(node)[0]) route.push(trail.get(node)[1]);
        return route;
      };
      for (const chain of [...own].sort((a, b) => a.lines.length - b.lines.length || a.length - b.length)) {
        if (gone.has(chain) || chain.length > 60 * reach) continue;
        const route = detour(chain);
        if (!route) continue;
        const other = route.flatMap((c) => c.path);
        const away = Math.max(...chain.path.map((p) => Math.min(...other.map((q) => dist(p, q)))));
        if (away > 2 * reach) continue;
        drop(chain, line);
        gone.add(chain);
      }
    }
    if (!changed) break;
  }
  return graph;
}

// Chains as node ids. toChains smooths positions, so find the ids by walking again.
function withIds(graph, chains) {
  const byPoint = new Map();
  graph.nodes.forEach((node, id) => {
    if (graph.links[id].size) byPoint.set(node.p, id);
  });
  for (const chain of chains) chain.ids = chain.path.map((p) => byPoint.get(p));
}

/**
 * Two corridors that part and soon meet again, never far from each other, are one that
 * the merge could not make its mind up about. Move the lines of the lesser onto the other.
 */
export function fold(graph, reach, { apart = 2.4, longest = 70 } = {}) {
  for (let round = 0; round < 8; round++) {
    let changed = 0;
    const chains = toChains(graph, { rounds: 0 });
    withIds(graph, chains);
    const at = new Map();
    for (const chain of chains) {
      chain.length = pathLength(chain.path);
      for (const end of new Set([chain.from, chain.to])) at.set(end, [...(at.get(end) ?? []), chain]);
    }
    const touched = new Set();
    for (const chain of [...chains].sort((a, b) => a.lines.length - b.lines.length || a.length - b.length)) {
      if (touched.has(chain) || chain.from === chain.to || chain.length > longest * reach) continue;
      const limit = chain.length * 1.4 + 2 * reach;
      const best = new Map([[chain.from, 0]]);
      const trail = new Map();
      const queue = [chain.from];
      while (queue.length) {
        queue.sort((a, b) => best.get(a) - best.get(b));
        const node = queue.shift();
        if (node === chain.to) break;
        for (const other of at.get(node)) {
          if (other === chain || touched.has(other)) continue;
          const end = other.from === node ? other.to : other.from;
          const total = best.get(node) + other.length;
          if (total > limit || total >= (best.get(end) ?? Infinity)) continue;
          best.set(end, total);
          trail.set(end, [node, other]);
          queue.push(end);
        }
      }
      if (!trail.has(chain.to)) continue;
      const route = [];
      for (let node = chain.to; node !== chain.from; node = trail.get(node)[0]) route.push(trail.get(node)[1]);
      const points = route.flatMap((c) => c.path);
      const off = (from, to) => Math.max(...from.map((p) => Math.min(...to.map((q) => dist(p, q)))));
      if (Math.max(off(chain.path, points), off(points, chain.path)) > apart * reach) continue;
      for (const line of chain.lines) {
        for (let i = 1; i < chain.ids.length; i++) graph.unlink(chain.ids[i - 1], chain.ids[i], line);
        for (const { ids } of route) for (let i = 1; i < ids.length; i++) graph.link(ids[i - 1], ids[i], line);
      }
      touched.add(chain);
      for (const c of route) touched.add(c);
      changed += 1;
    }
    if (!changed) break;
  }
  return graph;
}

/** Merge, tidy, and go again on the result until it settles. `give`: how far relax may move it. */
export function corridors(items, reach, { passes = 3, stub, apart, give = reach, ...options } = {}) {
  let current = items;
  for (let pass = 0, graph; pass < passes; pass++) {
    graph = tidy(fold(tidy(mergePaths(current, reach, options), reach, stub), reach, { apart }), reach, stub);
    if (pass === passes - 1) return relax(graph, give);
    current = toChains(graph).flatMap(({ path, lines }) => lines.map((line) => ({ line, path })));
    // Whole runs again, not the pieces between junctions.
    const byLine = new Map();
    for (const { line, path } of current) byLine.set(line, [...(byLine.get(line) ?? []), path]);
    current = [...byLine].flatMap(([line, paths]) => joinPaths(paths).map((path) => ({ line, path })));
  }
}

// ---- 3. Order ---------------------------------------------------------------------

// Every chain end at a node, seen from the node: which way it leaves.
function endsByNode(chains, look) {
  const ends = new Map();
  chains.forEach((chain, index) => {
    for (const atStart of [true, false]) {
      const path = atStart ? chain.path : [...chain.path].reverse();
      let to = path[path.length - 1];
      for (const p of path) if (dist(p, path[0]) >= look) { to = p; break; }
      const node = atStart ? chain.from : chain.to;
      if (!ends.has(node)) ends.set(node, []);
      ends.get(node).push({ index, atStart, angle: Math.atan2(to[1] - path[0][1], to[0] - path[0][0]) });
    }
  });
  return ends;
}

/**
 * Put each chain's lines in order, left to right along its own direction, so that few
 * cross. Which side of b line a keeps to is settled once for the whole stretch they share,
 * by where they part at its ends; each chain then takes the order that breaks fewest of
 * those. `rank(line)` decides where nothing else does.
 */
export function orderLines(chains, { look = 100, rank = (line) => line } = {}) {
  const ends = endsByNode(chains, look);
  const cost = chains.map(({ lines }) => lines.map(() => lines.map(() => 0)));
  const has = (index, line) => chains[index].lines.includes(line);

  // Standing at a node where a and b, having come along `end` together, go separate ways:
  // positive if a leaves to the left of b, looking along `end`.
  const parting = (end, others, a, b) => {
    // Turning left from `end`, what comes round first is on its left.
    const round = (o) => (((o.angle - end.angle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    let sum = 0;
    for (const ea of others) {
      if (!has(ea.index, a) || has(ea.index, b)) continue;
      for (const eb of others) if (has(eb.index, b) && !has(eb.index, a)) sum += round(ea) < round(eb) ? 1 : -1;
    }
    return sum;
  };

  const settle = (first, a, b, seen) => {
    // The stretch: every chain with both on it, reached from this one, and whether it
    // points the same way.
    const stretch = new Map([[first, 1]]);
    let vote = 0;
    for (const [index, way] of stretch) {
      seen.add(index);
      const { from, to } = chains[index];
      for (const node of new Set([from, to])) {
        const all = ends.get(node);
        for (const end of all.filter((one) => one.index === index)) {
          const others = all.filter((one) => one.index !== index);
          const on = others.filter((one) => has(one.index, a) && has(one.index, b));
          for (const other of on) if (!stretch.has(other.index)) stretch.set(other.index, other.atStart === end.atStart ? -way : way);
          if (!on.length) vote += parting(end, others, a, b) * (end.atStart ? way : -way);
        }
      }
    }
    const left = vote || (rank(a) < rank(b) ? 0.02 : -0.02);
    for (const [index, way] of stretch) {
      const [i, j] = [a, b].map((line) => chains[index].lines.indexOf(line));
      if (left * way > 0) cost[index][j][i] = Math.abs(left);
      else cost[index][i][j] = Math.abs(left);
    }
  };

  const seen = new Map();
  chains.forEach(({ lines }, index) => {
    lines.forEach((a, i) => {
      for (const b of lines.slice(i + 1)) {
        const pair = `${a},${b}`;
        if (!seen.has(pair)) seen.set(pair, new Set());
        if (!seen.get(pair).has(index)) settle(index, a, b, seen.get(pair));
      }
    });
  });
  chains.forEach((chain, index) => (chain.order = cheapestOrder(cost[index]).map((i) => chain.lines[i])));
  return chains;
}

// The order with the least total price over all pairs. Exact, by subsets.
function cheapestOrder(cost) {
  const n = cost.length;
  if (n > 13) return cost.map((_, i) => i);
  const size = 1 << n;
  const best = new Float64Array(size).fill(Infinity);
  const last = new Int8Array(size);
  best[0] = 0;
  for (let set = 0; set < size; set++) {
    if (best[set] === Infinity) continue;
    for (let j = 0; j < n; j++) {
      if (set & (1 << j)) continue;
      let price = best[set];
      for (let i = 0; i < n; i++) if (set & (1 << i)) price += cost[i][j];
      const with_ = set | (1 << j);
      if (price < best[with_] - 1e-9) {
        best[with_] = price;
        last[with_] = j;
      }
    }
  }
  const order = [];
  for (let set = size - 1; set; set &= ~(1 << last[set])) order.unshift(last[set]);
  return order;
}

// ---- 4. Alignment -----------------------------------------------------------------

/** Give each chain a sideways `shift`, in half-bands, that keeps its lines in line with
 *  themselves in the chains either side. */
export function alignChains(chains, { look = 100, furthest = 1.5, sweeps = 20 } = {}) {
  const ends = endsByNode(chains, look);
  for (const chain of chains) chain.shift = 0;
  // Where a line sits in a chain, measured to the right as you leave the node.
  const place = (chain, line, atStart, shift = chain.shift) => {
    const slot = chain.order.indexOf(line) - (chain.order.length - 1) / 2 + shift;
    return atStart ? slot : -slot;
  };
  const options = [];
  for (let s = 0; s <= furthest; s += 0.5) options.push(...(s ? [s, -s] : [0]));
  for (let sweep = 0; sweep < sweeps; sweep++) {
    let changed = 0;
    chains.forEach((chain, index) => {
      let best = chain.shift;
      let bestPrice = Infinity;
      for (const shift of options) {
        let price = Math.abs(shift) * 0.35;
        for (const node of new Set([chain.from, chain.to])) {
          const all = ends.get(node);
          for (const end of all.filter((e) => e.index === index)) {
            for (const other of all) {
              if (other.index === index) continue;
              // Only what carries on through the node, not what doubles back.
              const turn = Math.cos(other.angle - end.angle);
              if (turn > 0) continue;
              for (const line of chain.order) {
                if (!chains[other.index].order.includes(line)) continue;
                price += Math.abs(place(chain, line, end.atStart, shift) + place(chains[other.index], line, other.atStart));
              }
            }
          }
        }
        if (price < bestPrice - 1e-9) [best, bestPrice] = [shift, price];
      }
      if (best !== chain.shift) {
        chain.shift = best;
        changed += 1;
      }
    });
    if (!changed) break;
  }
  return chains;
}

// ---- Strokes ----------------------------------------------------------------------

// Join pieces end to end where the stroke carries on unchanged. Two strokes meeting
// would overlap at their caps, which shows as a dark dot on a see-through line.
function joinPieces(pieces) {
  const at = new Map();
  pieces.forEach((piece, i) => {
    for (const end of [piece.from, piece.to]) at.set(end, [...(at.get(end) ?? []), i]);
  });
  const used = new Uint8Array(pieces.length);
  const flip = (piece) => ({ from: piece.to, to: piece.from, path: [...piece.path].reverse(), oi: -piece.oi || 0 });
  const grow = (run) => {
    for (;;) {
      const tail = run.path[run.path.length - 1];
      const before = run.path[run.path.length - 2];
      let best = null;
      let bestTurn = 0.2;
      for (const i of at.get(run.to) ?? []) {
        if (used[i]) continue;
        const on = pieces[i].from === run.to ? pieces[i] : flip(pieces[i]);
        if (on.oi !== run.oi) continue;
        const [u, v] = [[tail[0] - before[0], tail[1] - before[1]], [on.path[1][0] - tail[0], on.path[1][1] - tail[1]]];
        const turn = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
        if (turn > bestTurn) [best, bestTurn] = [{ i, on }, turn];
      }
      if (!best) return run;
      used[best.i] = 1;
      run = { ...run, to: best.on.to, path: [...run.path, ...best.on.path.slice(1)] };
    }
  };
  const out = [];
  pieces.forEach((piece, i) => {
    if (used[i]) return;
    used[i] = 1;
    out.push(grow(flip(grow(piece))));
  });
  return out;
}

// Slide the start of a path over by `by`, easing back to where it was within `ramp`.
function ease(path, by, ramp) {
  let walked = 0;
  return path.map((p, i) => {
    if (i) walked += dist(path[i - 1], p);
    if (walked >= ramp) return p;
    const t = 1 - walked / ramp;
    const share = t * t * (3 - 2 * t);
    return [p[0] + by[0] * share, p[1] + by[1] * share];
  });
}

/**
 * Where a line's band sits differently in two corridors that meet, it would step sideways
 * at the join. Bend both ends to meet between, as a lane change. Bands are in pixels and
 * paths in metres, so this is exact at the one zoom where a band is `band` metres wide,
 * and only makes the step smaller at the others. Returns chain -> line -> path.
 */
function laneChanges(chains, band, look) {
  const paths = chains.map((chain) => new Map(chain.order.map((line) => [line, chain.path])));
  if (!band) return paths;
  for (const all of endsByNode(chains, look).values()) {
    for (const line of new Set(all.flatMap((end) => chains[end.index].order))) {
      const own = all.filter((end) => chains[end.index].order.includes(line));
      if (own.length < 2) continue;
      const spots = own.map(({ index, atStart, angle }) => {
        const { order, shift } = chains[index];
        const right = (order.indexOf(line) - (order.length - 1) / 2 + shift) * (atStart ? 1 : -1) * band;
        return [Math.sin(angle) * right, -Math.cos(angle) * right];
      });
      // The two ends that carry straight on decide where; a branch comes to them.
      let through = [0, 1];
      let straightest = Infinity;
      own.forEach((a, i) => {
        own.slice(i + 1).forEach((b, j) => {
          const turn = Math.cos(a.angle - b.angle);
          if (turn < straightest) [through, straightest] = [[i, i + 1 + j], turn];
        });
      });
      const meet = lerp(spots[through[0]], spots[through[1]], 0.5);
      own.forEach(({ index, atStart }, i) => {
        const by = [meet[0] - spots[i][0], meet[1] - spots[i][1]];
        const far = Math.hypot(...by);
        const path = paths[index].get(line);
        const ramp = Math.min(12 * far, pathLength(path));
        if (far < band / 10 || !ramp) return;
        paths[index].set(line, atStart ? ease(path, by, ramp) : ease([...path].reverse(), by, ramp).reverse());
      });
    }
  }
  return paths;
}

/**
 * What to draw: for each line its strokes, and one casing per corridor. `band`: roughly
 * how many metres a band is on screen.
 *   strokes [{ line, lines, n, oi, path }]   n lines share the corridor, this one's centre is
 *                                     `oi` bands right of the corridor's
 *   casings [{ lines, n, oi, path }]
 */
export function toStrokes(chains, { band = 0, look = 100 } = {}) {
  const paths = laneChanges(chains, band, look);
  const strokes = new Map();
  const casings = new Map();
  const add = (map, key, make, piece) => {
    if (!map.has(key)) map.set(key, { ...make, pieces: [] });
    map.get(key).pieces.push(piece);
  };
  for (const [index, chain] of chains.entries()) {
    const n = chain.order.length;
    const { from, to, path } = chain;
    chain.order.forEach((line, slot) => {
      add(strokes, `${line}|${setKey(chain.lines)}`, { line, lines: chain.lines, n }, { from, to, path: paths[index].get(line), oi: slot - (n - 1) / 2 + chain.shift });
    });
    add(casings, `${n}|${setKey(chain.lines)}`, { lines: chain.lines, n }, { from, to, path, oi: chain.shift });
  }
  const flat = (map) => [...map.values()].flatMap(({ pieces, ...rest }) => joinPieces(pieces).map(({ path, oi }) => ({ ...rest, oi, path })));
  return { strokes: flat(strokes), casings: flat(casings) };
}
