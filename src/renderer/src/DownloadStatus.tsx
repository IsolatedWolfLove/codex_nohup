import type { DownloadProgress } from '../../shared/contracts';

export function bytes(value: number) {
  if (value < 1024) return `${Math.floor(value)} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  if (value < 1024 ** 4) return `${(value / 1024 ** 3).toFixed(2)} GiB`;
  if (value < 1024 ** 5) return `${(value / 1024 ** 4).toFixed(2)} TiB`;
  return `${(value / 1024 ** 5).toFixed(2)} PiB`;
}

export function DownloadStatus({ progress, filename }: { progress: DownloadProgress | null; filename: string }) {
  const uploading = progress?.stage === 'uploading';
  const choosing = progress?.stage === 'choosing';
  const transferred = progress?.transferred ?? 0;
  const total = progress?.total;
  const percent = total === undefined ? undefined : total === 0 ? 100 : Math.min(100, Math.max(0, transferred / total * 100));
  const label = uploading ? '正在上传' : !progress ? '准备下载' : choosing ? '下载完成，请选择保存位置' : progress.stage === 'saving' ? '正在保存到所选位置' : progress.stage === 'packing' ? '正在打包下载' : '正在下载';
  return <section className="download-status" aria-label={uploading ? '上传进度' : '下载进度'}>
    <div className="download-heading"><strong>{label}</strong>{percent !== undefined && <span>{percent.toFixed(1)}%</span>}</div>
    <p className="download-filename" title={filename}>{filename}</p>
    <progress aria-label={label} max={100} value={percent} />
    {progress && <div className="download-details"><span>{bytes(transferred)}{total !== undefined && ` / ${bytes(total)}`}</span><span>{!choosing && progress.bytesPerSecond !== undefined ? `${bytes(progress.bytesPerSecond)}/s` : ''}</span></div>}
  </section>;
}
