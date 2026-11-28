export interface Job {
  id: string;
  kind: string;
  title: string;
  ecosystem: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress: number;
  current_step: string;
  total_items: number;
  processed_items: number;
  pulp_task_href: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  logs: string[];
  created_at: string;
  updated_at: string;
}

export interface AuditLog {
  id: number;
  action: string;
  ecosystem: string;
  target: string;
  status: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface SystemOverview {
  pulp_url: string;
  public_url: string;
  import_dir: string;
  plugins: Record<string, string>;
  online_workers: number;
  database_connected: boolean;
  storage: {
    total?: number;
    used?: number;
    free?: number;
  };
  counts: {
    deb_repos: number;
    python_repos: number;
    file_repos: number;
    uv_repos?: number;
    conda_repos?: number;
    docker_repos: number;
  };
  recent_jobs: Job[];
}

export interface SourceRef {
  source: 'upload' | 'import';
  path: string;
  relative_path?: string;
}

export type EcosystemUploadKind = 'deb' | 'pypi' | 'uv' | 'conda';

export interface ZipExtractStats {
  archives_extracted: number;
  extracted_files: number;
  ignored_files: number;
}

export interface UploadBatchResult {
  files: SourceRef[];
  zip_stats?: ZipExtractStats;
}

export interface StagingEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  mtime: number;
}

export interface ImportDirListing {
  root: string;
  current_path: string;
  entries: StagingEntry[];
}

export interface DebRepo {
  pulp_href: string;
  name: string;
  description?: string;
  latest_version_href?: string;
  base_path: string | null;
  content_url: string | null;
  latest_publication: Record<string, unknown> | null;
}

export interface DebPackage {
  pulp_href: string;
  package: string;
  version: string;
  architecture: string;
  maintainer?: string;
  section?: string;
  relative_path: string;
  sha256?: string;
}

export interface DebVersion {
  pulp_href: string;
  number: number;
  pulp_created: string;
  content_summary?: {
    added?: Record<string, { count: number }>;
    removed?: Record<string, { count: number }>;
    present?: Record<string, { count: number }>;
  };
}

export interface DebInspectItem {
  source: 'upload' | 'import';
  path: string;
  filename: string;
  valid: boolean;
  error: string | null;
  package: string;
  version: string;
  architecture: string;
  summary: string;
  sha256: string;
  size: number;
}

export interface PyPIRepo {
  pulp_href: string;
  name: string;
  description?: string;
  latest_version_href?: string;
  base_path: string | null;
  simple_url: string | null;
  legacy_url: string | null;
  allow_uploads: boolean;
}

export interface PyPIPackage {
  pulp_href: string;
  name: string;
  version: string;
  packagetype: string;
  filename: string;
  sha256: string;
  requires_python?: string;
  summary?: string;
}

export interface PyPIInspectItem {
  source: 'upload' | 'import';
  path: string;
  actual_filename: string;
  canonical_filename: string;
  needs_rename: boolean;
  already_exists: boolean;
  valid: boolean;
  can_upload_legacy: boolean;
  error: string | null;
  packagetype: string;
  name: string;
  version: string;
  summary: string;
  sha256: string;
  size: number;
}

export interface FileRepo {
  pulp_href: string;
  name: string;
  ecosystem?: string;
  description?: string;
  pulp_labels?: Record<string, string>;
  latest_version_href?: string;
  base_path: string | null;
  content_url: string | null;
  latest_publication: Record<string, unknown> | null;
}

export interface UvMatrixItem {
  key: string;
  python_version: string;
  minor_version: string;
  triple: string;
  relative_path: string;
  sha256: string;
  url?: string;
  state: 'present' | 'missing' | 'checksum_mismatch';
  pulp_file?: {
    pulp_href: string;
    relative_path: string;
    sha256: string;
  } | null;
}

export interface UvInspectItem {
  source: 'upload' | 'import';
  path: string;
  filename: string;
  valid: boolean;
  error: string | null;
  python_version: string;
  build_tag: string;
  triple: string;
  variant: string;
  suggested_relative_path: string;
  sha256: string;
  size: number;
}

export interface CondaPackage {
  filename: string;
  relative_path: string;
  subdir: string;
  name: string;
  version: string;
  build: string;
  size: number;
  sha256: string;
}

export interface CondaInspectItem {
  source: 'upload' | 'import';
  path: string;
  filename: string;
  valid: boolean;
  error: string | null;
  name: string;
  version: string;
  build: string;
  subdir: string;
  suggested_relative_path: string;
  sha256: string;
  size: number;
}

export interface DockerRepo {
  pulp_href: string;
  name: string;
  repo_type: 'push' | 'container';
  base_path: string | null;
  private: boolean;
  registry_host: string;
  pull_ref: string | null;
  pulp_created?: string;
}

export interface DockerTag {
  pulp_href: string;
  name: string;
  digest: string;
  media_type: string;
  architecture: string;
  os: string;
  is_manifest_list: boolean;
  pulp_created: string;
}

export interface DockerManifest {
  pulp_href: string;
  digest: string;
  media_type: string;
  schema_version?: number;
  architecture?: string;
  os?: string;
  listed_manifests?: string[];
  pulp_created?: string;
}

export interface DockerInspectImage {
  index: number;
  source_ref: string;
  suggested_target: string;
  config: string;
  layers_count: number;
  archive_format: string;
}

export interface DockerInspectResult {
  source: 'upload' | 'import';
  path: string;
  filename: string;
  size: number;
  valid: boolean;
  archive_format: string;
  error: string | null;
  images: DockerInspectImage[];
}

export interface ConfigSnippet {
  title: string;
  description?: string;
  code: string;
  probeUrl?: string;
}
