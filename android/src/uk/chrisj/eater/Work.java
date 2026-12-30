package uk.chrisj.eater;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** A download that the system runs, whether or not the app is open.
 * It says which network to use, starts it once there is one, and stops it when that has gone. */
public final class Work extends JobService {
    @Override
    public boolean onStartJob(JobParameters job) {
        App app = (App) getApplication();
        boolean noticed = job.getJobId() == App.DOWNLOAD;
        if (job.isUserInitiatedJob()) {
            setNotification(job, App.DOWNLOAD, app.progress(), JOB_END_NOTIFICATION_POLICY_REMOVE);
        }
        new Thread(() -> {
            Keeper.End end = app.run(job.getNetwork(), Long.MAX_VALUE, noticed);
            if (end == Keeper.End.FULL || end == Keeper.End.KEPT && noticed) app.say(end);
            // Again after a while, or at once when it is stopped, which `onStopJob` has said by then.
            // Another run in its way may be one that the system ends early.
            boolean barred = end == null && job.getJobId() != App.LOOK;
            jobFinished(job, barred || end == Keeper.End.OFFLINE || end == Keeper.End.WIFI);
        }, "work").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters job) {
        ((App) getApplication()).stop();
        return true;
    }
}
