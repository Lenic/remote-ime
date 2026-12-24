// 云端备份（docs/architecture.md 8.2）：
//
//   cloud.ts     对外的入口：连接、定时备份、清旧的、列出、取回
//   sync.ts      和别的电脑合并词库（8.3）
//   keys.ts      桶里的对象名
//   settings.ts  连接设置 cloud.json
//   device.ts    这台电脑的标识和名字 device.json
//   crypt.ts     加密
//   s3.ts        和 R2 说话
//   files.ts     数据目录里的小 JSON 文件

export {
  Cloud,
  CloudError,
  HEALTHY_DAYS,
  type CloudOptions,
  type CloudStatus,
  type CloudView,
  type DeviceBackups,
} from './cloud.ts';
export { MAX_DEVICE_NAME, type Device } from './device.ts';
export { S3Error } from './s3.ts';
export { SealError } from './crypt.ts';
export { CLOUD_KEEP_LIMITS, DEFAULT_CLOUD_KEEP, MIN_PASSPHRASE_LENGTH, type CloudInput } from './settings.ts';
