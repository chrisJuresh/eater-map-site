package uk.chrisj.eater;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.util.HashSet;
import java.util.Set;

/** Ends a download from outside it, at once: what is on its way is cut off. */
final class Halt {
    private final Set<HttpURLConnection> open = new HashSet<>();
    private boolean halted;

    synchronized boolean halted() {
        return halted;
    }

    void now() {
        Set<HttpURLConnection> cut;
        synchronized (this) {
            halted = true;
            cut = new HashSet<>(open);
            notifyAll();
        }
        cut.forEach(HttpURLConnection::disconnect);
    }

    /** Waits this long, or until it is halted. */
    synchronized void rest(long ms) throws InterruptedException {
        long until = System.nanoTime() + ms * 1_000_000;
        for (long left; !halted && (left = (until - System.nanoTime()) / 1_000_000) > 0; ) wait(left);
    }

    synchronized void add(HttpURLConnection one) throws Halted {
        if (halted) throw new Halted();
        open.add(one);
    }

    synchronized void remove(HttpURLConnection one) {
        open.remove(one);
    }

    static final class Halted extends IOException {}
}
