package com.wails.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia;
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia;
import androidx.core.content.FileProvider;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** The UI receives only previews and opaque IDs. Originals never go through JS. */
public final class NoHopCamera {
    private static final int CAMERA = 62043, ALBUM = 62044, MAX_PHOTOS = 10;
    private static final int GRANTS = Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION;
    private final Activity activity;
    private final WailsBridge bridge;
    private final File captures, photos;
    private final PickMultipleVisualMedia picker = new PickMultipleVisualMedia(MAX_PHOTOS);
    // Only the UI thread changes current/waiting. A worker owns a fixed set of photos.
    private Selection current;
    private int waiting;
    private boolean destroyed;

    private final class Shot {
        final String id;
        final File raw, photo;
        final Uri source;

        Shot(String id, Uri source) {
            this.id = id;
            this.source = source;
            raw = new File(captures, id + ".jpg");
            photo = new File(photos, id + ".jpg");
        }
    }

    private static final class Selection {
        final String id;
        final List<Shot> shots = new ArrayList<>();
        Uri grant;
        volatile boolean cancelled;

        Selection(String id) { this.id = id; }

        void delete() {
            cancelled = true;
            for (Shot shot : shots) {
                shot.raw.delete();
                shot.photo.delete();
            }
        }
    }

    public NoHopCamera(Activity activity, WailsBridge bridge) {
        this.activity = activity;
        this.bridge = bridge;
        captures = new File(activity.getCacheDir(), "captures/nohop");
        photos = new File(activity.getFilesDir(), "camera-photos");
        // Process death invalidates the old terminal binding.
        for (File dir : new File[]{captures, photos}) {
            File[] files = dir.listFiles();
            if (files != null) for (File f : files) if (f.getName().endsWith(".jpg")) f.delete();
        }
    }

    @JavascriptInterface
    public void capture(String id) { start(id, CAMERA); }

    @JavascriptInterface
    public void album(String id) { start(id, ALBUM); }

