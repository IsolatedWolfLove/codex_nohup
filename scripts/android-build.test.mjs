import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { installAndroidIcons } from './android-icons.mjs';
import { validateAndroidSigning } from './android-signing.mjs';
import { configureAndroidBuild } from './android-project.mjs';

test('Android package identity and versions survive Wails Gradle template syntax changes', () => {
  for (const assignment of ['', '= ']) {
    const template = `applicationId ${assignment}"com.wails.app"
minSdk ${assignment}21
versionCode ${assignment}1
versionName ${assignment}"1.0"
abiFilters 'arm64-v8a', 'x86_64'`;
    const result = configureAndroidBuild(template, '2.8.2', 42);
    assert.match(result, /applicationId = "com.nohop.codex"/);
    assert.match(result, /minSdk = 26/);
    assert.match(result, /versionCode = 42/);
    assert.match(result, /versionName = "2.8.2"/);
    assert.doesNotMatch(result, /x86_64|com.wails.app/);
  }
  assert.throws(() => configureAndroidBuild('unknown template', '2.8.2'), /template changed/);
});

test('Android icons replace template branding in every density and adaptive launcher', async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), 'nohop-icons-'));
  try {
    const res = path.join(project, 'app/src/main/res');
    const densities = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];
    await mkdir(path.join(res, 'values'), { recursive: true });
    for (const density of densities) {
      const dir = path.join(res, `mipmap-${density}`);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'ic_launcher.png'), 'framework icon');
      await writeFile(path.join(dir, 'ic_launcher_round.png'), 'framework icon');
    }
    await installAndroidIcons(project);
    const expected = await readFile('resources/appicon-256.png');
    for (const density of densities) {
      for (const name of ['ic_launcher', 'ic_launcher_round']) {
        assert.deepEqual(await readFile(path.join(res, `mipmap-${density}/${name}.png`)), expected);
      }
    }
    for (const name of ['ic_launcher', 'ic_launcher_round']) {
      assert.match(await readFile(path.join(res, `mipmap-anydpi-v26/${name}.xml`), 'utf8'), /@drawable\/nohop_icon_foreground/);
    }
    assert.deepEqual(await readFile(path.join(res, 'drawable-nodpi/nohop_icon.png')), expected);
  } finally { await rm(project, { recursive: true, force: true }); }
});

test('release packaging never silently falls back to an ephemeral debug certificate', () => {
  assert.throws(() => validateAndroidSigning({}), /固定签名/);
  assert.throws(() => validateAndroidSigning({ ANDROID_KEYSTORE_FILE: '/key.jks' }), /不完整/);
  const signing = { ANDROID_KEYSTORE_FILE: '/key.jks', ANDROID_KEYSTORE_PASSWORD: 'test', ANDROID_KEY_ALIAS: 'release', ANDROID_KEY_PASSWORD: 'test' };
  assert.doesNotThrow(() => validateAndroidSigning(signing));
  assert.throws(() => validateAndroidSigning({ GITHUB_REF: 'refs/tags/v3.0.0', ANDROID_ALLOW_DEBUG_SIGNING: '1' }), /固定签名/);
  assert.throws(() => validateAndroidSigning({ RELEASE_TAG: 'v3.0.0', ANDROID_ALLOW_DEBUG_SIGNING: '1' }), /固定签名/);
  assert.doesNotThrow(() => validateAndroidSigning({ ANDROID_ALLOW_DEBUG_SIGNING: '1' }));
});

