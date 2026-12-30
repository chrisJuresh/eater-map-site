package uk.chrisj.eater;

import java.io.File;
import java.util.HexFormat;

/** What `keeping.test.mjs` asks of the app's own classes, a line at a time, answered a line at a time. */
final class Try {
    public static void main(String[] args) throws Exception {
        File root = new File(args[0]);
        Kept kept = new Kept(root);
        for (String line; (line = read()) != null; ) {
            String[] ask = line.split(" ");
            String said = switch (ask[0]) {
                case "run" -> run(kept, root, ask);
                case "answer" -> answer(kept, ask[1]);
                case "part" -> part(kept, ask);
                case "reopen" -> {
                    kept = new Kept(root);
                    yield "";
                }
                default -> throw new IllegalArgumentException(line);
            };
            System.out.println("= " + said);
        }
    }

    /** run ORIGIN MOST SPARE WIFI: how it ended, and how far it said it was. */
    private static String run(Kept kept, File root, String[] ask) {
        long[] far = {0, 0};
        int[] left = {Integer.parseInt(ask[4])}; // requests before the Wi-Fi goes
        Site site = new Site(ask[1], 5_000, url -> {
            if (left[0]-- <= 0) throw new Site.NoWifi();
            return url.openConnection();
        });
        Keeper.End end = new Keeper(kept, root, Long.parseLong(ask[3]), 1).run(Long.parseLong(ask[2]), site, new Halt(), (done, total) -> {
            far[0] = done;
            far[1] = total;
        });
        return end + " " + far[0] + " " + far[1];
    }

    private static String answer(Kept kept, String path) throws Exception {
        Kept.Item item = kept.at(path);
        if (item == null) return "none";
        try (var in = kept.open(item)) {
            return item.type() + " " + HexFormat.of().formatHex(in.readAllBytes());
        }
    }

    /** part PATH FROM TO SKIPS: read as a WebView does, or as one that does not go there itself. */
    private static String part(Kept kept, String[] ask) throws Exception {
        long from = Long.parseLong(ask[2]);
        try (var in = kept.open(kept.at(ask[1]), from, Long.parseLong(ask[3]))) {
            if (from >= in.available()) return "none";
            if (ask[4].equals("true") && in.skip(from) != from) return "none";
            return new String(in.readAllBytes(), "US-ASCII");
        }
    }

    private static String read() throws Exception {
        StringBuilder line = new StringBuilder();
        for (int one; (one = System.in.read()) >= 0; ) {
            if (one == '\n') return line.toString();
            line.append((char) one);
        }
        return null;
    }
}
