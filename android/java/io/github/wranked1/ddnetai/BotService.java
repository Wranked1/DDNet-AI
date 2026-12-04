package io.github.wranked1.ddnetai;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.os.BatteryManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.service.quicksettings.TileService;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Enumeration;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONException;
import org.json.JSONObject;

// THE BOT, run as on a PC: start.mjs in the app's own folder, by the Node.js the APK carries as a native library (libnode.so with
// its libraries beside it, android/build.sh). A foreground service with a notification and a partial wake lock, so that Android
// keeps it while the screen is off; the notification's "Stop" ends it. Exit code 75 (an update, !restart, a server switch) starts
// it again, as run.sh does, and the bot knows it (DDNET_AI_LAUNCHER), so it ends with 75 instead of starting itself again
// inside its own process.
// The app's own texts are string resources (res/values, res/values-ru): Android picks the language, and the bot starts in it.
// WHAT THE SERVICE TELLS THE BOT (report(), src/bot/bot.ts phoneReport): that the phone went to another network, the moment
// Android says so (the bot connects again at once instead of waiting 15 to 20 s for its own timeout), and with each look of the
// status watcher the battery (its level, whether it charges, whether Android lets this app run unrestricted in the background):
// the bot's page shows it, and the bot's own route search stops on a low battery.
public class BotService extends Service {
    static final String STOP = "io.github.wranked1.ddnetai.STOP";
    // "Stop" in the notification, until the app starts the bot again (MainActivity): the page then says the bot is stopped
    // instead of waiting for it.
    static volatile boolean stoppedByUser;
    // The bot's process is gone and nothing starts it again: it was asked to quit on its page (code 0), or it fell and the starts
    // below did not help. The app then says so and starts it at a tap, instead of waiting for a page that will not come.
    static volatile boolean ended;
    static volatile int endCode;
    // The bot's thread is there and "Stop" has not been asked: what the quick settings tile shows (BotTile).
    static volatile boolean playing;
    // The bot's files are being unpacked from the APK (the first start, and the first one after an update of the app): the wait
    // screen says so instead of showing a log that has nothing yet (MainActivity).
    static volatile boolean unpacking;
    // A BOT THAT FELL IS STARTED AGAIN. When memory is short Android may end the bot's process alone (it is the largest of the
    // app's), and a crash ends it too: any code but 0 (asked to quit) and 75 (its own restart). After 5 s, 20 s and 60 s, three
    // times in a row at most; a run of ten minutes clears the count.
    private static final long[] AGAIN_MS = {5000, 20000, 60000};
    private static final long CALM_MS = 600000;
    // ENDED IN THE BACKGROUND. Android ended the whole app while the bot played and starts the service again by itself
    // (START_STICKY: a start with no intent). Each such start is counted in the app's own preferences; MainActivity says once
    // per new one what the player can change (the battery limit) and marks them seen.
    private static final String PREFS = "ddnetai";
    private static final String KILLS = "kills";
    private static final String KILLS_SEEN = "killsSeen";
    // WHAT THE NOTIFICATION SAYS: the bot's own status in a few words (in the game and where, connecting, or why it is not in the
    // game), asked of its page every WATCH_MS while its process lives, and only of the bot itself (check, as "Stop" does). Until
    // the first answer, and when none comes, the line it always had.
    private static final long WATCH_MS = 15000;
    private volatile String said = "";
    private int watchGen;
    private static final String CHANNEL = "bot";
    // The bot's files in the APK, extracted to files/ddnet-ai the first time and after the APK changes; the bot's own updates
    // write there afterwards, and the player's files (settings.json, runs/) are never in the APK.
    private static final String ASSETS = "assets/ddnet-ai/";
    private static final int RESTART_EXIT = 75;
    // The bot's page: "Stop" asks the bot to leave the server through it, with !quit as if typed there. 127.0.0.1 itself, never
    // "localhost" (that name may lead to [::1], where another app can listen on the same port).
    static final int PORT = 7777;
    static final String PAGE = "http://127.0.0.1:7777/";
    // THE PAGE'S KEY (src/bot/pageKey.ts): every app on the phone shares 127.0.0.1, so the bot's page answers only under
    // PAGE + "s/<key>/", the app's WebView and this service's own requests. 32 random bytes for each start of the bot, handed
    // to it in its environment only (never on its command line, in a file or in the log); gone with that process. No cookie:
    // one way in, the same as in Termux's browser. Before the key goes to the port, check() asks the listener to prove it is
    // this bot: another app that took the port first gets nothing.
    static final String KEY_ENV = "DDNET_AI_PAGE_KEY";
    static final String KEY_PATH = "s/";
    static final String PROOF_PATH = "proof/";
    static final String PROOF_LABEL = "ddnet-ai page proof";
    static volatile String pageKey;
    // check(): the bot with this key answers on the port; nothing answers (yet); something else answers.
    static final int OURS = 0;
    static final int NONE = 1;
    static final int OTHER = 2;
    private static final SecureRandom RANDOM = new SecureRandom();
    // The log keeps the runs before this one (a !restart is a new process here) up to this size; past it, the whole of it
    // becomes bot.log.1 and a new one starts.
    private static final long LOG_MAX = 2L << 20;

