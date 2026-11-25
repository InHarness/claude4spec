/**
 * 2.1.89 (M62 `o8822o99`, `ppy5esvs`) — the code preview's wire shape, shared by
 * `GET /api/code/files` (endpoint `get-api-code-files`) and the client's
 * `CodeViewer` (ui-view `code-viewer`). Pure data, no Node imports.
 */

/**
 * DTO `code-file-response` — a line window of one text file of the code root,
 * from the working tree or from a ref. The route answers exactly these fields.
 */
export interface CodeFileResponse {
  /** The root of kind `sources` the file was read from. */
  rootId: string;
  /** The file's path relative to the root. */
  path: string;
  /** The ref the file was read from; `null` for the working tree. */
  ref: string | null;
  /** The text of the window's lines. */
  content: string;
  /** The window's first line, from 1. */
  startLine: number;
  /** The window's last line, inclusive. */
  endLine: number;
  /** The number of lines of the whole file. */
  totalLines: number;
  /** The file has lines outside the window — the view shows the `too-large` state with a further window. */
  truncated: boolean;
  /**
   * 2.1.106 — sha256 of the raw bytes of the whole file (BOM and line endings
   * included), also for a line window; with `ref`, of the version at that ref.
   */
  hash: string;
  /** The highlighting grammar inferred from the file name; `null` when unknown. */
  language?: string | null;
}

/** File name (lower-cased) → highlight.js grammar, for names that carry no useful extension. */
const LANGUAGE_BY_NAME: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  'cmakelists.txt': 'cmake',
};

/** Extension (lower-cased, no dot) → highlight.js grammar. */
const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  md: 'markdown',
  mdx: 'markdown',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  sql: 'sql',
  graphql: 'graphql',
  lua: 'lua',
  diff: 'diff',
};

/**
 * The highlighting grammar of a code file, inferred from its name — never from
 * its content; `null` when the name says nothing known.
 */
export function codeLanguageOf(filePath: string): string | null {
  const name = (filePath.split('/').pop() ?? '').toLowerCase();
  if (LANGUAGE_BY_NAME[name]) return LANGUAGE_BY_NAME[name]!;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  return LANGUAGE_BY_EXTENSION[name.slice(dot + 1)] ?? null;
}
