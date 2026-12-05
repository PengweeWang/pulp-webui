import type {
  EcosystemUploadKind,
  Job,
  SourceRef,
  UploadBatchResult,
  ZipExtractStats,
} from '../types/api';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let onUnauthorized: ((reason?: string) => void) | null = null;
export function setUnauthorizedHandler(fn: (reason?: string) => void) {
  onUnauthorized = fn;
}

export function resolveApiUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  return url.startsWith('/') ? url.slice(1) : url;
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(resolveApiUrl(url), {
    ...init,
    headers,
    credentials: 'same-origin',
  });
  if (resp.status === 401 && !url.includes('/api/v1/auth/login')) {
    onUnauthorized?.('expired');
  }
  const text = await resp.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { detail: text };
    }
  }
  if (!resp.ok) {
    let msg = `请求失败 (${resp.status})`;
    if (data && typeof data === 'object' && 'detail' in data) {
      msg = String((data as { detail: unknown }).detail);
    }
    throw new ApiError(msg, resp.status);
  }
  return data as T;
}

function postFormWithProgress<T>(
  url: string,
  form: FormData,
  onLoaded: (loaded: number) => void,
  signal?: AbortSignal,
  onUploadTransferDone?: () => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('已取消上传', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', resolveApiUrl(url), true);
    xhr.withCredentials = true;

    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onLoaded(ev.loaded);
      }
    };
    xhr.upload.onload = () => {
      onUploadTransferDone?.();
    };
    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('已取消上传', 'AbortError'));
    };
    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new ApiError('网络异常，上传中断', 0));
    };
    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status === 401) {
        onUnauthorized?.('expired');
      }
      let data: unknown = null;
      if (xhr.responseText) {
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = { detail: xhr.responseText };
        }
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as T);
      } else {
        const msg =
          data && typeof data === 'object' && 'detail' in data
            ? String((data as { detail: unknown }).detail)
            : `上传失败 (${xhr.status})`;
        reject(new ApiError(msg, xhr.status));
      }
    };
    xhr.send(form);
  });
}

