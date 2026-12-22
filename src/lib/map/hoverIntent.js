/** When the stations pane should answer the cursor, and when it should ignore it.
 *
 *  Rail is everywhere in central London, so a pane that answers every mouse move
 *  blinks and hops all the way across the map. This one opens where the cursor
 *  comes to REST on rail, stays put while the cursor is still near that spot, and
 *  goes a moment after it has left.
 *
 *  Knows nothing of the map: `root()` says where the open pane's root is on
 *  screen (null when none is open), `show(point)` opens one, `hide()` closes it. */
import { HOVER_HOLD_PX, HOVER_LINGER_MS, HOVER_REST_MS } from '../constants.js';

export function createHoverIntent({ root, show, hide }) {
  let resting = null;
  let leaving = null;

  function cancelRest() {
    clearTimeout(resting);
    resting = null;
  }

  /** Forget whatever was about to happen; what is open stays open. */
  function hold() {
    cancelRest();
    clearTimeout(leaving);
    leaving = null;
  }

  // Not restarted by later moves, or a pane would linger for as long as the
  // cursor kept travelling.
  function leave() {
    cancelRest();
    if (leaving || !root()) return;
    leaving = setTimeout(() => {
      leaving = null;
      hide();
    }, HOVER_LINGER_MS);
  }

  function move(point, overRail) {
    if (!overRail) return leave();
    const at = root();
    if (at && Math.hypot(at.x - point.x, at.y - point.y) <= HOVER_HOLD_PX) return hold();
    leave();
    resting = setTimeout(() => {
      hold();
      show(point);
    }, HOVER_REST_MS);
  }

  return {
    move,
    leave,
    hold,
    /** Close at once: something else owns the pane now. */
    clear() {
      hold();
      if (root()) hide();
    }
  };
}
