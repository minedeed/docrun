// Unified DocRun IPC barrel — re-exports domain modules for backwards compatibility.
export * from "./ipc/sharedTypes";
export {
  type CompanionStatus,
  type CompanionClientConfig,
  type AndroidIncomingIntent,
  type AndroidPickedMediaItem,
  type AndroidMediaCallResult,
  isTauriRuntime,
  isMobilePlatform,
  getCompanionClientConfig,
  setCompanionClientConfig,
  companionGetStatus,
  companionStart,
  companionStop,
  companionTestConnection,
  onAndroidHardwarePageTurn,
  setAndroidImmersiveFullscreen,
  consumeAndroidPendingIntent,
  onAndroidIntent,
  onAndroidReaderPush,
  hasAndroidNativeCamera,
  androidCapturePhoto,
  androidScanQrCode,
  androidPickPhotos,
  androidPickAttachments,
  androidOpenAttachment,
} from "./ipc/transport";
export * from "./ipc/remoteLink";
export * from "./ipc/vault";
export * from "./ipc/sync";
export * from "./ipc/runner";
export * from "./ipc/reader";
export * from "./ipc/ebook";
export * from "./ipc/rss";
export * from "./ipc/tools";
export * from "./ipc/system";
export * from "./ipc/ai";
export * from "./ipc/acp";
export * from "./ipc/aiWorkbench";
