import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Keep Wails' FileProvider and its private captures/ share. The system camera
// receives a grant for a single new file, so the app needs no CAMERA permission.
export async function installAndroidCamera(project) {
  const main = path.join(project, 'app/src/main');
  const java = path.join(main, 'java/com/wails/app');
  const file = path.join(java, 'MainActivity.java');
  const manifest = await readFile(path.join(main, 'AndroidManifest.xml'), 'utf8');
  const paths = await readFile(path.join(main, 'res/xml/file_paths.xml'), 'utf8');
  if (!manifest.includes('android:authorities="${applicationId}.fileprovider"') ||
      !manifest.includes('android:resource="@xml/file_paths"') ||
      manifest.includes('android.permission.CAMERA') ||
      !/<cache-path\b[^>]*\bpath="captures\/"/.test(paths)) {
    throw new Error('Android camera FileProvider or permissions changed');
  }
  let text = await readFile(file, 'utf8');
  const hooks = [
    ['    @Override\n    protected void onCreate', '    private NoHopCamera nohopCamera;\n\n'],
    ['        webView.addJavascriptInterface(new WailsJSBridge(bridge, webView), "wails");',
     '        nohopCamera = new NoHopCamera(this, bridge);\n        webView.addJavascriptInterface(nohopCamera, "nohopCamera");\n'],
    ['        super.onDestroy();', '        if (nohopCamera != null) nohopCamera.destroy();\n'],
  ];
  if (text.includes('NoHopCamera')) throw new Error('Android camera already installed');
  for (const [anchor, addition] of hooks) {
    if (text.split(anchor).length !== 2) throw new Error('Android camera host changed: ' + anchor);
    text = text.replace(anchor, addition + anchor);
  }
  const result = '        super.onActivityResult(requestCode, resultCode, data);';
  if (text.split(result).length !== 2) throw new Error('Android camera result handler changed');
  text = text.replace(result, result + '\n        if (nohopCamera != null && nohopCamera.onActivityResult(requestCode, resultCode, data)) return;');
  await writeFile(file, text);
  await copyFile('resources/android/NoHopCamera.java', path.join(java, 'NoHopCamera.java'));
}
