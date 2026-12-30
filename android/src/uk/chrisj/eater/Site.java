package uk.chrisj.eater;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLConnection;
import java.util.function.LongConsumer;

/** What the app asks the site for itself. */
final class Site {
    /** There is no Wi-Fi to ask by. */
    static final class NoWifi extends IOException {}

    /** Opens a connection by the network that may be used, or throws NoWifi. */
    interface Way {
        URLConnection open(URL url) throws IOException;
    }

    private final String origin;
    private final Way way;
    private final int patience; // ms for an answer, and between two parts of one

    Site(String origin, int patience, Way way) {
        this.origin = origin;
        this.patience = patience;
        this.way = way;
    }

    private HttpURLConnection ask(String path) throws IOException {
        HttpURLConnection asked = (HttpURLConnection) way.open(new URL(origin + path));
        asked.setInstanceFollowRedirects(false);
        asked.setConnectTimeout(patience);
        asked.setReadTimeout(patience);
        asked.setUseCaches(false);
        // As it is on the server: compressed on the way, half of one could not be gone on with.
        asked.setRequestProperty("Accept-Encoding", "identity");
        return asked;
    }

    /** All of something small. */
    byte[] get(String path, Halt halt) throws IOException {
        HttpURLConnection asked = ask(path);
        halt.add(asked);
        boolean whole = false;
        try {
            if (asked.getResponseCode() != 200) throw new IOException(path + " " + asked.getResponseCode());
            try (InputStream in = asked.getInputStream()) {
                byte[] body = in.readAllBytes();
                long length = asked.getContentLengthLong();
                if (length >= 0 && body.length != length) throw new IOException(path + " was cut short");
                whole = true;
                return body;
            }
        } finally {
            halt.remove(asked);
            if (!whole) asked.disconnect();
        }
    }

    /** Writes what `part` does not have yet of a file of so many bytes, and tells `came` of each piece. */
    void rest(String path, long bytes, File part, Halt halt, LongConsumer came) throws IOException {
        long from = part.length();
        if (from == bytes) return;
        HttpURLConnection asked = ask(path);
        if (from > 0) asked.setRequestProperty("Range", "bytes=" + from + "-");
        halt.add(asked);
        boolean whole = false;
        try {
            int status = asked.getResponseCode();
            String range = asked.getHeaderField("Content-Range");
            boolean goesOn = status == 206 && range != null && range.startsWith("bytes " + from + "-");
            if (!goesOn && status != 200) throw new IOException(path + " " + status);
            if (!goesOn) came.accept(-from); // all of it, from the start
            long now = goesOn ? from : 0;
            try (InputStream in = asked.getInputStream(); FileOutputStream out = new FileOutputStream(part, goesOn)) {
                byte[] some = new byte[1 << 16];
                for (int read; (read = in.read(some)) >= 0; ) {
                    now += read;
                    if (now > bytes) throw new IOException(path + " is longer than was said");
                    out.write(some, 0, read);
                    came.accept(read);
                    if (halt.halted()) throw new Halt.Halted();
                }
                out.getFD().sync();
            }
            if (now != bytes) throw new IOException(path + " was cut short");
            whole = true;
        } finally {
            halt.remove(asked);
            if (!whole) asked.disconnect(); // or it would be read to its end, for the next to use
        }
    }
}
