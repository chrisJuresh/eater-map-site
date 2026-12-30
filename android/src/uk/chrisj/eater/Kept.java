package uk.chrisj.eater;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * The site's files on this phone. Each is under the name of its SHA-256, so what a new build of the site did
 * not change is not fetched again. `now` is the list of the last build that is here complete, and `next` that
 * of one on its way, both as the site's `offline.txt` has them.
 */
final class Kept {
    /** A file of the site, and what its path is answered with. */
    record Item(String sum, long bytes, String type, String path) {}

    private static final Pattern SUM = Pattern.compile("[0-9a-f]{64}");

    private final File root;
    private final File files;
    private final Map<String, Item> at = new HashMap<>(); // every path answered since the app was started

    Kept(File root) {
        this.root = root;
        files = new File(root, "files");
        files.mkdirs();
        List<Item> now = saved("now");
        List<Item> next = saved("next");
        // What neither has goes, and only here: a page that is open may be of the build before.
        Set<String> wanted = new HashSet<>();
        for (List<Item> list : List.of(next, now)) {
            for (Item item : list) {
                wanted.add(item.sum);
                at.put(item.path, item);
            }
        }
        File[] found = files.listFiles();
        for (File file : found == null ? new File[0] : found) {
            if (!wanted.contains(file.getName().replace(".part", ""))) file.delete();
        }
    }

    /** What a list says, of which a later site may put more on each line. */
    static List<Item> read(byte[] list) throws IOException {
        List<Item> out = new ArrayList<>();
        for (String line : new String(list, StandardCharsets.UTF_8).split("\n")) {
            String[] says = line.split(" ");
            // Nor is the page that a site may answer with for a path it does not have.
            if (says.length < 4 || !SUM.matcher(says[0]).matches() || !says[3].startsWith("/")) throw new IOException("not a list");
            try {
                out.add(new Item(says[0], Long.parseLong(says[1]), says[2], says[3]));
            } catch (NumberFormatException odd) {
                throw new IOException("not a list", odd);
            }
        }
        return out;
    }

    private List<Item> saved(String name) {
        try {
            return read(Files.readAllBytes(new File(root, name).toPath()));
        } catch (IOException none) {
            return List.of();
        }
    }

    private void save(String name, byte[] list) throws IOException {
        File part = new File(root, name + ".part");
        try (FileOutputStream out = new FileOutputStream(part)) {
            out.write(list);
            out.getFD().sync();
        }
        Files.move(part.toPath(), new File(root, name).toPath(), StandardCopyOption.ATOMIC_MOVE);
    }

    /** These are to be fetched, and the page may have each as soon as it is here. A path that had another
     * file answers with that until all are, or the page would be of two builds. */
    synchronized void next(byte[] list) throws IOException {
        List<Item> items = read(list);
        save("next", list);
        for (Item item : items) {
            Item before = at.get(item.path);
            if (before == null || !holds(before)) at.put(item.path, item);
        }
    }

    /** All of these are here, and are what the page has from now on. */
    synchronized void now(byte[] list) throws IOException {
        List<Item> items = read(list);
        save("now", list);
        new File(root, "next").delete();
        for (Item item : items) at.put(item.path, item);
    }

    /** What is here for this path, or null. */
    synchronized Item at(String path) {
        Item item = at.get(path);
        return item != null && holds(item) ? item : null;
    }

    InputStream open(Item item) throws IOException {
        return new FileInputStream(file(item));
    }

    /** The bytes of it from one to another, both included. */
    InputStream open(Item item, long from, long to) throws IOException {
        return new Part(file(item), from, to);
    }

    /**
     * A part of a file, for a WebView. That takes any answer for the whole file, and goes to the part itself:
     * it asks how much there is, skips to where the part begins, and then reads until there is no more, so
     * past where the part ends. This is there from the start, and lets it think that it went.
     */
    private static final class Part extends InputStream {
        private final FileInputStream in;
        private final long whole;
        private long left;

        Part(File file, long from, long to) throws IOException {
            in = new FileInputStream(file);
            in.getChannel().position(from);
            whole = file.length();
            left = Math.min(to + 1, whole) - from;
        }

        @Override
        public int available() {
            return (int) Math.min(Integer.MAX_VALUE, whole);
        }

        @Override
        public long skip(long bytes) {
            return bytes;
        }

        @Override
        public int read(byte[] into, int at, int most) throws IOException {
            if (left <= 0) return -1;
            int read = in.read(into, at, (int) Math.min(most, left));
            if (read > 0) left -= read;
            return read;
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
        }

        @Override
        public void close() throws IOException {
            in.close();
        }
    }

    boolean holds(Item item) {
        return file(item).length() == item.bytes && (item.bytes > 0 || file(item).exists());
    }

    /** Where to put what comes of it, which stays there for the next try. */
    File part(Item item) {
        return new File(files, item.sum + ".part");
    }

    private File file(Item item) {
        return new File(files, item.sum);
    }

    /** Takes in a part that has all its bytes, if they are the right ones. Otherwise they go. */
    void add(Item item) throws IOException {
        File part = part(item);
        if (!digest(part).equals(item.sum)) {
            part.delete();
            throw new IOException(item.path + " is not what the list says");
        }
        Files.move(part.toPath(), file(item).toPath(), StandardCopyOption.ATOMIC_MOVE);
    }

    private static String digest(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            MessageDigest sum = MessageDigest.getInstance("SHA-256");
            byte[] some = new byte[1 << 16];
            for (int read; (read = in.read(some)) >= 0; ) sum.update(some, 0, read);
            return HexFormat.of().formatHex(sum.digest());
        } catch (NoSuchAlgorithmException never) {
            throw new IllegalStateException(never);
        }
    }
}
