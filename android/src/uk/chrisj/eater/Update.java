package uk.chrisj.eater;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/** A later version of this app, and putting it in the place of this one. */
final class Update {
    static final String FILE = "/eater-map-android.apk"; // `APK` in src/lib/offline/android.js
    private static final String SAID = "uk.chrisj.eater.INSTALLED";
    private static final int PATIENCE = 120; // seconds for Android to say what came of it

    private final Context context;
    private final File file;

    Update(Context context) {
        this.context = context;
        file = new File(context.getNoBackupFilesDir(), "later.apk");
    }

    /** Whether what was fetched is this app, by the same signer, and later than this one. Android refuses any other
     * too, but may first ask somebody about it. */
    boolean here() {
        PackageManager packages = context.getPackageManager();
        int signers = PackageManager.GET_SIGNING_CERTIFICATES;
        PackageInfo found = file.exists() ? packages.getPackageArchiveInfo(file.getPath(), signers) : null;
        if (found == null || found.signingInfo == null || !context.getPackageName().equals(found.packageName)) return false;
        try {
            PackageInfo own = packages.getPackageInfo(context.getPackageName(), signers);
            return found.getLongVersionCode() > own.getLongVersionCode()
                    && Arrays.equals(found.signingInfo.getApkContentsSigners(), own.signingInfo.getApkContentsSigners());
        } catch (PackageManager.NameNotFoundException never) {
            throw new IllegalStateException(never);
        }
    }

    /** Whether this is a later version, which is then kept to be installed. */
    boolean take(byte[] apk) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(apk);
        }
        if (here()) return true;
        drop();
        return false;
    }

    void drop() {
        file.delete();
    }

    /** Has Android put it in the place of this one, which ends this process, if `still` at the last moment. If it comes
     * back, it gives what asks the owner about it, as Android wants that, or null, or throws. */
    Intent install(BooleanSupplier still) throws IOException {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        for (PackageInstaller.SessionInfo last : installer.getMySessions()) installer.abandonSession(last.getSessionId());
        PackageInstaller.SessionParams asked = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        asked.setAppPackageName(context.getPackageName());
        asked.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = installer.createSession(asked);
        BlockingQueue<Intent> said = new ArrayBlockingQueue<>(4);
        BroadcastReceiver hears = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                // The last one says too that it is over, which may be only now.
                if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) == id) said.offer(intent);
            }
        };
        context.registerReceiver(hears, new IntentFilter(SAID), Context.RECEIVER_NOT_EXPORTED);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (OutputStream out = session.openWrite("app", 0, file.length())) {
                Files.copy(file.toPath(), out);
                session.fsync(out);
            }
            if (!still.getAsBoolean()) {
                session.abandon();
                return null;
            }
            // Android writes its answer into this, so it has to be one that can be changed.
            session.commit(PendingIntent.getBroadcast(context, id, new Intent(SAID).setPackage(context.getPackageName()),
                    PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT).getIntentSender());
            Intent answer = said.poll(PATIENCE, TimeUnit.SECONDS);
            if (answer == null) throw new IOException("nothing was said of the update");
            int status = answer.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) return answer.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
            throw new IOException("the update " + status + " " + answer.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        } catch (InterruptedException stop) {
            throw new IOException(stop);
        } finally {
            context.unregisterReceiver(hears);
        }
    }
}
