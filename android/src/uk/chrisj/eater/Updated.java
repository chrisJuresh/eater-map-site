package uk.chrisj.eater;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** This version has taken the place of the last one, which Android ended in the middle of whatever it did. */
public final class Updated extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) ((App) context.getApplicationContext()).updated();
    }
}
