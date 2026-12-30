import type { DesktopApi } from '../../shared/desktop-api';
import { practicing } from './guide/events';

// Wails injects these bindings before loading the application entry point.
// Keep the public frontend contract independent of generated model classes.
type Backend = {
  AppVersion: DesktopApi['appVersion']; CheckForUpdate: DesktopApi['checkForUpdate']; OpenUpdate: DesktopApi['openUpdate'];
  ConfigureAI: DesktopApi['configureAI']; NotifyTerminal: DesktopApi['notifyTerminal'];
  Connect: DesktopApi['connect']; Disconnect: DesktopApi['disconnect'];
  ListSessions: DesktopApi['listSessions']; ProbeSessions: DesktopApi['listSessions'];
  OpenSession: DesktopApi['openSession'];
  KillSession: DesktopApi['killSession']; WriteTerminal: DesktopApi['writeTerminal'];
  SetTerminalBackground: DesktopApi['setTerminalBackground'];
  ResizeTerminal: DesktopApi['resizeTerminal']; CloseTerminal: DesktopApi['closeTerminal'];
  ReadyTerminalView: DesktopApi['readyTerminalView']; AckTerminal: DesktopApi['ackTerminal'];
  ReadyTerminal: DesktopApi['readyTerminal']; ChoosePrivateKey: DesktopApi['choosePrivateKey'];
  GetTerminalScrollState: DesktopApi['getTerminalScrollState']; ScrollTerminal: DesktopApi['scrollTerminal'];
  TerminalSnapshot: DesktopApi['terminalSnapshot'];
  TerminalDirectory: DesktopApi['terminalDirectory'];
  SampleResources: DesktopApi['sampleResources']; StopResources: DesktopApi['stopResources'];
  ListPortForwards: DesktopApi['listPortForwards']; StartPortForward: DesktopApi['startPortForward'];
  StopPortForward: DesktopApi['stopPortForward'];
  ListFiles: DesktopApi['listFiles']; DownloadFile: DesktopApi['downloadFile'];
  ListFilesTask: DesktopApi['listFilesTask']; ResolveHome: DesktopApi['resolveHome'];
  SetTransferMode: DesktopApi['setTransferMode'];
  FileMetadata: DesktopApi['fileMetadata']; SaveTextFile: DesktopApi['saveTextFile'];
  ListTemporaryFiles: DesktopApi['listTemporaryFiles']; CleanTemporaryFiles: DesktopApi['cleanTemporaryFiles'];
  SelectUploads: DesktopApi['selectUploads']; ResumeUpload: DesktopApi['resumeUpload']; ForgetUpload: DesktopApi['forgetUpload'];
  StageDownload: DesktopApi['stageDownload']; SaveDownload: DesktopApi['saveDownload'];
  DownloadFolder: DesktopApi['downloadFolder']; CancelDownload: DesktopApi['cancelDownload'];
  ForgetDownload: DesktopApi['forgetDownload']; PreviewFile: DesktopApi['previewFile'];
  UploadImage: DesktopApi['uploadImage'];
  UploadImageTask: DesktopApi['uploadImageTask'];
  SelectTerminalFiles: DesktopApi['selectTerminalFiles'];
  UploadTerminalFile: DesktopApi['uploadTerminalFile'];
  ReleaseTerminalFiles: DesktopApi['releaseTerminalFiles'];
  UploadCameraPhoto: DesktopApi['uploadCameraPhoto'];
  UploadFile: DesktopApi['uploadFile']; DeleteFile: DesktopApi['deleteFile'];
  ConfirmKill: DesktopApi['confirmKill'];
  ClipboardGetImage: DesktopApi['clipboardGetImage'];
  ClipboardGetText: DesktopApi['clipboardGetText']; ClipboardSetText: DesktopApi['clipboardSetText'];
  AddSSHHost: DesktopApi['addSSHHost'];
  ParseSSHCommand: DesktopApi['parseSSHCommand'];
  GetSSHConfig: DesktopApi['getSSHConfig']; SaveSSHConfig: DesktopApi['saveSSHConfig'];
  CheckSSHHosts: DesktopApi['checkSSHHosts'];
  ListSSHHosts: DesktopApi['listSSHHosts']; ListSSHKeys: DesktopApi['listSSHKeys'];
  GenerateSSHKey: DesktopApi['generateSSHKey']; ImportSSHKey: DesktopApi['importSSHKey'];
  DeleteSSHKey: DesktopApi['deleteSSHKey']; SubmitCredential: DesktopApi['submitCredential'];
};
declare global {
  interface Window {
    go: { main: { App: Backend } };
    runtime: { nativeCtrlTab?: boolean; EventsOn(name: string, callback: (payload: any) => void): () => void };
  }
}
// Keep the bridge available to the development browser fixtures. Production
// desktop builds use only the read-only example keys from the practice API.
const androidBridge = import.meta.env.MODE === 'android' || import.meta.env.DEV;
const androidOnly = async (): Promise<never> => { throw Error('当前平台不支持此 Android 操作'); };