export async function uploadBatchFiles(
  files: File[],
  options?: {
    extractZip?: boolean;
    ecosystem?: EcosystemUploadKind;
    allowedExtensions?: string;
    onProgress?: (pct: number) => void;
    onPhaseChange?: (phase: 'uploading' | 'extracting', detail?: string) => void;
    signal?: AbortSignal;
  }
): Promise<UploadBatchResult> {
  const CHUNK_THRESHOLD = 32 * 1024 * 1024;
  const BATCH_MAX_FILES = 25;
  const BATCH_MAX_BYTES = 32 * 1024 * 1024;

  const smallFiles = files.filter((f) => f.size <= CHUNK_THRESHOLD);
  const largeFiles = files.filter((f) => f.size > CHUNK_THRESHOLD);

  const totalBytes = Math.max(
    1,
    files.reduce((sum, f) => sum + f.size, 0)
  );
  let completedBytes = 0;

  const reportBytes = (loadedInCurrentStep: number) => {
    const pct = Math.min(99, Math.round(((completedBytes + loadedInCurrentStep) / totalBytes) * 100));
    options?.onProgress?.(pct);
  };

  const results: SourceRef[] = [];
  const zipStats: ZipExtractStats = {
    archives_extracted: 0,
    extracted_files: 0,
    ignored_files: 0,
  };

  const mergeZipStats = (incoming?: ZipExtractStats) => {
    if (!incoming) return;
    zipStats.archives_extracted += incoming.archives_extracted || 0;
    zipStats.extracted_files += incoming.extracted_files || 0;
    zipStats.ignored_files += incoming.ignored_files || 0;
  };

  // Group small files into safe sub-batches so huge folders don't hit FormData size/timeout limits.
  const smallBatches: File[][] = [];
  let currentBatch: File[] = [];
  let currentBatchBytes = 0;
  for (const f of smallFiles) {
    if (
      currentBatch.length > 0 &&
      (currentBatch.length >= BATCH_MAX_FILES || currentBatchBytes + f.size > BATCH_MAX_BYTES)
    ) {
      smallBatches.push(currentBatch);
      currentBatch = [];
      currentBatchBytes = 0;
    }
    currentBatch.push(f);
    currentBatchBytes += f.size;
  }
  if (currentBatch.length > 0) {
    smallBatches.push(currentBatch);
  }

  for (let bIdx = 0; bIdx < smallBatches.length; bIdx += 1) {
    const batch = smallBatches[bIdx];
    const batchBytes = batch.reduce((sum, f) => sum + f.size, 0);
    const hasZip = Boolean(
      options?.extractZip && batch.some((f) => f.name.toLowerCase().endsWith('.zip'))
    );
    options?.onPhaseChange?.(
      'uploading',
      smallBatches.length > 1
        ? `上传第 ${bIdx + 1}/${smallBatches.length} 批文件 (${batch.length} 个)...`
        : `正在上传 ${batch.length} 个文件...`
    );

    const form = new FormData();
    form.append('extract_zip', options?.extractZip ? 'true' : 'false');
    if (options?.ecosystem) {
      form.append('ecosystem', options.ecosystem);
    }
    if (options?.allowedExtensions) {
      form.append('allowed_extensions', options.allowedExtensions);
    }
    for (const f of batch) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      form.append('files', f, rel);
    }
    const resp = await postFormWithProgress<UploadBatchResult>(
      '/api/v1/staging/uploads/batch',
      form,
      (loaded) => reportBytes(Math.min(loaded, batchBytes)),
      options?.signal,
      hasZip
        ? () => options?.onPhaseChange?.('extracting', '文件传输完成，正在服务端解压 .zip 压缩包...')
        : undefined
    );
    results.push(...resp.files);
    mergeZipStats(resp.zip_stats);
    completedBytes += batchBytes;
    reportBytes(0);
  }

  for (const file of largeFiles) {
    if (options?.signal?.aborted) {
      throw new DOMException('已取消上传', 'AbortError');
    }
    options?.onPhaseChange?.('uploading', `分片上传大文件 ${file.name} (${formatBytes(file.size)})...`);
    const initResp = await apiFetch<{ upload_id: string; path: string }>(
      '/api/v1/staging/uploads/init',
      {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, size: file.size }),
        signal: options?.signal,
      }
    );
    const chunkSize = 8 * 1024 * 1024;
    let offset = 0;
    while (offset < file.size) {
      if (options?.signal?.aborted) {
        throw new DOMException('已取消上传', 'AbortError');
      }
      const slice = file.slice(offset, offset + chunkSize);
      const buf = await slice.arrayBuffer();
      await apiFetch(`/api/v1/staging/uploads/${initResp.upload_id}/chunk?offset=${offset}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: buf,
        signal: options?.signal,
      });
      offset += slice.size;
      reportBytes(offset);
    }
    completedBytes += file.size;

    const shouldExtractLargeZip = Boolean(
      options?.extractZip && file.name.toLowerCase().endsWith('.zip')
    );
    if (shouldExtractLargeZip) {
      options?.onPhaseChange?.('extracting', `正在服务端解压超大压缩包 ${file.name}...`);
    }
    const completeResp = await apiFetch<UploadBatchResult>(
      `/api/v1/staging/uploads/${initResp.upload_id}/complete`,
      {
        method: 'POST',
        body: JSON.stringify({
          extract_zip: shouldExtractLargeZip,
          ecosystem: options?.ecosystem || '',
          allowed_extensions: options?.allowedExtensions || '',
        }),
        signal: options?.signal,
      }
    );
    results.push(...completeResp.files);
    mergeZipStats(completeResp.zip_stats);
  }

  options?.onProgress?.(100);
  return { files: results, zip_stats: zipStats };
}

export async function cleanupTempSources(sources: SourceRef[]): Promise<void> {
  const uploadOnly = sources.filter((s) => s.source === 'upload');
  if (!uploadOnly.length) return;
  try {
    await apiFetch('/api/v1/staging/cleanup', {
      method: 'POST',
      body: JSON.stringify({ sources: uploadOnly }),
    });
  } catch {
    // ignore cleanup failures
  }
}

export type StreamStatus = 'connecting' | 'open' | 'reconnecting';

export function subscribeTaskStream(
  onJob: (job: Job) => void,
  onSnapshot?: (jobs: Job[]) => void,
  onStatusChange?: (status: StreamStatus) => void
): () => void {
  onStatusChange?.('connecting');
  const es = new EventSource(resolveApiUrl('/api/v1/tasks/stream'), { withCredentials: true });
  es.onopen = () => onStatusChange?.('open');
  es.onerror = () => onStatusChange?.('reconnecting');
  es.addEventListener('snapshot', (ev) => {
    onStatusChange?.('open');
    try {
      const list = JSON.parse((ev as MessageEvent).data) as Job[];
      onSnapshot?.(list);
    } catch {
      // ignore malformed snapshot
    }
  });
  es.onmessage = (ev) => {
    onStatusChange?.('open');
    try {
      const job = JSON.parse(ev.data) as Job;
      onJob(job);
    } catch {
      // ignore
    }
  };
  return () => es.close();
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** idx;
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatTime(iso?: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false });
}

export function formatDuration(startIso?: string | null, endIso?: string | null): string | null {
  if (!startIso || !endIso) return null;
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (Number.isNaN(ms) || ms < 0) return null;
  if (ms < 1000) return `${ms} ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)} s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}
