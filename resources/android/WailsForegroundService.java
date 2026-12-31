package com.wails.app;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.webkit.JavascriptInterface;
import java.lang.ref.WeakReference;

/** Keeps the app's existing Go SSH connections alive. No credentials or host names cross this bridge. */
public final class WailsForegroundService extends Service {
    public static final String ACTION_START = "com.nohop.codex.SSH_START";
    private static final String ACTION_STOP = "com.nohop.codex.SSH_STOP";
    private static final String CHANNEL = "ssh-keepalive";
    private static final int NOTICE = 0x57a1;
    private static WeakReference<Controller> owner = new WeakReference<>(null);

    // All state transitions run on the main thread, including notification actions.
    public static final class Controller {
        public static final int REQUEST = 62043;
        private final Activity activity;
        private final WailsBridge bridge;
        private final SharedPreferences settings;
        private boolean resumed, connected, starting, running, requesting;

        public Controller(Activity activity, WailsBridge bridge) {
            this.activity = activity;
            this.bridge = bridge;
            settings = activity.getSharedPreferences("ssh", MODE_PRIVATE);
            owner = new WeakReference<>(this);
        }

        private boolean enabled() { return settings.getBoolean("keepAlive", false); }
        private boolean wanted() { return enabled() && connected && owner.get() == this; }
        private void publish(String state) {
            bridge.emitEvent("ssh:keepalive", "{\"enabled\":" + enabled() + ",\"state\":\"" + state + "\"}");
        }
        private boolean allowed() {
            NotificationManager manager = activity.getSystemService(NotificationManager.class);
            if (manager == null || !manager.areNotificationsEnabled()) return false;
            NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
            return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
        }

        @JavascriptInterface
        public void setConnected(boolean online) {
            activity.runOnUiThread(() -> {
                if (owner.get() != this) return;
                connected = online;
                reconcile();
            });
        }

        @JavascriptInterface
        public void setEnabled(boolean enable) {
            activity.runOnUiThread(() -> {
                if (owner.get() != this || requesting) return;
                if (enable && Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(
                        "android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
                    if (!resumed) { publish("permission"); return; }
                    requesting = true;
                    activity.requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQUEST);
                    return;
                }
                save(enable);
            });
        }

        public void permission(boolean granted) {
            if (!requesting) return;
            requesting = false;
            if (granted) save(true);
            else publish("permission");
        }
        private void save(boolean enable) {
            settings.edit().putBoolean("keepAlive", enable).apply();
            reconcile();
        }
        public void resume() { resumed = true; reconcile(); }
        public void pause() { resumed = false; }
        public void destroy() {
            if (owner.get() != this) return;
            owner.clear();
            activity.stopService(new Intent(activity, WailsForegroundService.class));
        }
        private void reconcile() {
            Intent service = new Intent(activity, WailsForegroundService.class);
            if (!wanted() || !allowed()) {
                if (running || starting) activity.stopService(service);
                running = starting = false;
                publish(!enabled() ? "off" : !connected ? "idle" : "permission");
                return;
            }
            if (running) { publish("running"); return; }
            // Android 12+ restricts starting a new service while in the background.
            if (!resumed || starting) { publish("pending"); return; }
            try {
                starting = true;
                activity.startForegroundService(service.setAction(ACTION_START));
            } catch (RuntimeException denied) {
                starting = false;
                publish("failed");
            }
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        Controller controller = owner.get();
        if (controller != null) controller.starting = false;
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            if (controller != null) controller.save(false);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (controller == null || !controller.wanted() || intent == null || !ACTION_START.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "SSH 后台保活", NotificationManager.IMPORTANCE_LOW));
            PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_IMMUTABLE);
            PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, WailsForegroundService.class)
                .setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE);
            Notification notice = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_popup_sync).setContentTitle("SSH 后台保活中")
                .setContentText("点按返回 Nohop Codex").setOngoing(true).setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, "停止保活", stop).build()).build();
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTICE, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(NOTICE, notice);
            controller.running = true;
            controller.publish("running");
        } catch (RuntimeException denied) {
            controller.publish("failed");
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        Controller controller = owner.get();
        if (controller != null && controller.running) {
            controller.running = false;
            if (controller.wanted()) controller.publish("failed");
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