test('Android app registers the opt-in notification bridge and routes taps back to a terminal', async () => {
  const { installAndroidNotifications } = await import('./android-notifications.mjs');
  const project = await mkdtemp(path.join(os.tmpdir(), 'nohop-alerts-'));
  const dir = path.join(project, 'app/src/main/java/com/wails/app');
  try {
    await mkdir(dir, { recursive: true });
    const source = path.join(dir, 'MainActivity.java');
    await writeFile(source, [
      '    @Override',
      '    protected void onCreate(Bundle state) {',
      '        webView.addJavascriptInterface(new WailsJSBridge(bridge, webView), "wails");',
      '    }',
      '    super.onRequestPermissionsResult(requestCode, permissions, grantResults);',
    ].join('\n'));
    await installAndroidNotifications(project);
    const result = await readFile(source, 'utf8');
    assert.match(result, /new NoHopAlerts\(this\)/);
    assert.match(result, /emitEvent\("ai:permission"/);
    assert.match(result, /emitEvent\("ai:open"/);
    const alerts = await readFile(path.join(dir, 'NoHopAlerts.java'), 'utf8');
    assert.match(alerts, /FLAG_IMMUTABLE/);
    assert.match(alerts, /boolean powerSaving\(\)/);
    assert.match(alerts, /void feedback\(String action\)/);
    await assert.rejects(installAndroidNotifications(project), /handler changed/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test('Android camera uses the private FileProvider and coexists with exports and notifications', async () => {
  const { installAndroidCamera } = await import('./android-camera.mjs');
  const { installAndroidDownloads } = await import('./android-downloads.mjs');
  const { installAndroidNotifications } = await import('./android-notifications.mjs');
  const project = await mkdtemp(path.join(os.tmpdir(), 'nohop-camera-host-'));
  const main = path.join(project, 'app/src/main');
  const dir = path.join(main, 'java/com/wails/app');
  try {
    await mkdir(dir, { recursive: true });
    await mkdir(path.join(main, 'res/xml'), { recursive: true });
    const source = path.join(dir, 'MainActivity.java');
    const manifest = path.join(main, 'AndroidManifest.xml');
    const provider = '<provider android:authorities="${applicationId}.fileprovider"><meta-data android:resource="@xml/file_paths"/></provider>';
    await writeFile(path.join(main, 'res/xml/file_paths.xml'), '<paths><cache-path name="captures" path="captures/" /></paths>');
    await writeFile(source, [
      '    @Override',
      '    protected void onCreate(Bundle state) {',
      '        webView.addJavascriptInterface(new WailsJSBridge(bridge, webView), "wails");',
      '    }',
      '        super.onRequestPermissionsResult(requestCode, permissions, grantResults);',
      '        super.onActivityResult(requestCode, resultCode, data);',
      '        super.onDestroy();',
    ].join('\n'));
    await installAndroidDownloads(project);
    await installAndroidNotifications(project);
    await writeFile(manifest, provider + '<uses-permission android:name="android.permission.CAMERA"/>');
    await assert.rejects(installAndroidCamera(project), /permissions changed/);
    await writeFile(manifest, provider);
    await installAndroidCamera(project);
    const result = await readFile(source, 'utf8');
    assert.match(result, /new NoHopCamera\(this, bridge\)/);
    assert.match(result, /addJavascriptInterface\(nohopCamera, "nohopCamera"\)/);
    assert.match(result, /nohopCamera\.onActivityResult\(requestCode, resultCode, data\)/);
    assert.match(result, /nohopDownloads\.onActivityResult/);
    assert.match(result, /nohopCamera\.destroy\(\);\s+super\.onDestroy/);
    assert.match(result, /new NoHopAlerts/);
    assert.equal(await readFile(path.join(dir, 'NoHopCamera.java'), 'utf8'), await readFile('resources/android/NoHopCamera.java', 'utf8'));
    await assert.rejects(installAndroidCamera(project), /already installed/);
  } finally { await rm(project, { recursive: true, force: true }); }
});

test('SSH keep-alive is an opt-in private foreground service with independent notification consent', async () => {
  const { installAndroidKeepAlive, installAndroidNotifications } = await import('./android-notifications.mjs');
  const project = await mkdtemp(path.join(os.tmpdir(), 'nohop-keep-alive-'));
  const main = path.join(project, 'app/src/main');
  const dir = path.join(main, 'java/com/wails/app');
  try {
    await mkdir(dir, { recursive: true });
    const source = path.join(dir, 'MainActivity.java');
    const manifest = path.join(main, 'AndroidManifest.xml');
    await writeFile(source, [
      '    @Override', '    protected void onCreate(Bundle state) {',
      '        webView.addJavascriptInterface(new WailsJSBridge(bridge, webView), "wails");',
      '    }', '        super.onRequestPermissionsResult(requestCode, permissions, grantResults);',
      '        super.onResume();', '        super.onPause();', '        super.onDestroy();',
    ].join('\n'));
    await writeFile(manifest, [
      '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
      '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />',
      '<service android:name=".WailsForegroundService" android:exported="false" android:foregroundServiceType="dataSync" />',
    ].join('\n'));
    await installAndroidNotifications(project);
    await installAndroidKeepAlive(project);
    const result = await readFile(source, 'utf8');
    const xml = await readFile(manifest, 'utf8');
    assert.match(result, /addJavascriptInterface\(keepAlive, "nohopKeepAlive"\)/);
    assert.match(result, /keepAlive\.permission/);
    assert.match(result, /keepAlive\.resume\(\)/);
    assert.match(result, /keepAlive\.pause\(\)/);
    assert.match(result, /keepAlive\.destroy\(\)/);
    assert.match(result, /"ai:permission".*granted.*\+/);
    assert.match(result, /"ai:open".*id.*JSONObject.quote/);
    assert.match(xml, /FOREGROUND_SERVICE_SPECIAL_USE/);
    assert.match(xml, /android:exported="false"/);
    assert.match(xml, /android:stopWithTask="true"/);
    assert.match(xml, /PROPERTY_SPECIAL_USE_FGS_SUBTYPE/);
    assert.doesNotMatch(xml, /DATA_SYNC|dataSync/);
    const service = await readFile(path.join(dir, 'WailsForegroundService.java'), 'utf8');
    assert.match(service, /getBoolean\("keepAlive", false\)/);
    assert.match(service, /START_NOT_STICKY/);
    assert.match(service, /ACTION_STOP/);
    await assert.rejects(installAndroidKeepAlive(project), /template changed/);
  } finally { await rm(project, { recursive: true, force: true }); }
});
