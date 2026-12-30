package uk.chrisj.eater;

import java.io.File;
import java.io.IOException;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiConsumer;

/** Brings what is kept in step with the site, as `ensurePack` in `src/service-worker.js` does in a browser,
 * but that this needs no page to be open, and goes on in the middle of a file. */
final class Keeper {
    enum End { KEPT, MORE, WIFI, OFFLINE, FULL, HALTED }

    private static final class NoRoom extends IOException {}

    static final String LIST = "/offline.txt"; // scripts/offline-list.mjs writes it
    // The page comes last: once it is here it is shown, and without its code that would be nothing at all.
    private static final Comparator<Kept.Item> ORDER =
            Comparator.comparing((Kept.Item item) -> item.path().equals("/")).thenComparingLong(Kept.Item::bytes);
    private static final int TRIES = 5; // in a row, with no file finished in between

    private final Kept kept;
    private final File root;
    private final long spare; // bytes to leave free on the phone, which works badly without
    private final long pause; // ms before the second try, and twice that before the next

    Keeper(Kept kept, File root, long spare, long pause) {
        this.kept = kept;
        this.root = root;
        this.spare = spare;
        this.pause = pause;
    }

    /** `most` is how many bytes to fetch: with more to do it fetches none and ends in MORE. `far` is told
     * how many bytes are here, and of how many. */
    End run(long most, Site site, Halt halt, BiConsumer<Long, Long> far) {
        for (int failed = 0; ; ) {
            int[] finished = {0};
            try {
                return pass(most, site, halt, far, finished);
            } catch (Site.NoWifi none) {
                return halt.halted() ? End.HALTED : End.WIFI;
            } catch (NoRoom full) {
                return halt.halted() ? End.HALTED : End.FULL;
            } catch (IOException lost) {
                if (halt.halted()) return End.HALTED;
                failed = finished[0] > 0 ? 1 : failed + 1;
                if (failed >= TRIES) return End.OFFLINE;
            }
            try {
                halt.rest(pause << (failed - 1));
            } catch (InterruptedException stop) {
                return End.HALTED;
            }
            if (halt.halted()) return End.HALTED;
        }
    }

    private End pass(long most, Site site, Halt halt, BiConsumer<Long, Long> far, int[] finished) throws IOException {
        byte[] list = site.get(LIST, halt);
        Map<String, Kept.Item> files = new HashMap<>(); // two paths may have the same one
        for (Kept.Item item : Kept.read(list)) files.putIfAbsent(item.sum(), item);
        List<Kept.Item> owed = files.values().stream()
                .filter(item -> !kept.holds(item))
                .sorted(ORDER)
                .toList();
        if (owed.isEmpty()) {
            kept.now(list);
            return End.KEPT;
        }
        long all = files.values().stream().mapToLong(Kept.Item::bytes).sum();
        long missing = owed.stream().mapToLong(item -> item.bytes() - kept.part(item).length()).sum();
        if (missing > most) return End.MORE;
        kept.next(list);
        long[] here = {all - missing};
        far.accept(here[0], all);
        for (Kept.Item item : owed) {
            File part = kept.part(item);
            if (root.getUsableSpace() < spare + item.bytes() - part.length()) throw new NoRoom();
            site.rest(item.path(), item.bytes(), part, halt, came -> far.accept(here[0] += came, all));
            kept.add(item);
            finished[0]++;
        }
        kept.now(list);
        return End.KEPT;
    }
}
