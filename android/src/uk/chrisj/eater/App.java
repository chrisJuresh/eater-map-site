package uk.chrisj.eater;

import android.app.Application;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.text.format.Formatter;
import android.util.Log;
import java.io.File;
import java.io.IOException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Consumer;

/** What the window and the downloads share: what is kept, when to fetch, and the notifications. */
public final class App extends Application {
    static final int DOWNLOAD = 1; // the jobs, and the notification of the first
    static final int LOOK = 2;
    static final int REST = 3;
    static final int TOLD = 4;
    static final int UPDATE = 5; // the last two jobs look for a later version of the app, the second soon after it was closed
    static final int SOON = 6;
    static final int LATER = 7; // the notification that there is one
    private static final String CHANNEL = "keeping";
    private static final long SPARE = 500_000_000; // bytes left free, near what Android calls a full phone
    private static final long HERE = 10_000_000; // bytes fetched with no more ado while the app is open
    private static final int PATIENCE = 60_000; // ms
    private static final long PAUSE = 5_000; // ms
    private static final long EVERY = 6 * 60 * 60_000L; // ms between looks for a new build with the app closed
    private static final long CLOSED = 15 * 60_000L; // ms after which nobody is likely to be coming straight back
    private static final long NOTED = 1_000; // ms between saying how far it is
    private static final int PAGE_PATIENCE = 1_200; // ms, as `NAVIGATION_TIMEOUT_MS` in the site's cache-policy.js

    private final ExecutorService aside = Executors.newCachedThreadPool();
    private final ReentrantLock updating = new ReentrantLock(); // taken before `running`
    private final ReentrantLock running = new ReentrantLock();
    private volatile boolean shown; // that the app is on the screen
    private FutureTask<Kept> reading;
    private File root;
    private SharedPreferences notes;
    private volatile Halt halt = new Halt();
    private long done;
    private long total;
    private long said;

    @Override
    public void onCreate() {
        super.onCreate();
        notes = getSharedPreferences("notes", MODE_PRIVATE);
        root = new File(getNoBackupFilesDir(), "map");
        root.mkdirs();
        reading = new FutureTask<>(() -> new Kept(root));
        aside.execute(reading);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "The map and updates", NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        notifications().createNotificationChannel(channel);
    }

    Kept kept() {
        try {
            return reading.get();
        } catch (Exception broken) {
            throw new IllegalStateException(broken);
        }
    }

    // --- the page --------------------------------------------------------------

    /** The page as the site has it now, or null for the one that is kept: with no connection, or one that is
     * no use. The same as `networkFirst` in the site's service worker. */
    byte[] page() {
        Network network = connectivity().getActiveNetwork();
        if (network == null) return null;
        Halt mine = new Halt();
        Future<byte[]> asked = aside.submit(() -> new Site(Built.ORIGIN, PATIENCE, network::openConnection).get("/", mine));
        try {
            return asked.get(PAGE_PATIENCE, TimeUnit.MILLISECONDS);
        } catch (ExecutionException | InterruptedException | TimeoutException none) {
            aside.execute(mine::now); // which may itself wait for the connection
            return null;
        }
    }

    /** The colour of the bars, which the page says: it may have been told to be light on a dark phone. */
    int color() {
        return notes.getInt("color", 0);
    }

    void color(int color) {
        notes.edit().putInt("color", color).apply();
    }

    // --- keeping ---------------------------------------------------------------

    /** The page is open, and has drawn its map. `ask` is run if there is a download to say more about. */
    void sync(Runnable ask) {
        aside.execute(() -> look(ask));
    }

    private void look(Runnable ask) {
        everySoOften();
        if (running.isLocked()) return; // it is being seen to
        Network network = connectivity().getActiveNetwork();
        Keeper.End end = free(network) ? run(network, HERE, false) : Keeper.End.WIFI;
        if (end == null || end == Keeper.End.KEPT || end == Keeper.End.FULL) return;
        // What is new to a map that is all here can wait for the next look.
        if (end != Keeper.End.MORE && notes.getBoolean("kept", false)) return;
        later();
        ask.run();
    }

    /** Looks for a new build of the site, and for a later version of the app, with the app closed. */
    private void everySoOften() {
        for (int id : new int[] {LOOK, UPDATE}) {
            if (jobs().getPendingJob(id) == null) jobs().schedule(job(id).setPeriodic(EVERY).setRequiresBatteryNotLow(true).build());
        }
    }

    /** Has the system go on with it, whether or not the app is open. It has to be asked while it is. Asked
     * again, it forgets how often it was stopped, after which it waits for hours. */
    private void later() {
        if (jobs().schedule(job(DOWNLOAD).setUserInitiated(true).build()) == JobScheduler.RESULT_SUCCESS) return;
        jobs().schedule(job(REST).build()); // the app was closed meanwhile
    }

    /** It goes on after the phone was restarted, and by Wi-Fi that nobody pays for by the byte alone. */
    private JobInfo.Builder job(int id) {
        NetworkRequest wifi = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .build();
        return new JobInfo.Builder(id, new ComponentName(this, Work.class)).setRequiredNetwork(wifi).setPersisted(true);
    }

    /** Whether this network is Wi-Fi that nobody pays for by the byte. */
    private boolean free(Network network) {
        NetworkCapabilities can = network == null ? null : connectivity().getNetworkCapabilities(network);
        return can != null
                && can.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                && !can.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                && can.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
    }

