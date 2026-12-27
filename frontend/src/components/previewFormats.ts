import { isOfficePreviewExt } from './officePreviewSupport';

export const extToLang: Record<string, string> = {
  rs: 'rust', py: 'python',
  js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  go: 'go', java: 'java',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cc: 'cpp', cxx: 'cpp',
  cs: 'csharp',
  css: 'css', scss: 'scss', sass: 'scss', less: 'less',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell',
  json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', xml: 'xml', csv: 'plaintext',
  sql: 'sql', rb: 'ruby', php: 'php',
  swift: 'swift', kt: 'kotlin', kts: 'kotlin', scala: 'scala',
  r: 'r', R: 'r',
  // Quarto / R Markdown — Monaco Monarch language `quarto` (see monaco/quartoLanguage.ts).
  // PreviewPane routes these through TextPreview (source view), not RichMarkdown.
  rmd: 'quarto', qmd: 'quarto', rmarkdown: 'quarto',
  // R dotfiles: ".Rprofile" and ".Renviron" are R source/config files with no
  // real extension — `path.split('.').pop()` yields the lowercased basename
  // ("rprofile"/"renviron"), so they're keyed here the same way Dockerfile/
  // Makefile are. Both preview as R.
  rprofile: 'r', renviron: 'r',
  lua: 'lua', pl: 'perl', pm: 'perl',
  erl: 'plaintext', ex: 'elixir', exs: 'elixir',
  hs: 'plaintext', ml: 'plaintext', mli: 'plaintext',
  clj: 'clojure', lisp: 'plaintext', el: 'plaintext',
  dockerfile: 'dockerfile', makefile: 'plaintext', cmake: 'plaintext',
  ini: 'ini', cfg: 'ini', conf: 'ini',
  diff: 'plaintext', patch: 'plaintext',
  md: 'markdown', txt: 'plaintext', log: 'plaintext', env: 'plaintext',
};

export const binaryExts = new Set([
  // Scientific data
  'rds', 'rda', 'rdata', 'qs2', 'qs', 'h5ad', 'h5', 'hdf5', 'hdf',
  'loom', 'anndata', 'zarr', 'nwb',
  'npy', 'npz', 'mat', 'pkl', 'pickle', 'parquet', 'feather', 'arrow',
  'fst', 'sas7bdat', 'xpt', 'dta', 'sav',
  // Databases
  'db', 'sqlite', 'sqlite3', 'mdb', 'accdb',
  // Compiled / binary
  'bin', 'exe', 'dll', 'so', 'dylib', 'o', 'a', 'lib', 'class', 'pyc', 'pyo',
  // Archives
  'zip', 'tar', 'gz', 'bz2', 'xz', 'rar', '7z', 'zst', 'lz4', 'tgz',
  // Media (non-image)
  'mp3', 'mp4', 'wav', 'flac', 'ogg', 'avi', 'mkv', 'mov', 'wmv', 'flv', 'webm',
  'ttf', 'otf', 'woff', 'woff2', 'eot',
  // Other binary (Office stay binary so they never fall into TextPreview)
  'doc', 'docx', 'docm', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'pptm',
  'odt', 'ods', 'odp',
  'epub', 'mobi',
]);

export function previewExtOf(path: string): string {
  return path.split('/').pop()?.split('.').pop()?.toLowerCase() || '';
}

export function isTextFile(ext: string): boolean {
  return !binaryExts.has(ext) && Object.hasOwn(extToLang, ext);
}

export function isHtmlPreviewExt(ext: string): boolean {
  return ext === 'html' || ext === 'htm' || ext === 'ipynb';
}

const imageExts = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'tiff', 'tif']);

// Ordered dispatch shared by the resource, parking and lazy renderer layers.
// Markdown and CSV have source language mappings as well as rich viewers.
const formats = [
  { name: 'image', matches: (ext: string) => imageExts.has(ext), park: false },
  { name: 'pdf', matches: (ext: string) => ext === 'pdf', park: true },
  { name: 'markdown', matches: (ext: string) => ext === 'md' || ext === 'markdown', park: false },
  { name: 'html', matches: isHtmlPreviewExt, park: true },
  { name: 'csv', matches: (ext: string) => ext === 'csv' || ext === 'tsv', park: false },
  { name: 'office', matches: isOfficePreviewExt, park: true },
  { name: 'text', matches: isTextFile, park: false },
] as const;

export function previewDescriptor(ext: string) {
  const lower = ext.toLowerCase();
  return formats.find(f => f.matches(lower));
}

export function previewFormat(ext: string) {
  return previewDescriptor(ext)?.name ?? 'download';
}
