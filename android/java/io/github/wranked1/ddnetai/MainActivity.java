package io.github.wranked1.ddnetai;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.RelativeSizeSpan;
import android.text.style.StyleSpan;
import android.view.Gravity;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;

// The bot's page in a WebView, once the bot (BotService) answers on 127.0.0.1:7777. Only that page opens inside; any other link
// goes to the phone's browser. The page is under the key of the bot's start (BotService.pageKey, src/bot/pageKey.ts):
// PAGE + "s/<key>/", opened again when a new start of the bot has a new key, and only after the listener on the port has proved
// it is that bot (BotService.check): every load of the page itself asks that proof first, a reload of the page's own included,
// and a poll that gets no proof empties the WebView. Another app that holds the port gets nothing and shows nothing: this app
// says so in its own text. Each time the app comes to the front it starts the bot (a no-op when it plays) and watches the page:
// after "Stop" in the notification the app may still be open, and opening it again must start the bot again.
// A bot that will not come by itself (stopped in the notification, or ended: BotService.ended) is said once and nothing asks the
// port on: a tap on the text starts it again. While the app is not in front the WebView is told so (onPause), and the page's own
// questions stop with it (page.js asks nothing while its document is hidden).
public class MainActivity extends Activity {
    private static final String PAGE = "http://127.0.0.1:7777/";
    private WebView web;
    private TextView wait;
    // THE BACKGROUND HINT: Android has ended the app while the bot played (BotService counts each start it was not asked for). A
    // bar at the top says what the player can change. It shows while there is an end the player has not answered: a tap on its
    // text opens the app's own screen in the phone's settings, where the battery limit is; a tap on its cross only closes it.
    // Either way those ends count as seen, and the bar comes back only after a new one. At the top, not the bottom: the page's
    // own bar of buttons is there. Nothing is asked of the system and no permission is needed.
    private LinearLayout hint;
    private TextView hintText;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private boolean shown;
    // (the key the WebView was given; another one means a new start of the bot, and the page is opened with it again)
    private String shownKey;
    private boolean resumed;
    // (one chain of polls: a pause and a resume in quick succession must not leave two)
    private int gen;
    private long since;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[] {"android.permission.POST_NOTIFICATIONS"}, 1);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(24, 24, 27));
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (botPage(u)) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, u));
                return true;
            }

            // Nothing loads from another app on the phone: no other port of 127.0.0.1, no localhost or [::1], a picture or a
            // frame included. And the page itself (the main frame) loads only from the bot with the key in its address, proved
            // right before (a reload the page asks for itself too): whatever took the port meanwhile gets no load in here.
            // (on a thread of the WebView's own, not the UI's: the proof's request may wait there)
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost();
                boolean local = "127.0.0.1".equals(host) || "localhost".equals(host) || "[::1]".equals(host) || "::1".equals(host);
                if (local && !botPage(u)) return nothing();
                if (botPage(u) && req.isForMainFrame()) {
                    String key = BotService.pageKey;
                    if (key == null || !u.getPath().startsWith("/" + BotService.KEY_PATH + key + "/") || BotService.check(key) != BotService.OURS) return nothing();
                }
                return null;
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        wait = new TextView(this);
        wait.setTextColor(Color.rgb(200, 200, 200));
        // (its own background: over the WebView's white, grey text could not be read)
        wait.setBackgroundColor(Color.rgb(24, 24, 27));
        int pad = (int) (16 * getResources().getDisplayMetrics().density);
        wait.setPadding(pad, pad, pad, pad);
        sayStart();
        wait.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (BotService.stoppedByUser || BotService.ended) {
                    startBot();
                    poll(++gen);
                }
            }
        });
        root.addView(wait, new FrameLayout.LayoutParams(-1, -1));
        hint = new LinearLayout(this);
        hint.setOrientation(LinearLayout.HORIZONTAL);
        hint.setBackgroundColor(Color.rgb(250, 204, 21));
        hint.setVisibility(View.GONE);
        hintText = new TextView(this);
        hintText.setTextColor(Color.rgb(24, 24, 27));
        hintText.setTextSize(14);
        hintText.setPadding(pad, pad / 2, pad / 2, pad / 2);
        hintText.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                BotService.killsSeen(MainActivity.this);
                hint.setVisibility(View.GONE);
                try {
                    startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                } catch (RuntimeException e) {
                    // (a phone without that screen: nothing to open)
                }
            }
        });
        hint.addView(hintText, new LinearLayout.LayoutParams(0, -2, 1));
        // (the cross: a finger-sized square of its own, 48 dp)
        TextView close = new TextView(this);
        close.setText("\u2715");
        close.setTextColor(Color.rgb(24, 24, 27));
        close.setTextSize(18);
        close.setGravity(Gravity.CENTER);
        close.setContentDescription(getString(android.R.string.cancel));
        close.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                BotService.killsSeen(MainActivity.this);
                hint.setVisibility(View.GONE);
            }
        });
        hint.addView(close, new LinearLayout.LayoutParams(pad * 3, pad * 3));
        root.addView(hint, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP));
        setContentView(root);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        int kills = BotService.killsNew(this);
        if (kills > 0) {
            hintText.setText(getString(R.string.hint_kills, kills));
            hint.setVisibility(View.VISIBLE);
        } else hint.setVisibility(View.GONE);
        startBot();
        resumed = true;
        poll(++gen);
    }

    private void startBot() {
        BotService.stoppedByUser = false;
        BotService.ended = false;
        Intent svc = new Intent(this, BotService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc);
        else startService(svc);
        since = System.currentTimeMillis();
        sayStart();
    }

    // THE FIRST SCREEN, before the bot's page is there: the app's name, what is going on (starting; on the first start, and the
    // first one after an update of the app, the unpacking of the bot's files, which takes the longest), and one line of what a
    // player has to know before the page comes: the bot plays on without the app in front, and the notification stops it.
    private void sayStart() {
        boolean unpacking = BotService.unpacking;
        if (unpacking) since = System.currentTimeMillis();
        String head = getString(R.string.app_name);
        String now = getString(unpacking ? R.string.wait_unpacking : R.string.wait_starting);
        SpannableString text = new SpannableString(head + "\n\n" + now + "\n\n" + getString(R.string.wait_about));
        text.setSpan(new StyleSpan(Typeface.BOLD), 0, head.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        text.setSpan(new RelativeSizeSpan(1.6f), 0, head.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        text.setSpan(new RelativeSizeSpan(0.8f), text.length() - getString(R.string.wait_about).length(), text.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        wait.setTypeface(Typeface.DEFAULT);
        wait.setTextSize(18);
        wait.setGravity(Gravity.CENTER);
        wait.setText(text);
    }

    // A short message in the middle, or the log as it is: small, monospaced, from the top left.
    private void say(String text) {
        wait.setTypeface(Typeface.DEFAULT);
        wait.setTextSize(18);
        wait.setGravity(Gravity.CENTER);
        wait.setText(text);
    }

    private void sayLog(String text) {
        wait.setTypeface(Typeface.MONOSPACE);
        wait.setTextSize(11);
        wait.setGravity(Gravity.TOP | Gravity.START);
        wait.setText(text);
    }

    @Override
    protected void onPause() {
        resumed = false;
        web.onPause();
        super.onPause();
    }

    // The page once it answers, every half second until it does.
    private void poll(final int g) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                final String key = BotService.pageKey;
                final int state = BotService.check(key);
                ui.post(new Runnable() {
                    @Override
                    public void run() {
                        answered(state, key, g);
                    }
                });
            }
        }).start();
    }

    // The bot's own page: plain http on 127.0.0.1, port 7777 (BotService.PAGE), and no other; never "localhost", which may lead
    // to [::1], where another app can listen on the same port.
    static boolean botPage(Uri u) {
        return "http".equals(u.getScheme()) && "127.0.0.1".equals(u.getHost()) && u.getPort() == BotService.PORT;
    }

    // An empty answer in place of a load that is refused.
    private static WebResourceResponse nothing() {
        return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
    }

    // The page when the bot has proved it is there; the waiting text again when it stops answering (the bot stopped, or restarts
    // for an update); this app's own text when another app holds the port, and the WebView emptied, so nothing of that app shows.
    // Asked every half second while it is not there and every two seconds while it is, as long as the app is in front.
    private void answered(int state, String key, final int g) {
        if (!resumed || g != gen) return;
        boolean ready = state == BotService.OURS;
        // Not proved (the bot gone, restarting, or something else on the port): the page goes at once, so that nothing of it
        // asks the port on with the old key, or loads whatever took the port.
        if (!ready && shown) web.loadUrl("about:blank");
        if (ready && (!shown || !key.equals(shownKey))) {
            shown = true;
            shownKey = key;
            wait.setVisibility(TextView.GONE);
            web.loadUrl(PAGE + BotService.KEY_PATH + key + "/");
        } else if (state == BotService.OTHER) {
            if (shown) {
                shown = false;
                shownKey = null;
            }
            say(getString(R.string.wait_port));
            wait.setVisibility(TextView.VISIBLE);
        } else if (!ready) {
            if (shown) {
                shown = false;
                since = System.currentTimeMillis();
                sayStart();
                wait.setVisibility(TextView.VISIBLE);
            }
            if (BotService.stoppedByUser) say(getString(R.string.wait_stopped));
            // It ended and is not started again: after !quit on its page only the line; after a fall the end of its log too.
            else if (BotService.ended) {
                String line = getString(R.string.wait_ended);
                if (BotService.endCode == 0) say(line);
                else sayLog(line + "\n\n" + logTail());
            }
            // The bot's files are being unpacked (the first start): said so, and the half minute below counts from its end.
            else if (BotService.unpacking) sayStart();
            // Still nothing after half a minute: the end of the bot's log, so that whoever tests it sees why.
            else if (System.currentTimeMillis() - since > 30_000) sayLog(logTail());
            else sayStart();
            // Nothing is coming by itself (no process of the bot is left): no more questions to the port until the tap.
            if (key == null && (BotService.stoppedByUser || BotService.ended)) return;
        }
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (resumed && g == gen) poll(g);
            }
        }, ready ? 2000 : 500);
    }

    private String logTail() {
        File f = new File(getFilesDir(), "bot.log");
        String head = getString(R.string.wait_log) + "\n\n";
        try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
            long n = Math.min(r.length(), 1500);
            byte[] b = new byte[(int) n];
            r.seek(r.length() - n);
            r.readFully(b);
            // (without the terminal's colour codes, which a TextView shows as text)
            return head + new String(b, StandardCharsets.UTF_8).replaceAll("\u001B\\[[0-9;?]*[A-Za-z]", "");
        } catch (Exception e) {
            return head + "(" + e.getMessage() + ")";
        }
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        // (the bot plays on: the notification stops it)
        else moveTaskToBack(true);
    }
}
