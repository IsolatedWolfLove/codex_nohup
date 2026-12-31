import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function installAndroidNotifications(project) {
  const java = path.join(project, 'app/src/main/java/com/wails/app');
  const file = path.join(java, 'MainActivity.java');
  let text = await readFile(file, 'utf8');
  const additions = [
    ['webView.addJavascriptInterface(new WailsJSBridge(bridge, webView), "wails");',
      '\n        webView.addJavascriptInterface(new NoHopAlerts(this), "nohopAlerts");'],
    ['super.onRequestPermissionsResult(requestCode, permissions, grantResults);',
      '\n        if (requestCode == NoHopAlerts.REQUEST) {\n' +
      '            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;\n' +
      '            if (bridge != null) bridge.emitEvent("ai:permission", "{\\"granted\\":" + granted + "}");\n' +
      '            return;\n        }'],
  ];
  for (const [anchor, addition] of additions) {
    if (text.split(anchor).length !== 2) throw Error('Android notifications host changed: ' + anchor);
    text = text.replace(anchor, anchor + addition);
  }
  const anchor = '    @Override\n    protected void onCreate';
  if (!text.includes(anchor) || text.includes('void onNewIntent(')) throw Error('Android intent handler changed');
  text = text.replace(anchor, '    @Override\n    protected void onNewIntent(Intent intent) {\n' +
    '        super.onNewIntent(intent);\n' +
    '        if (bridge == null || !NoHopAlerts.OPEN.equals(intent.getAction())) return;\n' +
    '        String id = intent.getStringExtra("terminal");\n' +
    '        if (id != null) bridge.emitEvent("ai:open", "{\\"id\\":" + org.json.JSONObject.quote(id) + "}");\n    }\n\n' + anchor);
  await writeFile(file, text);
  await copyFile('resources/android/NoHopAlerts.java', path.join(java, 'NoHopAlerts.java'));
}

// An interactive terminal is a user-controlled, ongoing SSH connection. The
// template dataSync service is intended for finite transfers and is time-limited.
export async function installAndroidKeepAlive(project) {
  const main = path.join(project, 'app/src/main');
  const java = path.join(main, 'java/com/wails/app');
  const manifest = path.join(main, 'AndroidManifest.xml');
  const xml = await readFile(manifest, 'utf8');
  if (!xml.includes('android.permission.FOREGROUND_SERVICE"') || !xml.includes('android.permission.FOREGROUND_SERVICE_DATA_SYNC"') ||
      !/<service\s+android:name="\.WailsForegroundService"\s+android:exported="false"\s+android:foregroundServiceType="dataSync"\s*\/>/.test(xml)) {
    throw Error('Android foreground service template changed');
  }
  const file = path.join(java, 'MainActivity.java');
  let text = await readFile(file, 'utf8');
  const patches = [
    ['    @Override\n    protected void onCreate', '    private WailsForegroundService.Controller keepAlive;\n\n'],
    ['        webView.addJavascriptInterface(new WailsJSBridge(bridge, webView), "wails");',
     '        keepAlive = new WailsForegroundService.Controller(this, bridge);\n        webView.addJavascriptInterface(keepAlive, "nohopKeepAlive");\n'],
    ['        super.onRequestPermissionsResult(requestCode, permissions, grantResults);',
     '        if (requestCode == WailsForegroundService.Controller.REQUEST && keepAlive != null) {\n' +
     '            keepAlive.permission(grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED);\n        }\n'],
    ['        super.onResume();', '        if (keepAlive != null) keepAlive.resume();\n'],
    ['        super.onPause();', '        if (keepAlive != null) keepAlive.pause();\n'],
    ['        super.onDestroy();', '        if (keepAlive != null) keepAlive.destroy();\n'],
  ];
  for (const [anchor, insert] of patches) {
    if (text.split(anchor).length !== 2) throw Error('Android keep-alive host changed: ' + anchor);
    text = text.replace(anchor, insert + anchor);
  }
  await writeFile(manifest, xml.replace('FOREGROUND_SERVICE_DATA_SYNC', 'FOREGROUND_SERVICE_SPECIAL_USE')
    .replace(/android:foregroundServiceType="dataSync"\s*\/>/,
      'android:stopWithTask="true" android:foregroundServiceType="specialUse">\n' +
      '            <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"\n' +
      '                android:value="Maintain user-enabled interactive SSH terminal connections until disconnected or stopped by the user" />\n' +
      '        </service>'));
  await writeFile(file, text);
  await copyFile('resources/android/WailsForegroundService.java', path.join(java, 'WailsForegroundService.java'));
}
