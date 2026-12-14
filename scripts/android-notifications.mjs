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
      '            if (bridge != null) bridge.emitEvent("ai:permission", Boolean.toString(granted));\n' +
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
    '        if (id != null) bridge.emitEvent("ai:open", org.json.JSONObject.quote(id));\n    }\n\n' + anchor);
  await writeFile(file, text);
  await copyFile('resources/android/NoHopAlerts.java', path.join(java, 'NoHopAlerts.java'));
}
