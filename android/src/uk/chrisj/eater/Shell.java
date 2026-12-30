package uk.chrisj.eater;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.URISyntaxException;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.Queue;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The site's own page in a window. What it asks for is answered from the phone where that is kept. */
public final class Shell extends Activity {
    /** To be started with this is to install the later version that is here. */
    static final String INSTALL = "uk.chrisj.eater.INSTALL";

    private static final int WHERE = 0; // what may be asked for
    private static final int NOTICES = 1;
    private static final String[][] PERMISSIONS = {
        {Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION},
        {Manifest.permission.POST_NOTIFICATIONS}
    };
    private static final long YOUNG = 10_000; // ms
    private static final Pattern RANGE = Pattern.compile("bytes=(\\d+)-(\\d*)");
    private static final int LIGHT_BARS = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;

    private App app;
    private FrameLayout frame;
    private WebView web;
    private View lost;
    private TextView said;
    private final Queue<Integer> asking = new ArrayDeque<>(); // the first is on the screen
    private Runnable located; // answers the page, which waits to hear whether it may know where it is
    private boolean behind; // whether the back gesture is the page's
    private final OnBackInvokedCallback back = () -> web.goBack();
    private volatile byte[] shown; // the page that is open
    private long made;
    private boolean visible;
    private boolean gone; // whether the page went while it was not

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        app = (App) getApplication();
        made = SystemClock.elapsedRealtime();
        frame = new FrameLayout(this);
        // Between the bars and clear of the camera, as Chrome shows an installed site. Not clear of the
        // keyboard, which there too lies over the page.
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            var bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        web = new WebView(this);
        frame.addView(web);
        lost = lost();
        frame.addView(lost);
        setContentView(frame);
        getWindow().setNavigationBarContrastEnforced(false);
        color(app.color() != 0 ? app.color() : getColor(R.color.page));

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setBuiltInZoomControls(true); // a pinch zooms the page where the page does nothing with it
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100); // as Chrome, which leaves the size of a page's text to the page
        WebView.setWebContentsDebuggingEnabled(Built.DEBUG);
        web.addJavascriptInterface(new Page(), "eaterApp");
        web.setWebChromeClient(new Chrome());
        web.setWebViewClient(new Client());
        if (saved == null || web.restoreState(saved) == null) web.loadUrl(Built.ORIGIN + "/");
        if (saved == null) asked(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        asked(intent);
    }

    private void asked(Intent intent) {
        if (INSTALL.equals(intent.getAction())) install(false);
    }

    private void install(boolean fetch) {
        app.install(fetch, question -> runOnUiThread(() -> {
            if (!isDestroyed()) startActivity(question);
        }), came -> runOnUiThread(() -> {
            if (!isDestroyed()) web.evaluateJavascript("dispatchEvent(new CustomEvent('eaterupdate', { detail: " + came + " }))", null);
        }));
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    /** The app can stay open for days: if the site has a newer page than this one, that is shown. */
    @Override
    protected void onStart() {
        super.onStart();
        visible = true;
        app.shown(true);
        app.notifications().cancel(App.TOLD);
        if (gone) {
            recreate();
            return;
        }
        web.onResume();
        byte[] open = shown;
        if (open == null) return;
        new Thread(() -> {
            byte[] now = app.page();
            if (now != null && !Arrays.equals(now, open)) runOnUiThread(() -> {
                if (!isDestroyed()) web.reload();
            });
        }, "newer").start();
    }

    @Override
    protected void onStop() {
        visible = false;
        app.shown(false);
        web.onPause();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    /** Behind the bars, whose own signs are then dark or light. */
    private void color(int color) {
        frame.setBackgroundColor(color);
        web.setBackgroundColor(color);
        boolean light = Color.luminance(color) > 0.5;
        said.setTextColor(light ? Color.BLACK : Color.WHITE);
        getWindow().getInsetsController().setSystemBarsAppearance(light ? LIGHT_BARS : 0, LIGHT_BARS);
    }

    // --- what the page asks for ------------------------------------------------

    /** From the phone, or null for the site to answer. */
    private WebResourceResponse answer(WebResourceRequest request) {
        Uri url = request.getUrl();
        if (!request.getMethod().equals("GET") || !ours(url)) return null;
        String path = url.getEncodedPath();
        try {
            if ("/".equals(path)) return page();
            Kept.Item item = app.kept().at(path);
            return item == null ? null : file(item, request);
        } catch (IOException gone) {
            return null;
        }
    }

    /** The page is the site's newest where there is a connection, or an older build would never go. */
    private WebResourceResponse page() throws IOException {
        byte[] body = app.page();
        Kept.Item kept = body == null ? app.kept().at("/") : null;
        if (kept != null) {
            try (var in = app.kept().open(kept)) {
                body = in.readAllBytes();
            }
        }
        shown = body;
        if (body == null) return null;
        return new WebResourceResponse("text/html", "utf-8", 200, "OK", Map.of("Cache-Control", "no-store"), new ByteArrayInputStream(body));
    }

    /** All of it, or the part that is asked for, as the map does of its large files. */
    private WebResourceResponse file(Kept.Item item, WebResourceRequest request) throws IOException {
        String[] type = item.type().split(";charset=");
        String charset = type.length > 1 ? type[1] : null;
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("Accept-Ranges", "bytes");
        // By this the map sees that a file it has read a part of is now another one, and starts over with it.
        headers.put("ETag", '"' + item.sum() + '"');
        String asked = request.getRequestHeaders().getOrDefault("Range", request.getRequestHeaders().get("range"));
        Matcher range = RANGE.matcher(asked == null ? "" : asked);
        if (!range.matches() || Long.parseLong(range.group(1)) >= item.bytes()) {
            return new WebResourceResponse(type[0], charset, 200, "OK", headers, app.kept().open(item));
        }
        long from = Long.parseLong(range.group(1));
        long last = item.bytes() - 1;
        long to = range.group(2).isEmpty() ? last : Math.min(Long.parseLong(range.group(2)), last);
        headers.put("Content-Range", "bytes " + from + "-" + to + "/" + item.bytes());
        return new WebResourceResponse(type[0], charset, 206, "Partial Content", headers, app.kept().open(item, from, to));
    }

    private static boolean ours(Uri url) {
        return Built.ORIGIN.equals(url.getScheme() + "://" + url.getEncodedAuthority());
    }

    private final class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return answer(request);
        }

        /** Nothing but the site opens in here, where it would be given `eaterApp`. */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (ours(request.getUrl())) return false;
            leave(request.getUrl());
            return true;
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean reloaded) {
            behind(view.canGoBack());
        }

        /** The page's own process ended, which Android may do for its memory while the app is not on the
         * screen. It is only opened again when somebody looks, and not over and over if it fails each time:
         * false ends the app. */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (detail.didCrash() && SystemClock.elapsedRealtime() - made < YOUNG) return false;
            gone = true;
            if (visible) recreate();
            return true;
        }
    }

    /** Opens it in the app it belongs to. An `intent:` link, as the one to Citymapper is, names that app,
     * and says where to go without it. */
    private void leave(Uri url) {
        Intent go = new Intent(Intent.ACTION_VIEW, url);
        String without = null;
        if ("intent".equals(url.getScheme())) {
            try {
                go = Intent.parseUri(url.toString(), Intent.URI_INTENT_SCHEME);
            } catch (URISyntaxException odd) {
                return;
            }
            without = go.getStringExtra("browser_fallback_url");
            // A link may open what is meant to be opened by links, and nothing else.
            go.setComponent(null);
            go.setSelector(null);
            go.setFlags(0);
        }
        go.addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            startActivity(go);
        } catch (ActivityNotFoundException | SecurityException none) {
            if (without != null && without.startsWith("https://")) leave(Uri.parse(without));
        }
    }

    private void behind(boolean page) {
        if (behind == page) return;
        behind = page;
        if (page) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, back);
        } else {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(back);
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public void onProgressChanged(WebView view, int percent) {
            if (percent == 100) look();
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            located = () -> callback.invoke(origin, may(WHERE), false);
            ask(WHERE);
        }
    }

    private boolean may(int what) {
        return checkSelfPermission(PERMISSIONS[what][0]) == PackageManager.PERMISSION_GRANTED;
    }

    /** One at a time: Android answers no to a second question while the first is on the screen. */
    private void ask(int what) {
        if (may(what)) {
            answered(what);
        } else if (!asking.contains(what)) {
            asking.add(what);
            if (asking.size() == 1) requestPermissions(PERMISSIONS[what], what);
        }
    }

    private void answered(int what) {
        if (what != WHERE || located == null) return;
        located.run();
        located = null;
    }

    @Override
    public void onRequestPermissionsResult(int what, String[] permissions, int[] results) {
        asking.remove(what);
        answered(what);
        if (!asking.isEmpty()) requestPermissions(PERMISSIONS[asking.peek()], asking.peek());
    }

    // --- what the page says ----------------------------------------------------

    /** What `src/lib/offline/android.js` calls, which it does from another thread. The site is newer than the
     * app, so what is here stays, and does what it did. */
    private final class Page {
        /** The page has drawn its map: now is the time to fetch what is new. */
        @JavascriptInterface
        public void keep() {
            app.sync(() -> runOnUiThread(() -> ask(NOTICES)));
        }

        /** The page is light or dark, as `#rrggbb`. */
        @JavascriptInterface
        public void color(String color) {
            int parsed;
            try {
                parsed = Color.parseColor(color);
            } catch (IllegalArgumentException odd) {
                return;
            }
            app.color(parsed);
            runOnUiThread(() -> Shell.this.color(parsed));
        }

        /** For the page to see whether the site has a later one. */
        @JavascriptInterface
        public int version() {
            return Built.VERSION;
        }

        /** Whether a later version of the app installs itself. */
        @JavascriptInterface
        public boolean updates() {
            return app.updates();
        }

        /** Fetches the later version there is and installs it, now. `eaterupdate` says if that ended with this one still
         * here: true is that Android asks about it, and false that it did not work. */
        @JavascriptInterface
        public void update() {
            install(true);
        }

        /** Android's own page, on which that is allowed. */
        @JavascriptInterface
        public void allow() {
            runOnUiThread(() -> startActivity(
                    new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))));
        }

        @JavascriptInterface
        public void share(String title, String url) {
            Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain");
            send.putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TITLE, title).putExtra(Intent.EXTRA_TEXT, url);
            startActivity(Intent.createChooser(send, null));
        }
    }

    // --- no page ---------------------------------------------------------------

    /** Puts `lost` over the browser's own word that there is no page. */
    private void look() {
        web.evaluateJavascript("location.protocol", said -> {
            boolean failed = said.contains("chrome-error:");
            lost.setVisibility(failed ? View.VISIBLE : View.GONE);
            web.setVisibility(failed ? View.INVISIBLE : View.VISIBLE);
        });
    }

    /** What there is to see when the page cannot be had, from the phone or the site. */
    private View lost() {
        said = new TextView(this);
        said.setText("The map is not saved on this phone yet, and the site could not be reached.");
        said.setGravity(Gravity.CENTER);
        said.setTextSize(17);
        int side = (int) (32 * getResources().getDisplayMetrics().density);
        said.setPadding(side, 0, side, side / 2);
        Button again = new Button(this);
        again.setText("Try again");
        again.setBackgroundTintList(ColorStateList.valueOf(0xff0a6cff));
        again.setTextColor(Color.WHITE);
        again.setOnClickListener(view -> web.loadUrl(Built.ORIGIN + "/"));
        LinearLayout both = new LinearLayout(this);
        both.setOrientation(LinearLayout.VERTICAL);
        both.setGravity(Gravity.CENTER);
        both.addView(said, new LinearLayout.LayoutParams(-1, -2));
        both.addView(again, new LinearLayout.LayoutParams(-2, -2));
        both.setVisibility(View.GONE);
        return both;
    }
}