    private void start(String id, int code) {
        if (id == null || !id.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")) return;
        activity.runOnUiThread(() -> {
            if (destroyed) return;
            if (current != null || waiting != 0) {
                respond(id, "正在选择图片，请稍后重试", null);
                return;
            }
            Selection selection = new Selection(id);
            current = selection;
            try {
                if ((!captures.isDirectory() && !captures.mkdirs()) ||
                        (!photos.isDirectory() && !photos.mkdirs())) throw new IOException();
                Intent intent;
                if (code == ALBUM) {
                    // AndroidX falls back to ACTION_OPEN_DOCUMENT on older devices.
                    intent = picker.createIntent(activity, new PickVisualMediaRequest.Builder()
                            .setMediaType(PickVisualMedia.ImageOnly.INSTANCE).build());
                } else {
                    Shot shot = new Shot(id, null);
                    selection.shots.add(shot);
                    if (!shot.raw.createNewFile()) throw new IOException();
                    selection.grant = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", shot.raw);
                    intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    intent.putExtra(MediaStore.EXTRA_OUTPUT, selection.grant);
                    intent.setClipData(ClipData.newRawUri("photo", selection.grant));
                    intent.addFlags(GRANTS);
                }
                activity.startActivityForResult(intent, code);
                waiting = code;
            } catch (ActivityNotFoundException e) {
                fail(selection, code == CAMERA ? "未找到可用的相机应用" : "未找到可用的相册或文件选择器");
            } catch (Exception e) {
                fail(selection, "无法打开相机或相册，请检查系统设置和可用存储空间");
            }
        });
    }

    public boolean onActivityResult(int code, int result, Intent data) {
        if (code != CAMERA && code != ALBUM) return false;
        if (waiting != code) return true;
        waiting = 0;
        Selection selection = current;
        if (selection == null) return true;
        revoke(selection);
        if (result != Activity.RESULT_OK) {
            fail(selection, "");
            return true;
        }
        if (code == ALBUM) {
            try {
                List<Uri> uris = picker.parseResult(result, data);
                if (uris.isEmpty()) throw new IOException();
                if (uris.size() > MAX_PHOTOS) {
                    fail(selection, "一次最多选择 " + MAX_PHOTOS + " 张图片");
                    return true;
                }
                for (Uri uri : uris) {
                    if (!"content".equals(uri.getScheme()) || uri.getAuthority() == null ||
                            uri.getAuthority().endsWith(activity.getPackageName() + ".fileprovider")) throw new IOException();
                    selection.shots.add(new Shot(UUID.randomUUID().toString(), uri));
                }
            } catch (Exception e) {
                fail(selection, "无法读取所选图片，请重新选择");
                return true;
            }
        } else if (selection.shots.get(0).raw.length() == 0) {
            // Never substitute a camera-supplied URI or a low-resolution thumbnail.
            fail(selection, "系统相机没有保存照片，请重拍或换用其他相机");
            return true;
        }
        new Thread(() -> process(selection), "nohop-photo").start();
        return true;
    }

    private void process(Selection selection) {
        try {
            JSONArray previews = new JSONArray();
            for (Shot shot : selection.shots) {
                if (selection.cancelled) return;
                try {
                    if (shot.source != null) {
                        try (InputStream in = activity.getContentResolver().openInputStream(shot.source);
                             FileOutputStream out = new FileOutputStream(shot.raw)) {
                            if (in == null) throw new IOException();
                            byte[] block = new byte[65536];
                            int n;
                            while ((n = in.read(block)) > 0) {
                                if (selection.cancelled) return;
                                out.write(block, 0, n);
                            }
                        }
                    }
                    if (selection.cancelled) return;
                    if (shot.raw.length() == 0) throw new IOException();
                    previews.put(prepare(shot, selection.shots.size() > 1 ? 256 : 768));
                } finally {
                    shot.raw.delete();
                }
            }
            activity.runOnUiThread(() -> {
                if (current == selection) respond(selection.id, "", previews);
                else selection.delete();
            });
        } catch (Exception | OutOfMemoryError e) {
            activity.runOnUiThread(() -> fail(selection, "图片处理失败，请检查存储空间和图片格式后重试"));
        } finally {
            if (selection.cancelled) selection.delete();
        }
    }

    private static JSONObject prepare(Shot shot, int previewEdge) throws Exception {
        String path = shot.raw.getAbsolutePath();
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(path, options);
        int w = options.outWidth, h = options.outHeight;
        if (w <= 0 || h <= 0 || w > 65536 || h > 65536) throw new IOException();
        options.inJustDecodeBounds = false;
        options.inSampleSize = 1;
        while (Math.max(w, h) / options.inSampleSize > 3072 ||
                (long) (w / options.inSampleSize) * (h / options.inSampleSize) > 6_000_000) {
            options.inSampleSize *= 2;
        }
        int orientation = ExifInterface.ORIENTATION_NORMAL;
        try {
            orientation = new ExifInterface(path).getAttributeInt(ExifInterface.TAG_ORIENTATION, orientation);
        } catch (IOException ignored) { /* e.g. a PNG on older Android */ }
        Bitmap decoded = BitmapFactory.decodeFile(path, options);
        if (decoded == null) throw new IOException();
        Bitmap photo = decoded, thumb = null;
        try {
            Matrix transform = new Matrix();
            switch (orientation) {
                case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: transform.setScale(-1, 1); break;
                case ExifInterface.ORIENTATION_ROTATE_180: transform.setRotate(180); break;
                case ExifInterface.ORIENTATION_FLIP_VERTICAL: transform.setScale(1, -1); break;
                case ExifInterface.ORIENTATION_TRANSPOSE: transform.setRotate(90); transform.postScale(-1, 1); break;
                case ExifInterface.ORIENTATION_ROTATE_90: transform.setRotate(90); break;
                case ExifInterface.ORIENTATION_TRANSVERSE: transform.setRotate(270); transform.postScale(-1, 1); break;
                case ExifInterface.ORIENTATION_ROTATE_270: transform.setRotate(270); break;
            }
            if (!transform.isIdentity()) {
                photo = Bitmap.createBitmap(decoded, 0, 0, decoded.getWidth(), decoded.getHeight(), transform, true);
                if (photo != decoded) decoded.recycle();
            }
            // Encode pixels only: do not copy the camera's EXIF/GPS metadata.
            try (FileOutputStream out = new FileOutputStream(shot.photo)) {
                if (!photo.compress(Bitmap.CompressFormat.JPEG, 90, out)) throw new IOException();
            }
            w = photo.getWidth();
            h = photo.getHeight();
            double scale = Math.min(1.0, (double) previewEdge / Math.max(w, h));
            thumb = Bitmap.createScaledBitmap(photo, Math.max(1, (int) (w * scale)), Math.max(1, (int) (h * scale)), true);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (!thumb.compress(Bitmap.CompressFormat.JPEG, 78, bytes)) throw new IOException();
            return new JSONObject().put("id", shot.id).put("width", w).put("height", h).put("size", shot.photo.length())
                    .put("preview", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
        } finally {
            if (thumb != null && thumb != photo) thumb.recycle();
            photo.recycle();
        }
    }

    private void respond(String id, String error, JSONArray photos) {
        if (destroyed) return;
        try {
            JSONObject payload = new JSONObject().put("id", id).put("error", error).put("photos", photos);
            bridge.emitEvent("nohop:photo", payload.toString());
        } catch (org.json.JSONException ignored) { }
    }

    private void revoke(Selection selection) {
        if (selection.grant == null) return;
        try { activity.revokeUriPermission(selection.grant, GRANTS); } catch (SecurityException ignored) { }
        selection.grant = null;
    }

    private void fail(Selection selection, String error) {
        revoke(selection);
        selection.delete();
        if (current == selection) {
            current = null;
            respond(selection.id, error, null);
        }
    }

    @JavascriptInterface
    public void discard(String id) {
        activity.runOnUiThread(() -> {
            if (current != null && current.id.equals(id)) {
                revoke(current);
                current.delete();
                current = null;
            }
        });
    }

    public void destroy() {
        destroyed = true;
        if (current != null) discard(current.id);
    }
}