// A practice document starts with no transport at all. Its entry point
// installs the complete in-memory implementation before mounting React.
export const desktop: DesktopApi = practicing ? Object.create(null) : {
  appVersion: () => window.go.main.App.AppVersion(),
  checkForUpdate: () => window.go.main.App.CheckForUpdate(),
  openUpdate: (tag, name) => window.go.main.App.OpenUpdate(tag, name),
  configureAI: (id, action, tool, session) => window.go.main.App.ConfigureAI(id, action, tool, session),
  notifyTerminal: (id, title, body, sound) => window.go.main.App.NotifyTerminal(id, title, body, sound),
  connect: (input) => window.go.main.App.Connect(input),
  onConnectionProgress: (callback) => window.runtime.EventsOn('connection:progress', callback),
  disconnect: (id) => window.go.main.App.Disconnect(id),
  listSessions: (id, passive) => passive ? window.go.main.App.ProbeSessions(id) : window.go.main.App.ListSessions(id),
  openSession: (input) => window.go.main.App.OpenSession(input),
  killSession: (id, name) => window.go.main.App.KillSession(id, name),
  writeTerminal: (id, data) => window.go.main.App.WriteTerminal(id, data),
  resizeTerminal: (id, cols, rows) => window.go.main.App.ResizeTerminal(id, cols, rows),
  setTerminalBackground: (id, background, revision) => window.go.main.App.SetTerminalBackground(id, background, revision),
  closeTerminal: (id) => window.go.main.App.CloseTerminal(id),
  readyTerminalView: (id, view) => window.go.main.App.ReadyTerminalView(id, view),
  ackTerminal: (id, view, through) => window.go.main.App.AckTerminal(id, view, through),
  readyTerminal: (id) => window.go.main.App.ReadyTerminal(id),
  getTerminalScrollState: (id) => window.go.main.App.GetTerminalScrollState(id),
  terminalSnapshot: (id, joinWrapped) => window.go.main.App.TerminalSnapshot(id, joinWrapped),
  terminalDirectory: id => window.go.main.App.TerminalDirectory(id),
  sampleResources: (id, key) => window.go.main.App.SampleResources(id, key),
  stopResources: (id, key) => window.go.main.App.StopResources(id, key),
  scrollTerminal: (id, value, relative) => window.go.main.App.ScrollTerminal(id, value, relative),
  listPortForwards: (id) => window.go.main.App.ListPortForwards(id),
  startPortForward: (id, input) => window.go.main.App.StartPortForward(id, input),
  stopPortForward: (connectionId, id) => window.go.main.App.StopPortForward(connectionId, id),
  listFiles: (id, path) => window.go.main.App.ListFiles(id, path),
  listFilesTask: (id, path, requestId) => window.go.main.App.ListFilesTask(id, path, requestId),
  resolveHome: id => window.go.main.App.ResolveHome(id),
  setTransferMode: (id, mode) => window.go.main.App.SetTransferMode(id, mode),
  fileMetadata: (id, path) => window.go.main.App.FileMetadata(id, path),
  saveTextFile: (id, path, version, text) => window.go.main.App.SaveTextFile(id, path, version, text),
  listTemporaryFiles: id => window.go.main.App.ListTemporaryFiles(id),
  cleanTemporaryFiles: (id, files) => window.go.main.App.CleanTemporaryFiles(id, files),
  selectUploads: (id, dir) => window.go.main.App.SelectUploads(id, dir),
  resumeUpload: (id, requestId) => window.go.main.App.ResumeUpload(id, requestId),
  forgetUpload: (id, requestId, removePartial) => window.go.main.App.ForgetUpload(id, requestId, removePartial),
  stageDownload: (id, path, requestId, folder) => window.go.main.App.StageDownload(id, path, requestId, folder),
  saveDownload: requestId => window.go.main.App.SaveDownload(requestId),
  uploadFile: (id, path, requestId) => window.go.main.App.UploadFile(id, path, requestId),
  deleteFile: (id, path) => window.go.main.App.DeleteFile(id, path),
  downloadFile: (id, path, requestId) => window.go.main.App.DownloadFile(id, path, requestId),
  downloadFolder: (id, path, requestId) => window.go.main.App.DownloadFolder(id, path, requestId),
  cancelDownload: async (requestId) => {
    if (androidBridge) {
      window.dispatchEvent(new CustomEvent('nohop:download-cancel', { detail: requestId }));
    }
    await window.go.main.App.CancelDownload(requestId);
    if (androidBridge) window.nohopDownloads?.cancel?.(requestId);
  },
  forgetDownload: (requestId) => window.go.main.App.ForgetDownload(requestId),
  previewFile: (id, path, requestId) => window.go.main.App.PreviewFile(id, path, requestId),
  uploadImage: (id, data) => window.go.main.App.UploadImage(id, data),
  uploadImageTask: (id, data, requestId) => window.go.main.App.UploadImageTask(id, data, requestId),
  selectTerminalFiles: id => window.go.main.App.SelectTerminalFiles(id),
  uploadTerminalFile: (id, token, requestId) => window.go.main.App.UploadTerminalFile(id, token, requestId),
  releaseTerminalFiles: tokens => window.go.main.App.ReleaseTerminalFiles(tokens),
  uploadCameraPhoto: androidBridge ? (id, photoId, requestId) => window.go.main.App.UploadCameraPhoto(id, photoId, requestId) : androidOnly,
  choosePrivateKey: () => window.go.main.App.ChoosePrivateKey(),
  confirmKill: (name) => window.go.main.App.ConfirmKill(name),
  clipboardGetImage: () => window.go.main.App.ClipboardGetImage(),
  clipboardGetText: () => window.go.main.App.ClipboardGetText(),
  clipboardSetText: (value) => window.go.main.App.ClipboardSetText(value),
  addSSHHost: (alias, command) => window.go.main.App.AddSSHHost(alias, command),
  parseSSHCommand: command => window.go.main.App.ParseSSHCommand(command),
  getSSHConfig: () => window.go.main.App.GetSSHConfig(),
  saveSSHConfig: (content, original) => window.go.main.App.SaveSSHConfig(content, original),
  checkSSHHosts: aliases => window.go.main.App.CheckSSHHosts(aliases),
  listSSHHosts: () => window.go.main.App.ListSSHHosts(),
  listSSHKeys: androidBridge ? () => window.go.main.App.ListSSHKeys() : androidOnly,
  generateSSHKey: androidBridge ? (name, passphrase, comment) => window.go.main.App.GenerateSSHKey(name, passphrase, comment) : androidOnly,
  importSSHKey: androidBridge ? (name, content, passphrase) => window.go.main.App.ImportSSHKey(name, content, passphrase) : androidOnly,
  deleteSSHKey: androidBridge ? name => window.go.main.App.DeleteSSHKey(name) : androidOnly,
  submitCredential: (id, value, cancelled) => window.go.main.App.SubmitCredential(id, value, cancelled),
  onCredentialRequest: (callback) => window.runtime.EventsOn('credential:request', callback),
  onCredentialCancel: (callback) => window.runtime.EventsOn('credential:cancel', callback),
  onAuthUrl: (callback) => window.runtime.EventsOn('auth:url', callback),
  onDownloadProgress: (callback) => {
    const off = window.runtime.EventsOn('download:progress', callback);
    if (!androidBridge) return off;
    const native = (event: Event) => callback((event as CustomEvent).detail);
    window.addEventListener('nohop:download-progress', native);
    return () => { off(); window.removeEventListener('nohop:download-progress', native); };
  },
  onTerminalEvent: (callback) => window.runtime.EventsOn('terminal:event', callback),
};
type Base64Uint8ArrayConstructor = Uint8ArrayConstructor & { fromBase64?: (data: string) => Uint8Array };

export function decodeTerminalData(data: string): Uint8Array {
  const ctor = Uint8Array as Base64Uint8ArrayConstructor;
  if (typeof ctor.fromBase64 === 'function') return ctor.fromBase64(data);
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
