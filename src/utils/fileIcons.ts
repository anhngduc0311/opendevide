export interface FileVisualMeta {
  language: string;
  badge: string;
  color: string;
}

const EXT_MAP: Record<string, FileVisualMeta> = {
  ts: { language: 'typescript', badge: 'TS', color: '#3178c6' },
  tsx: { language: 'typescript', badge: 'TX', color: '#61dafb' },
  mts: { language: 'typescript', badge: 'TS', color: '#3178c6' },
  cts: { language: 'typescript', badge: 'TS', color: '#3178c6' },
  js: { language: 'javascript', badge: 'JS', color: '#f1e05a' },
  jsx: { language: 'javascript', badge: 'JX', color: '#61dafb' },
  mjs: { language: 'javascript', badge: 'JS', color: '#f1e05a' },
  cjs: { language: 'javascript', badge: 'JS', color: '#f1e05a' },
  json: { language: 'json', badge: '{}', color: '#cbcb41' },
  jsonc: { language: 'json', badge: '{}', color: '#cbcb41' },
  html: { language: 'html', badge: '<>', color: '#e34c26' },
  htm: { language: 'html', badge: '<>', color: '#e34c26' },
  css: { language: 'css', badge: '#', color: '#563d7c' },
  scss: { language: 'scss', badge: 'S', color: '#c6538c' },
  less: { language: 'less', badge: 'L', color: '#1d365d' },
  md: { language: 'markdown', badge: 'M↓', color: '#519aba' },
  markdown: { language: 'markdown', badge: 'M↓', color: '#519aba' },
  py: { language: 'python', badge: 'PY', color: '#3572a5' },
  rs: { language: 'rust', badge: 'RS', color: '#dea584' },
  go: { language: 'go', badge: 'GO', color: '#00add8' },
  java: { language: 'java', badge: 'JV', color: '#b07219' },
  kt: { language: 'kotlin', badge: 'KT', color: '#a97bff' },
  cs: { language: 'csharp', badge: 'C#', color: '#178600' },
  cpp: { language: 'cpp', badge: 'C+', color: '#f34b7d' },
  cc: { language: 'cpp', badge: 'C+', color: '#f34b7d' },
  cxx: { language: 'cpp', badge: 'C+', color: '#f34b7d' },
  c: { language: 'c', badge: 'C', color: '#555555' },
  h: { language: 'cpp', badge: 'H', color: '#a074c4' },
  hpp: { language: 'cpp', badge: 'H+', color: '#a074c4' },
  php: { language: 'php', badge: 'PH', color: '#777bb4' },
  rb: { language: 'ruby', badge: 'RB', color: '#701516' },
  swift: { language: 'swift', badge: 'SW', color: '#ffac45' },
  sql: { language: 'sql', badge: 'SQ', color: '#e38c00' },
  sh: { language: 'shell', badge: '$_', color: '#89e051' },
  bash: { language: 'shell', badge: '$_', color: '#89e051' },
  zsh: { language: 'shell', badge: '$_', color: '#89e051' },
  ps1: { language: 'powershell', badge: 'PS', color: '#012456' },
  bat: { language: 'bat', badge: 'BT', color: '#c1f12e' },
  cmd: { language: 'bat', badge: 'BT', color: '#c1f12e' },
  yaml: { language: 'yaml', badge: 'YM', color: '#cb171e' },
  yml: { language: 'yaml', badge: 'YM', color: '#cb171e' },
  toml: { language: 'ini', badge: 'TM', color: '#9c4221' },
  ini: { language: 'ini', badge: 'IN', color: '#6d8086' },
  env: { language: 'ini', badge: 'EV', color: '#ecd53f' },
  xml: { language: 'xml', badge: 'XM', color: '#e37933' },
  svg: { language: 'xml', badge: 'SV', color: '#ffb13b' },
  vue: { language: 'html', badge: 'VU', color: '#41b883' },
  svelte: { language: 'html', badge: 'SV', color: '#ff3e00' },
  dockerfile: { language: 'dockerfile', badge: 'DK', color: '#384d54' },
  lua: { language: 'lua', badge: 'LU', color: '#000080' },
  dart: { language: 'dart', badge: 'DT', color: '#00b4ab' },
  graphql: { language: 'graphql', badge: 'GQ', color: '#e10098' },
  gql: { language: 'graphql', badge: 'GQ', color: '#e10098' },
  txt: { language: 'plaintext', badge: 'TX', color: '#8c96a6' },
  log: { language: 'plaintext', badge: 'LG', color: '#8c96a6' },
};

export function getFileVisualMeta(fileName: string): FileVisualMeta {
  const lower = fileName.toLowerCase();
  if (lower === 'dockerfile') return EXT_MAP.dockerfile;
  if (lower === 'package.json') return { language: 'json', badge: 'NP', color: '#cb3837' };
  if (lower === 'tsconfig.json' || lower.startsWith('tsconfig.')) return { language: 'json', badge: 'TS', color: '#3178c6' };
  if (lower === '.gitignore' || lower === '.gitattributes') return { language: 'ini', badge: 'GI', color: '#f14e32' };
  if (lower.startsWith('.env')) return EXT_MAP.env;
  const idx = lower.lastIndexOf('.');
  if (idx !== -1 && idx < lower.length - 1) {
    const ext = lower.slice(idx + 1);
    if (EXT_MAP[ext]) return EXT_MAP[ext];
  }
  return { language: 'plaintext', badge: '··', color: '#8b949e' };
}

export const SUPPORTED_LANGUAGES = [
  'plaintext',
  'typescript',
  'javascript',
  'json',
  'html',
  'css',
  'scss',
  'markdown',
  'python',
  'rust',
  'go',
  'java',
  'csharp',
  'cpp',
  'c',
  'php',
  'ruby',
  'sql',
  'shell',
  'powershell',
  'yaml',
  'xml',
  'dockerfile',
  'ini',
  'bat',
];

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