    /** Fetches by this network, unless that is being done already, which is null. `noticed` is that the
     * notification says how far it is. */
    Keeper.End run(Network network, long most, boolean noticed) {
        if (!running.tryLock()) return null;
        try {
            Halt mine = halt = new Halt();
            Keeper.End end = new Keeper(kept(), root, SPARE, PAUSE)
                    .run(most, site(network), mine, (done, total) -> far(done, total, noticed && !mine.halted()));
            if (end == Keeper.End.KEPT) notes.edit().putBoolean("kept", true).remove("told").apply();
            return end;
        } finally {
            running.unlock();
        }
    }

    /** The site, by that network and no other, so that nothing goes over mobile data when Wi-Fi is lost. */
    private Site site(Network network) {
        return new Site(Built.ORIGIN, PATIENCE, url -> {
            if (!free(network)) throw new Site.NoWifi();
            return network.openConnection(url);
        });
    }

    /** Ends what is being fetched. It is gone on with where it stopped. */
    void stop() {
        halt.now();
    }

    // --- a later version of the app --------------------------------------------

    /** Whether Android lets the app install one with nobody asked. The owner of the phone allows it once. */
    boolean updates() {
        return getPackageManager().canRequestPackageInstalls();
    }

    void shown(boolean shown) {
        this.shown = shown;
        if (shown) jobs().cancel(SOON);
        else soon();
    }

    /** Looks for one once the app has been closed for a while. */
    void soon() {
        jobs().schedule(job(SOON).setMinimumLatency(CLOSED).build());
    }

    /** Fetches one, if the site has it, and installs it, unless the app is in use. */
    void update(Network network) {
        if (shown || !updating.tryLock()) return;
        try {
            Update later = new Update(this);
            if (!later.take(site(network).get(Update.FILE, new Halt()))) return;
            if (!running.tryLock()) {
                soon(); // the map is being fetched, or only looked for
                return;
            }
            try {
                if (later.install(() -> !shown) != null) notifications().notify(LATER, newer());
            } finally {
                running.unlock();
            }
        } catch (IOException | RuntimeException none) { // Android throws either
            Log.i("eater", "no update: " + none); // or no Wi-Fi, or it was refused: it is looked for again
        } finally {
            updating.unlock();
        }
    }

    /** Installs one, as somebody has asked for it: the one that is here, or with `fetch` the site's, by whatever
     * connection there is. `ask` is given Android's own question, and `came` whether it came to that. It is told
     * nothing if it is installed, which ends this process. */
    void install(boolean fetch, Consumer<Intent> ask, Consumer<Boolean> came) {
        new Thread(() -> {
            boolean asked = false;
            updating.lock();
            try {
                Update later = new Update(this);
                if (fetch) {
                    Network network = connectivity().getActiveNetwork();
                    if (network == null) return;
                    later.take(new Site(Built.ORIGIN, PATIENCE, network::openConnection).get(Update.FILE, new Halt()));
                }
                if (!later.here()) return;
                stop();
                running.lock();
                try {
                    Intent question = later.install(() -> true);
                    if (question != null) ask.accept(question);
                    asked = true;
                } finally {
                    running.unlock();
                }
            } catch (IOException | RuntimeException refused) {
                Log.w("eater", refused);
            } finally {
                updating.unlock();
                came.accept(asked);
            }
            if (!notes.getBoolean("kept", false)) later(); // the download that was stopped
        }, "install").start();
    }

    /** This is the later one. A download that was under way goes on, and so does looking for the next. */
    void updated() {
        new Update(this).drop();
        notifications().cancel(LATER);
        everySoOften();
        if (!notes.getBoolean("kept", false)) jobs().schedule(job(REST).build());
    }

    /** It leads to `install`, by way of the window, as Android asks nothing of somebody who is not looking. */
    private Notification newer() {
        Intent install = new Intent(Shell.INSTALL, null, this, Shell.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return notification("There is a newer version of this app", "Tap to install it.")
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(this, 0, install, PendingIntent.FLAG_IMMUTABLE))
                .build();
    }

    // --- notifications ---------------------------------------------------------

    private void far(long done, long total, boolean noticed) {
        synchronized (this) {
            this.done = done;
            this.total = total;
            long now = System.currentTimeMillis();
            if (Math.abs(now - said) < NOTED) return;
            said = now;
        }
        if (noticed) notifications().notify(DOWNLOAD, progress());
    }

    synchronized Notification progress() {
        String far = total == 0
                ? "Starting…"
                : Formatter.formatShortFileSize(this, done) + " of " + Formatter.formatShortFileSize(this, total);
        return notification("Saving the map for offline", far)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setProgress(1000, total == 0 ? 0 : (int) (1000 * done / total), total == 0)
                .build();
    }

    /** How it ended, to somebody who may not have the app open. Once, and not at every look. */
    void say(Keeper.End end) {
        if (end == Keeper.End.FULL && !notes.getString("told", "").isEmpty()) return;
        if (end == Keeper.End.FULL) notes.edit().putString("told", end.name()).apply();
        Notification.Builder saying = end == Keeper.End.FULL
                ? notification("The map could not be saved", "This phone is full. It goes on by itself once there is room.")
                : notification("The map is saved", "It all works with no connection now.");
        notifications().notify(TOLD, saying.setAutoCancel(true).build());
    }

    private Notification.Builder notification(String title, String text) {
        Intent open = new Intent(this, Shell.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.small)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE));
    }

    NotificationManager notifications() {
        return getSystemService(NotificationManager.class);
    }

    private JobScheduler jobs() {
        return getSystemService(JobScheduler.class);
    }

    private ConnectivityManager connectivity() {
        return getSystemService(ConnectivityManager.class);
    }
}
