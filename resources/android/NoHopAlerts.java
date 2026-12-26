package com.wails.app;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.JavascriptInterface;

/** An opt-in local notification channel. No service runs after the app disconnects. */
public final class NoHopAlerts {
    public static final int REQUEST = 62042;
    public static final String OPEN = "com.nohop.codex.OPEN_TERMINAL";
    private static final String PERMISSION = "android.permission.POST_NOTIFICATIONS";
    private static final String CHANNEL = "ai-session-events";
    private final Activity activity;
    private final NotificationManager manager;

    public NoHopAlerts(Activity activity) {
        this.activity = activity;
        manager = activity.getSystemService(NotificationManager.class);
    }

    @JavascriptInterface
    public boolean powerSaving() {
        android.os.PowerManager power = activity.getSystemService(android.os.PowerManager.class);
        return power != null && power.isPowerSaveMode();
    }

    @JavascriptInterface
    public void feedback(String action) {
        int effect = "confirm".equals(action) ? android.view.HapticFeedbackConstants.LONG_PRESS
            : "select".equals(action) ? android.view.HapticFeedbackConstants.VIRTUAL_KEY
            : android.view.HapticFeedbackConstants.KEYBOARD_TAP;
        activity.runOnUiThread(() -> activity.getWindow().getDecorView().performHapticFeedback(effect));
    }

    @JavascriptInterface
    public void keyFeedback() {
        activity.runOnUiThread(() -> activity.getWindow().getDecorView()
            .performHapticFeedback(android.view.HapticFeedbackConstants.KEYBOARD_TAP));
    }

    @JavascriptInterface
    public boolean enabled() {
        if (manager == null || !manager.areNotificationsEnabled()) return false;
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    @JavascriptInterface
    public boolean request() {
        if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(PERMISSION) != PackageManager.PERMISSION_GRANTED) {
            activity.runOnUiThread(() -> activity.requestPermissions(new String[]{PERMISSION}, REQUEST));
            return true;
        }
        return false;
    }

    @JavascriptInterface
    public boolean show(String id, String title, String text) {
        if (id == null || id.isEmpty() || !enabled()) return false;
        try {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "AI 会话提醒", NotificationManager.IMPORTANCE_DEFAULT));
            Intent open = new Intent(activity, activity.getClass()).setAction(OPEN)
                .putExtra("terminal", id).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent pending = PendingIntent.getActivity(activity, id.hashCode(), open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification notice = new Notification.Builder(activity, CHANNEL)
                .setContentTitle(title).setContentText(text)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentIntent(pending).setAutoCancel(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE).build();
            manager.notify(id, 1, notice);
            return true;
        } catch (RuntimeException ex) {
            return false;
        }
    }
}