    private volatile Process proc;
    private volatile boolean stopping;
    // A start asked for while the last "Stop" still waits for the bot to leave: once it has, the bot starts again.
    private boolean startAgain;
    private Thread runner;
    // THE WAKE LOCK IS HELD WHILE THE BOT HAS A GAME TO PLAY: from the service's start, and let go while the bot's status says
    // it is out of the game for good (banned, kicked: nothing happens until the player changes something) and when the service
    // ends. A stopped bot holds none: "Stop" ends the service.
    private PowerManager.WakeLock wake;
    // (foreground(): its refusal is written to the log once in a service's life)
    private boolean refusedSaid;
    // The phone's default network as Android last told it, and its addresses: another one is told to the bot (changed()).
    private ConnectivityManager.NetworkCallback netCb;
    private final Object netLock = new Object();
    private Network net;
    private String netAddrs;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel(CHANNEL, "DDNet AI", NotificationManager.IMPORTANCE_LOW));
        // (refused, as Android 12 and newer do from the background: onStartCommand ends the service, and until then it takes
        // no wake lock and listens for no network)
        if (!foreground()) return;
        arm();
    }

    // The wake lock and the network watch, once, for a service Android let into the foreground.
    private void arm() {
        synchronized (this) {
            if (wake != null) return;
            PowerManager pm = getSystemService(PowerManager.class);
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ddnetai:bot");
            hold(true);
        }
        watchNetwork();
    }

    private void hold(boolean on) {
        synchronized (this) {
            if (wake == null) return;
            if (on && !wake.isHeld()) wake.acquire();
            else if (!on && wake.isHeld()) wake.release();
        }
    }

    // (again at each start: after "Stop" the service left the foreground, and a start that comes before it is gone must
    // bring it back, or Android ends the app for a foreground service that never said so)
    // Android 12 and newer may refuse it when the service is started while the app is in the background (the system's own
    // restart of a sticky service after it ended the app is such a start: ForegroundServiceStartNotAllowedException, an
    // IllegalStateException). Left uncaught it would end the app before anything is counted, so it is caught: false, and the
    // caller counts it and ends the service.
    private boolean foreground() {
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(1, note(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(1, note());
            return true;
        } catch (IllegalStateException | SecurityException e) {
            // (onCreate and onStartCommand both ask, a moment apart: one line for the two)
            if (!refusedSaid) write(new File(getFilesDir(), "bot.log"), "\n== " + new java.util.Date() + ": Android refused the foreground service (" + e.getClass().getSimpleName() + "); the bot is not started until the app is opened\n");
            refusedSaid = true;
            return false;
        }
    }

    private Notification note() {
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent tap = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, BotService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        String text = said;
        return b.setContentTitle("DDNet AI")
                .setContentText(!text.isEmpty() ? text : getString(R.string.note_playing))
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentIntent(tap)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .addAction(android.R.drawable.ic_media_pause, getString(R.string.note_stop), stop)
                .build();
    }

    // The notification's line, when it changes. Under the service's lock and never once "Stop" took the notification away or the
    // bot's thread has gone: a notification put up after that would stay for good.
    private void say(String text) {
        synchronized (this) {
            if (text.equals(said) || stopping || runner == null) return;
            said = text;
            getSystemService(NotificationManager.class).notify(1, note());
        }
    }

    // One watcher for each start of the bot's thread: it ends with that thread, or when a later start has its own.
    private void watch(int gen) {
        for (;;) {
            try {
                Thread.sleep(WATCH_MS);
            } catch (InterruptedException e) {
                return;
            }
            synchronized (this) {
                if (runner == null || gen != watchGen) return;
            }
            String key = pageKey;
            if (key == null || stopping) continue;
            String text = status(key);
            if (text != null) say(text);
            // (out of the game for good: nothing to stay awake for; back in it, or trying: awake again)
            if (text != null) hold(!idle);
            String battery = battery();
            if (battery != null) report(battery);
        }
    }

    // Whether the last status read said the bot is out of the game and will not try again (watch(), hold()).
    private volatile boolean idle;

    // The bot's status from its page (GET api under the key, to the bot itself only) as the notification's line, or null when
    // there is no answer to read.
    private String status(String key) {
        if (check(key) != OURS) return null;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(PAGE + KEY_PATH + key + "/api").openConnection();
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(1000);
            c.setReadTimeout(3000);
            if (c.getResponseCode() != 200) return null;
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) {
                    body.write(buf, 0, n);
                    if (body.size() > (1 << 20)) return null;
                }
            }
            JSONObject st = new JSONObject(new String(body.toByteArray(), StandardCharsets.UTF_8)).getJSONObject("status");
            String phase = st.optString("phase");
            String server = st.optString("server");
            boolean last = "offline".equals(phase) && st.optBoolean("noReconnect");
            if ("online".equals(phase)) {
                idle = false;
                return getString(R.string.note_online, server);
            }
            if ("connecting".equals(phase)) {
                idle = false;
                return getString(R.string.note_connecting, server);
            }
            if (!"offline".equals(phase)) return null;
            idle = last;
            String why = st.optString("offlineReason");
            if (last && !why.isEmpty()) return getString(R.string.note_out, why);
            return getString(R.string.note_no_link);
        } catch (IOException | JSONException e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    // THE PHONE'S BATTERY as the bot wants it told (bot.ts phoneReport): the level in percent, whether a charger is in, and
    // whether Android lets this app run in the background unrestricted (exempt from battery optimisation). Both are read, no
    // permission is needed and nothing is asked of the player. null: the phone does not say.
    private String battery() {
        try {
            PowerManager pm = getSystemService(PowerManager.class);
            boolean free = pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
            Intent b = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            // (a device with no battery, a TV box or an emulator, fills a level in all the same: 0, not charging. It was not read off
            // a battery, and the bot must not take it for a low one: the bot is told that there is none, and no level)
            if (b == null || !b.getBooleanExtra(BatteryManager.EXTRA_PRESENT, false)) return "{\"present\":false,\"unrestricted\":" + free + "}";
            int level = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = b.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
            // (a battery whose level Android does not say: there is one, and no level is sent)
            if (level < 0 || scale <= 0 || level > scale) return "{\"present\":true,\"unrestricted\":" + free + "}";
            boolean charging = b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
            return "{\"present\":true,\"battery\":" + (level * 100 / scale) + ",\"charging\":" + charging + ",\"unrestricted\":" + free + "}";
        } catch (RuntimeException e) {
            return null;
        }
    }

    // What the service tells the bot: POST api/phone under the key, to the bot itself only (check), as "Stop" does with !quit.
    private static boolean report(String json) {
        String key = pageKey;
        if (key == null || check(key) != OURS) return false;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(PAGE + KEY_PATH + key + "/api/phone").openConnection();
            c.setConnectTimeout(1000);
            c.setReadTimeout(3000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream o = c.getOutputStream()) {
                o.write(json.getBytes(StandardCharsets.UTF_8));
            }
            return c.getResponseCode() == 200;
        } catch (IOException e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    // THE PHONE WENT TO ANOTHER NETWORK (Wi-Fi to mobile data and back, a new address on the same one): Android says so to this
    // callback (ACCESS_NETWORK_STATE, a permission no one is asked for), and the bot is told at once. Its connection to the game
    // server belongs to the old address; told, it connects again in about a second.
    private void watchNetwork() {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        if (cm == null) return;
        ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network n) {
                changed(n, null);
            }

            @Override
            public void onLinkPropertiesChanged(Network n, LinkProperties lp) {
                changed(n, ipv4(lp));
            }
        };
        try {
            cm.registerDefaultNetworkCallback(cb);
            netCb = cb;
        } catch (RuntimeException e) {
            // (a phone that refuses: the bot finds a dead connection by itself, later)
        }
    }

    // The network's IPv4 addresses, sorted and joined. The bot plays through an IPv4 socket (udp4), so only a change of these can
    // break its connection; a phone's IPv6 addresses come and go by themselves (the temporary ones, the globals a moment after
    // Wi-Fi is joined), and told of those the bot would connect again for nothing and lose the run under way.
    private static String ipv4(LinkProperties lp) {
        ArrayList<String> all = new ArrayList<String>();
        for (LinkAddress la : lp.getLinkAddresses()) {
            if (la.getAddress() instanceof Inet4Address) all.add(la.getAddress().getHostAddress());
        }
        Collections.sort(all);
        StringBuilder joined = new StringBuilder();
        for (String a : all) joined.append(a).append(' ');
        return joined.toString();
    }

    // Another network than the last one told, or other addresses on the same one: the bot is told. The first network after the
    // service's start is only remembered, and so are a network's addresses the first time they are told.
    private void changed(Network n, String addrs) {
        boolean tell;
        synchronized (netLock) {
            boolean other = net != null && !net.equals(n);
            tell = other || (addrs != null && netAddrs != null && !netAddrs.equals(addrs));
            if (other || addrs != null) netAddrs = addrs;
            net = n;
        }
        if (!tell) return;
        new Thread(new Runnable() {
            @Override
            public void run() {
                report("{\"net\":true}");
            }
        }, "ddnet-ai net").start();
    }

    // The quick settings tile shows what is true now (BotTile).
    private void tile() {
        try {
            TileService.requestListeningState(this, new ComponentName(this, BotTile.class));
        } catch (RuntimeException e) {
            // (no tile added, or a phone without tiles)
        }
    }

    // How many times Android has ended the app in the background since the player last saw the hint about it.
    static int killsNew(Context c) {
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return p.getInt(KILLS, 0) - p.getInt(KILLS_SEEN, 0);
    }

    static void killsSeen(Context c) {
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        p.edit().putInt(KILLS_SEEN, p.getInt(KILLS, 0)).apply();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            stoppedByUser = true;
            playing = false;
            tile();
            synchronized (this) {
                stopping = true;
                startAgain = false;
                if (runner == null) {
                    stopSelf();
                    return START_NOT_STICKY;
                }
            }
            stopForeground(STOP_FOREGROUND_REMOVE);
            final Process p = proc;
            // (no lambdas in these two classes: javac against android.jar has no LambdaMetafactory to compile them with)
            new Thread(new Runnable() {
                @Override
                public void run() {
                    leave(p);
                }
            }, "ddnet-ai stop").start();
            return START_NOT_STICKY;
        }
        boolean shown = foreground();
        if (intent == null || !shown) {
            // ANDROID REFUSED THE FOREGROUND (foreground()): the service was started while the app may not start one (Android 12
            // and newer refuse it from the background). It is counted like an end in the background, so the next opening of the
            // app says what to change; the app's next start from the front has no such limit. (Counted once per end: a refused
            // start after an end in the background is that same end.)
            SharedPreferences p = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            p.edit().putInt(KILLS, p.getInt(KILLS, 0) + 1).apply();
            if (shown) write(new File(getFilesDir(), "bot.log"), "\n== " + new java.util.Date() + ": Android ended the app in the background; the bot is started again\n");
        }
        if (!shown) {
            // No foreground, no bot: a bot in a service Android may end at any moment would only lose its run. The app's next
            // opening starts it (MainActivity), and says why it stopped.
            synchronized (this) {
                if (runner == null) {
                    ended = true;
                    endCode = 0;
                    stopSelf();
                }
            }
            return START_NOT_STICKY;
        }
        // (a service refused at its creation and let in now has its wake lock and its watch from here)
        arm();
        synchronized (this) {
            if (runner != null) {
                if (stopping) startAgain = true;
                playing = true;
                tile();
                return START_STICKY;
            }
            stopping = false;
            ended = false;
            // (a new start says nothing of the last one's end: the line it always had, until the bot's first status)
            if (!said.isEmpty()) {
                said = "";
                foreground();
            }
            runner = new Thread(new Runnable() {
                @Override
                public void run() {
                    runBot();
                }
            }, "ddnet-ai bot");
            runner.start();
            final int gen = ++watchGen;
            Thread watcher = new Thread(new Runnable() {
                @Override
                public void run() {
                    watch(gen);
                }
            }, "ddnet-ai watch");
            watcher.setDaemon(true);
            watcher.start();
            playing = true;
        }
        tile();
        return START_STICKY;
    }

    // "Stop": the bot leaves the server as after !quit on its page (the server sees it go at once and the nick is free for the
    // next start; killed, the server holds its place for about 100 s and the next start plays as "(1)<nick>"). !quit goes only
    // to the bot itself, proved (check): to anything else on the port the key is not sent. A bot that cannot be asked so (no
    // page: still starting, or another app holds the port) gets SIGTERM at once (Process.destroy), which this app's bot takes
    // as Ctrl+C and leaves as cleanly (start.mjs). Still there after 8 s: SIGTERM after !quit, then SIGKILL.
    private void leave(Process p) {
        if (p == null) return;
        boolean asked = false;
        try {
            String key = pageKey;
            if (key == null || check(key) != OURS) throw new IOException("not the bot's page");
            HttpURLConnection c = (HttpURLConnection) new URL(PAGE + KEY_PATH + key + "/cmd").openConnection();
            c.setConnectTimeout(1000);
            c.setReadTimeout(3000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream o = c.getOutputStream()) {
                o.write("{\"line\":\"!quit\"}".getBytes(StandardCharsets.UTF_8));
            }
            c.getResponseCode();
            c.disconnect();
            asked = true;
        } catch (IOException ignored) {
            // no page of the bot's (still starting, gone, or another app on the port): the signal below
        }
        try {
            if (!asked) p.destroy();
            if (p.waitFor(8, TimeUnit.SECONDS)) return;
            if (asked) {
                p.destroy();
                if (p.waitFor(3, TimeUnit.SECONDS)) return;
            }
            p.destroyForcibly();
        } catch (InterruptedException e) {
            p.destroyForcibly();
        }
    }

    private void runBot() {
        File dir = new File(getFilesDir(), "ddnet-ai");
        File log = new File(getFilesDir(), "bot.log");
        try {
            prepare(dir);
        } catch (IOException e) {
            write(log, "the bot's files could not be unpacked: " + e + "\n");
            synchronized (this) {
                runner = null;
                startAgain = false;
                endCode = -1;
                ended = true;
            }
            stopSelf();
            return;
        }
        String node = getApplicationInfo().nativeLibraryDir + "/libnode.so";
        for (;;) {
            play(node, dir, log);
            synchronized (this) {
                if (startAgain) {
                    startAgain = false;
                    stopping = false;
                    continue;
                }
                runner = null;
                ended = !stoppedByUser;
                playing = false;
            }
            break;
        }
        tile();
        stopSelf();
    }

    // The bot, again while it ends with 75, and again after a fall (AGAIN_MS), until it ends with 0 or "Stop".
    private void play(String node, File dir, File log) {
        int falls = 0;
        while (!stopping) {
            int code;
            long began = System.currentTimeMillis();
            try {
                if (log.length() > LOG_MAX) log.renameTo(new File(log.getPath() + ".1"));
                write(log, "\n== " + new java.util.Date() + "\n");
                ProcessBuilder pb = new ProcessBuilder(node, "start.mjs", "--no-open", "--no-console");
                pb.directory(dir);
                pb.redirectErrorStream(true);
                pb.redirectOutput(ProcessBuilder.Redirect.appendTo(log));
                Map<String, String> env = pb.environment();
                env.put("HOME", getFilesDir().getAbsolutePath());
                env.put("TMPDIR", getCacheDir().getAbsolutePath());
                env.put("LD_LIBRARY_PATH", getApplicationInfo().nativeLibraryDir);
                // (the bot's updates unpack with tar: Android's own, in /system/bin)
                env.put("PATH", "/system/bin");
                // HTTPS with the root certificates built into Node. Termux's node looks for them in Termux's own folder
                // (usr/etc/tls), which an app does not have: every https request (DDNet's server list for "auto", the updates)
                // failed with UNABLE_TO_GET_ISSUER_CERT_LOCALLY. start.mjs passes it on to the bot it restarts.
                env.put("NODE_OPTIONS", "--use-bundled-ca");
                // This service starts the bot again when it ends with 75 (src/bot/restart.ts restartHeld): !restart, an update and
                // the automatic server switch end the process and come back as a new one.
                env.put("DDNET_AI_LAUNCHER", "android");
                String key = newKey();
                env.put(KEY_ENV, key);
                pageKey = key;
                // The bot's language: the one Android picked for the app's own texts (res/values*/strings.xml "lang": the
                // phone's languages in their order, or the language chosen for this app in the phone's settings), so the page
                // and the app speak the same one. The bot's own setting (!lang) wins afterwards, src/i18n.ts.
                env.put("LANG", "ru".equals(getString(R.string.lang)) ? "ru_RU.UTF-8" : "en_US.UTF-8");
                proc = pb.start();
                // No one types here: the input closed at once, so that start.mjs takes the default of each question it would
                // ask (a first start has no settings.json: the server "auto", the nick AI-Tee; the page changes them later).
                // Left open, a pipe nobody writes to, it waited on the first question for good and the page never came.
                try {
                    proc.getOutputStream().close();
                } catch (IOException ignored) {
                    // already closed
                }
                // ("Stop" while it was being started: leave() had no process to end yet)
                if (stopping) leave(proc);
                code = proc.waitFor();
            } catch (IOException | InterruptedException e) {
                pageKey = null;
                write(log, "the bot could not start: " + e + "\n");
                endCode = -1;
                break;
            }
            proc = null;
            // (the key dies with its process: the page is asked with the next start's own)
            pageKey = null;
            if (code == RESTART_EXIT) {
                falls = 0;
                continue;
            }
            endCode = code;
            if (code == 0 || stopping) break;
            if (System.currentTimeMillis() - began > CALM_MS) falls = 0;
            if (falls >= AGAIN_MS.length) {
                write(log, "the bot ended with code " + code + " again: it is not started any more\n");
                break;
            }
            long wait = AGAIN_MS[falls++];
            write(log, "the bot ended with code " + code + ": it starts again in " + wait / 1000 + " s\n");
            say(getString(R.string.note_again));
            if (!rest(wait)) break;
        }
    }

    // A wait that "Stop" cuts short: false when it did.
    private boolean rest(long ms) {
        try {
            for (long left = ms; left > 0 && !stopping; left -= 200) Thread.sleep(200);
        } catch (InterruptedException e) {
            return false;
        }
        return !stopping;
    }

    // The bot's files from the APK, when there are none yet or the APK is not the one they came from. Over what is there: the
    // player's own files are not in the APK, so they stay.
    private void prepare(File dir) throws IOException {
        String stamp;
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            stamp = pi.versionCode + " " + pi.lastUpdateTime;
        } catch (Exception e) {
            stamp = "?";
        }
        File mark = new File(dir, ".apk-unpacked");
        if (new File(dir, "start.mjs").isFile() && mark.isFile() && stamp.equals(new String(Files.readAllBytes(mark.toPath()), StandardCharsets.UTF_8))) return;
        byte[] buf = new byte[1 << 16];
        unpacking = true;
        try (ZipFile apk = new ZipFile(getApplicationInfo().sourceDir)) {
            Enumeration<? extends ZipEntry> all = apk.entries();
            String root = dir.getCanonicalPath() + File.separator;
            while (all.hasMoreElements()) {
                ZipEntry e = all.nextElement();
                if (!e.getName().startsWith(ASSETS) || e.isDirectory()) continue;
                File out = new File(dir, e.getName().substring(ASSETS.length()));
                // (nothing outside the folder, whatever a name says)
                if (!out.getCanonicalPath().startsWith(root)) continue;
                out.getParentFile().mkdirs();
                try (InputStream in = apk.getInputStream(e); OutputStream o = new FileOutputStream(out)) {
                    for (int n; (n = in.read(buf)) > 0; ) o.write(buf, 0, n);
                }
            }
        } finally {
            unpacking = false;
        }
        try (OutputStream o = new FileOutputStream(mark)) {
            o.write(stamp.getBytes(StandardCharsets.UTF_8));
        }
    }

    private static String newKey() {
        byte[] b = new byte[32];
        RANDOM.nextBytes(b);
        return hex(b);
    }

    static String hex(byte[] b) {
        StringBuilder out = new StringBuilder(b.length * 2);
        for (byte x : b) out.append(String.format(Locale.ROOT, "%02x", x & 0xff));
        return out.toString();
    }

    // Is the listener on the page's port the bot with this key? A fresh nonce to PAGE + "proof/<nonce>", and the answer must be
    // HMAC-SHA256 under the key of the label, the port and the nonce, one per line, as hex (src/bot/pageKey.ts pageProof),
    // compared in constant time. The key itself is not sent. The port in it: a bot on another port cannot be asked in its stead.
    static int check(String key) {
        if (key == null) return NONE;
        byte[] n = new byte[32];
        RANDOM.nextBytes(n);
        String nonce = hex(n);
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(PAGE + PROOF_PATH + nonce).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(1000);
            c.setReadTimeout(2000);
            if (c.getResponseCode() != 200) return OTHER;
            byte[] got = new byte[64];
            int len = 0;
            try (InputStream in = c.getInputStream()) {
                int r;
                while (len < got.length && (r = in.read(got, len, got.length - len)) > 0) len += r;
                if (len != got.length || in.read() != -1) return OTHER;
            }
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] want = hex(mac.doFinal((PROOF_LABEL + "\n" + PORT + "\n" + nonce).getBytes(StandardCharsets.UTF_8))).getBytes(StandardCharsets.UTF_8);
            return MessageDigest.isEqual(got, want) ? OURS : OTHER;
        } catch (IOException | GeneralSecurityException e) {
            // nothing on the port, or no whole answer: nothing is opened
            return NONE;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static void write(File f, String text) {
        try (OutputStream o = new FileOutputStream(f, true)) {
            o.write(text.getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) {
            // nowhere else to say it
        }
    }

    @Override
    public void onDestroy() {
        stopping = true;
        playing = false;
        Process p = proc;
        if (p != null) p.destroy();
        hold(false);
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        if (cm != null && netCb != null) {
            try {
                cm.unregisterNetworkCallback(netCb);
            } catch (RuntimeException e) {
                // not registered any more
            }
        }
        tile();
        super.onDestroy();
    }
}
